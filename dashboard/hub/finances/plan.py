"""The money waterfall: five ordered steps, the current one is the first not done.

`steps` is pure. `live` gathers the inputs, each in its own try, so one failed
read marks only the steps that need it as needs_review (fail closed on done).
"""
from __future__ import annotations

from datetime import date, timedelta

EMERGENCY_MONTHS = 3
CITI_ALERT_DAYS = 60
ROTH_ALERT_DAYS = 30
PAY_AHEAD_MONTHS = 1
ROTH_DEADLINE = "2027-04-15"
# IRS IRA limit (traditional + Roth combined) for the tax year ROTH_DEADLINE closes.
# 2026: $7,500 (IRS newsroom, "401(k) limit increases to $24,500 for 2026, IRA limit
# increases to $7,500"); 2027 stays $7,500 (IR-2026-136, 2026-11-12). Under 50, so no
# catch-up. Re-check each November when the IRS publishes the next year's limits.
ROTH_LIMIT = 7500.0
ROTH_TASK_KEY = "fund-2026-roth-ira-dd6a"
PROMO_SOON_DAYS = 60   # a 0% ending this close gets its own split card
PROMO_PAY_LEAD_DAYS = 3  # pay by 3 days before the 0% ends, so the payment posts in time


def _step(n, key, title, status, amounts, source, as_of=None, alert=None):
    return {"n": n, "key": key, "title": title, "status": status, "amounts": amounts,
            "alert": alert, "as_of": as_of, "source": source}


def _minus_months(iso: str, months: int) -> str:
    y, m, d = map(int, iso.split("-"))
    y, m = divmod(y * 12 + m - 1 - months, 12)
    m += 1
    return date(y, m, min(d, 28)).isoformat()  # ponytail: day clamped to 28, no month-length table


def _balance(accounts, pick):
    a = next((a for a in accounts or [] if pick(a)), None)
    return (a["balance"], a.get("balance_at")) if a else (None, None)


def steps(debt, budget, accounts, roth_task, today: str) -> dict:
    cards = (debt or {}).get("cards") or []
    out = []

    # 1. APR debt: balance above 0 and a current APR above 0; terms-less debt is unknown
    apr = [c for c in cards if c["balance"] > 0 and c["current_apr"] > 0]
    unknown = [c for c in cards if c["balance"] > 0 and any("no terms" in n for n in c.get("notes", []))]
    s1 = "needs_review" if debt is None or unknown else ("current" if apr else "done")
    out.append(_step(1, "apr_debt", "Kill APR debt", s1,
                     {"accounts": [{"name": c["name"], "balance": c["balance"], "apr": c["current_apr"]} for c in apr],
                      "total": round(sum(c["balance"] for c in apr), 2),
                      "no_terms": [c["name"] for c in unknown]},
                     "/api/debt", today))

    # 2. Emergency fund: savings balance against EMERGENCY_MONTHS x typical_spend
    spend = (budget or {}).get("typical_spend")
    target = round(EMERGENCY_MONTHS * spend, 2) if spend is not None else None
    bal, bal_at = _balance(accounts, lambda a: a["type"] == "savings")
    out.append(_step(2, "emergency", "Emergency fund",
                     "needs_review" if bal is None or target is None else ("done" if bal >= target else "current"),
                     {"balance": bal, "target": target, "typical_spend": spend},
                     "EverBank savings balance; budget.derive typical_spend (estimate, excludes budget.NOT_SPEND)",
                     bal_at))

    # 3. Citi promo. Citi rule: the card whose cards.db terms carry the latest promo_end.
    citi = max((c for c in cards if c.get("promo_end")), key=lambda c: c["promo_end"], default=None)
    amounts, alert = {"balance": None, "limit": None, "utilization": None, "promo_end": None,
                      "pay_by": None, "hold_target": None}, None
    if citi is None:
        s3 = "needs_review"
    else:
        pay_by = _minus_months(citi["promo_end"], PAY_AHEAD_MONTHS)
        lim = citi.get("credit_limit")
        amounts = {"balance": citi["balance"], "limit": lim,
                   "utilization": round(citi["balance"] / lim, 4) if lim else None,
                   "promo_end": citi["promo_end"], "pay_by": pay_by,
                   "hold_target": round(target + citi["balance"], 2) if target is not None else None}
        if citi["balance"] <= 0:
            s3 = "done"
        elif today > citi["promo_end"]:
            s3, alert = "needs_review", f"Citi promo ended {citi['promo_end']} with a balance left"
        else:
            s3 = "current"
            if date.fromisoformat(today) >= date.fromisoformat(pay_by) - timedelta(days=CITI_ALERT_DAYS):
                alert = f"Pay Citi by {pay_by}"
    out.append(_step(3, "citi_promo", "Citi 0% balance", s3, amounts, "/api/debt (cards.db terms)", today, alert))

    # 4. Roth IRA: done by planner task; balance once an account named Roth is linked
    rb, rb_at = _balance(accounts, lambda a: "roth" in a["name"].lower())
    s4, alert = "needs_review", None
    deadline = ((roth_task or {}).get("due_date") or ROTH_DEADLINE)[:10]  # a timed due date carries "T09:00"
    if roth_task is not None:
        s4 = "done" if roth_task.get("status") == "done" else "current"
        if s4 != "done" and date.fromisoformat(today) >= date.fromisoformat(deadline) - timedelta(days=ROTH_ALERT_DAYS):
            alert = f"Roth IRA deadline {deadline}"
    # ponytail: balance stands in for contributions made; fine until the account has growth
    out.append(_step(4, "roth", "Roth IRA", s4,
                     {"balance": rb, "deadline": deadline, "opened": rb is not None,
                      "target": ROTH_LIMIT, "to_go": round(max(ROTH_LIMIT - (rb or 0.0), 0.0), 2)},
                     f"tasks.db {ROTH_TASK_KEY}; book accounts", rb_at or today, alert))

    # 5. Brokerage: ongoing, no done state
    bb, bb_at = _balance(accounts, lambda a: a["type"] == "investment" and "roth" not in a["name"].lower())
    out.append(_step(5, "brokerage", "Taxable brokerage", "ongoing",
                     {"balance": bb, "opened": bb is not None}, "book accounts", bb_at))

    cur = next((s for s in out if s["status"] != "done"), out[-1])
    for s in out:
        if s["status"] == "current" and s is not cur:
            s["status"] = "todo"
    return {"current": cur["n"], "steps": out}


def split(debt, accounts, paychecks, today: str) -> dict | None:
    """Card whose 0% ends within PROMO_SOON_DAYS: walk checking cash plus paychecks to its
    pay-by date, pay it in full, then the rest to APR debt highest rate first, then savings.

    paychecks: [{"date", "net"}]. New card purchases in the window are not counted.
    """
    t = date.fromisoformat(today)
    cards = (debt or {}).get("cards") or []
    soon = sorted((c for c in cards if c.get("promo_end") and c["balance"] > 0
                   and 0 <= (date.fromisoformat(c["promo_end"]) - t).days <= PROMO_SOON_DAYS),
                  key=lambda c: c["promo_end"])
    if not soon:
        return None
    # ponytail: only the soonest promo card is walked; two inside 60 days would share one cash pool
    c = soon[0]
    pay_by = (date.fromisoformat(c["promo_end"]) - timedelta(days=PROMO_PAY_LEAD_DAYS)).isoformat()
    out = {"card": c["name"], "balance": c["balance"], "promo_end": c["promo_end"], "pay_by": pay_by,
           "status": "needs_review", "walk": [], "left": None, "short": None, "cash_as_of": None}
    checking = [a for a in accounts or [] if a["type"] == "checking"]
    if not checking or paychecks is None:
        return out
    cash = sum(a["balance"] for a in checking)
    out["cash_as_of"] = max((a.get("balance_at") or "" for a in checking), default=None) or None
    walk = [{"date": today, "what": "Checking now", "detail": "", "amount": None, "after": round(cash, 2)}]

    def move(d, what, amt, detail=""):
        nonlocal cash
        cash += amt
        walk.append({"date": d, "what": what, "detail": detail, "amount": round(amt, 2), "after": round(cash, 2)})

    for p in sorted(paychecks, key=lambda p: p["date"]):
        if today <= p["date"] <= pay_by and p["net"]:
            move(p["date"], "Paycheck", p["net"])
    months = -(-(date.fromisoformat(pay_by) - t).days // 30) or 1
    for o in cards:  # other 0% cards still need their minimum each month
        if o is not c and o["balance"] > 0 and o["current_apr"] == 0 and o.get("min_payment"):
            move(pay_by, o["name"], -o["min_payment"] * months, f"minimum x{months}")
    move(pay_by, c["name"], -c["balance"], "in full")
    if cash >= 0:
        # APR debt is paid the day cash allows, not on the pay-by date: what can go out on an
        # inflow's date is the lowest balance from there to the end, less what already went out.
        apr = [[o["name"], o["balance"], o["current_apr"]] for o in
               sorted((o for o in cards if o["balance"] > 0 and o["current_apr"] > 0), key=lambda o: -o["current_apr"])]
        fixed, walk, paid = walk, [], 0.0
        for i, w in enumerate(fixed):
            walk.append({**w, "after": round(w["after"] - paid, 2)})
            if w["amount"] is not None and w["amount"] < 0:
                continue
            free = min(f["after"] for f in fixed[i:]) - paid
            for o in apr:
                amt = round(min(o[1], free), 2)
                if amt <= 0:
                    continue
                o[1] -= amt
                free -= amt
                paid += amt
                walk.append({"date": w["date"], "what": o[0], "detail": f"{o[2]}% APR",
                             "amount": -amt, "after": round(w["after"] - paid, 2)})
        cash -= paid
    # money is cents: float dust (APR amounts rounded up by half a cent) read "Short $0.00" (sweep 2026-12-07, C5)
    cash = round(cash, 2)
    out.update(status="short" if cash < -0.005 else "ok", walk=walk,
               left=round(max(cash, 0.0), 2), short=round(max(-cash, 0.0), 2))
    return out


def income(rows, today: str) -> dict:
    """GROSS earnings, this calendar year against last, per source. rows: source, period_end, gross.

    to_date compares this year through today with last year through the same date. A year
    whose records start after January is cut at the data's edge, so the change is withheld
    (comparable False) rather than read as growth.
    """
    this, last = int(today[:4]), int(today[:4]) - 1
    same = f"{last}{today[4:]}".replace("-02-29", "-02-28")
    src, td, first = {}, {"this": 0.0, "last": 0.0}, {}
    for r in rows or []:
        end, g = r["period_end"], r["gross"] or 0.0
        y = int(end[:4])
        if y not in (this, last):
            continue
        k = "this" if y == this else "last"
        src.setdefault(r["source"], {"source": r["source"], "this": 0.0, "last": 0.0})[k] += g
        first[k] = min(first.get(k, end), end)
        if end <= (today if k == "this" else same):
            td[k] += g
    sources = sorted(({**s, "this": round(s["this"], 2), "last": round(s["last"], 2)} for s in src.values()),
                     key=lambda s: (-s["this"], -s["last"]))
    comparable = first.get("last", "9999") <= f"{last}-01-31"
    t, prior = round(td["this"], 2), round(td["last"], 2)
    return {"years": {"this": this, "last": last}, "sources": sources,
            "totals": {k: round(sum(s[k] for s in sources), 2) for k in ("this", "last")},
            "to_date": {"this": t, "last": prior, "through": same, "comparable": comparable,
                        "change": round((t - prior) / prior, 4) if comparable and prior > 0 else None},
            "first": first.get("last") or first.get("this"),
            "as_of": max((r["period_end"] for r in rows or []), default=None)}


def _read_income():
    from finances import db
    with db._conn() as c:
        return [dict(r) for r in c.execute("SELECT source, period_end, gross FROM earnings").fetchall()]


def _read_paychecks():
    from finances import db
    return [{"date": w["pay_date"], "net": w["total_net"]} for w in db.pay_calendar()["weeks"]]


def _read_debt():
    from finances import debt_source
    return debt_source.snapshot()


def _read_budget():
    from finances import budget
    return budget.derive(today=date.today().isoformat())


def _read_accounts():
    from finances import book
    with book._conn() as c:
        rows = c.execute(
            "SELECT a.name, a.type, a.balance_at, "  # noqa: S608 - BALANCE_SQL is a module constant
            f"{book.BALANCE_SQL} AS bal FROM account a WHERE a.closed = 0 ORDER BY a.id").fetchall()
    return [{"name": r["name"], "type": r["type"], "balance_at": r["balance_at"],
             "balance": (-r["bal"] if r["type"] == "credit" else r["bal"]) / 100.0} for r in rows]


def _read_roth_task():
    import tasks
    row = tasks._get(tasks.connect(), ROTH_TASK_KEY)
    return dict(row) if row else None


def live() -> dict:
    got = []
    for read in (_read_debt, _read_budget, _read_accounts, _read_roth_task):
        try:
            got.append(read())
        except Exception:
            got.append(None)
    today = date.today().isoformat()
    out = steps(got[0], got[1], got[2], got[3], today)
    try:
        out["income"] = income(_read_income(), today)
    except Exception:
        out["income"] = None  # the tile says it could not read earnings
    try:
        pay = _read_paychecks()
    except Exception:
        pay = None  # split card then reads needs_review
    out["split"] = split(got[0], got[2], pay, today)
    return out
