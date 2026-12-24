"""Live render and interaction check for /calendar/ (Hub on 5002 must be up).

    python3 calendar_view/verify_frontend.py week     # Day and Week grid (Task 6)
    python3 calendar_view/verify_frontend.py month    # Month grid (Task 7)
    python3 calendar_view/verify_frontend.py schedule # Schedule list (Task 7)
    python3 calendar_view/verify_frontend.py editor   # opened event, its spending, links to it, quick popup, editor, repeat dialog

    python3 calendar_view/verify_frontend.py phone    # 390x844: Day and Schedule, drawer, tap to create
    python3 calendar_view/verify_frontend.py keys     # keyboard, never while typing
    python3 calendar_view/verify_frontend.py shots    # final screenshot set
    python3 calendar_view/verify_frontend.py all      # all of the above
Every write runs on a temporary secondary calendar that is deleted in finally; his events are
fingerprinted before and after and must be unchanged. Screenshots: Downloads/calendar-module-verify.
Exits non-zero on any finding.
"""
import os
import re
import sys
import time
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.dirname(HERE), os.path.dirname(os.path.dirname(HERE))]  # hub/, dashboard/

import gcal  # noqa: E402
from calendar_view import testcal  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

BASE = "http://127.0.0.1:5002"
SHOT = "/app/home/Downloads/calendar-module-verify"
NY = ZoneInfo("America/New_York")
TITLE = testcal.TEST_EVENT_PREFIX
FORM = ".cal-evf"
fails = []

CLIP_PROBE = """() => {
  const out = [];
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (cs.textOverflow === 'ellipsis') continue;
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') continue;
    if (/^(TEXTAREA|INPUT|SELECT)$/.test(el.tagName)) continue;
    const cy = el.scrollHeight - el.clientHeight, cx = el.scrollWidth - el.clientWidth;
    const hy = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    const hx = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    if ((cy > 4 && hy) || (cx > 4 && hx))
      out.push((el.tagName + '.' + el.className).slice(0, 60) + ' x=' + cx + ' y=' + cy);
  }
  return out;
}"""


def need(ok, msg):
    print(("  ok    " if ok else "  FAIL  ") + msg)
    if not ok:
        fails.append(msg)


def iso(d, h, m=0):
    return "%sT%02d:%02d:00" % (d, h, m)


def timed(d, h, m=0):
    return {"dateTime": iso(d, h, m), "timeZone": "America/New_York"}


def refresh_server_calendars(page_or_ctx):
    # the Hub caches the calendar list for 10 minutes; a created or deleted test calendar needs a refresh
    page_or_ctx.request.get(BASE + "/calendar/api/meta?refresh=1", timeout=60000)


def ev_wall(cal_id, eid):
    e = gcal.get_event(eid, cal_id)
    def f(s):
        return datetime.fromisoformat(s["dateTime"].replace("Z", "+00:00")).astimezone(NY)
    return f(e["start"]), f(e["end"])


def wait_for(fn, secs=20) -> Any:
    end = time.time() + secs
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.8)
    return fn()


def drag(page, x0, y0, x1, y1, steps=12):
    page.mouse.move(x0, y0)
    page.mouse.down()
    for i in range(1, steps + 1):
        page.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps)
    page.mouse.up()


def week(pw):
    now = datetime.now(NY)
    today = now.date()
    sun = today - timedelta(days=(today.weekday() + 1) % 7)
    days = [sun + timedelta(days=i) for i in range(7)]
    tue, wed, thu = days[2].isoformat(), days[3].isoformat(), days[4].isoformat()
    svc = gcal._get_service()
    before = testcal.his_snapshot()
    with testcal.temp_calendar() as cid:
        def mk(name, start, end):
            return (svc.events().insert(calendarId=cid, body={
                "summary": TITLE + " " + name, "start": start, "end": end}).execute()["id"])
        a = mk("A", timed(wed, 10), timed(wed, 11, 30))
        b = mk("B", timed(wed, 10, 30), timed(wed, 12))
        c = mk("C", timed(wed, 11), timed(wed, 12))
        mid = mk("Midnight", timed(tue, 22), timed(wed, 1))
        allday = mk("AllDay", {"date": wed}, {"date": (days[3] + timedelta(days=1)).isoformat()})
        mv = mk("Move", timed(wed, 14), timed(wed, 15, 30))
        rs = mk("Resize", timed(wed, 16), timed(wed, 17))
        browser = pw.chromium.launch(channel="chrome")
        try:
            def ctx(surface):
                x = browser.new_context(viewport={"width": 1280, "height": 1300}, service_workers="block")
                x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','%s')" % surface)
                return x
            dark = ctx("dark")
            refresh_server_calendars(dark)
            page = dark.new_page()
            page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
            page.goto("%s/calendar/?view=week&date=%s" % (BASE, wed), wait_until="networkidle")
            page.wait_for_selector('.cal-chip[data-ev="%s"]' % a, timeout=20000)
            page.wait_for_timeout(500)

            print("layout")
            lefts = page.evaluate("""(ids) => ids.map(i => Math.round(document.querySelector('.cal-chip[data-ev="'+i+'"]').getBoundingClientRect().left))""", [a, b, c])
            need(len(set(lefts)) == 3, "overlapping A, B, C sit in three columns (lefts %s)" % lefts)
            nows = page.evaluate("""() => [...document.querySelectorAll('.cal-now')].map(n => n.parentElement.dataset.date)""")
            need(nows == [today.isoformat()] if today in days else nows == [], "now-line only in today's column %s" % nows)
            st = page.evaluate("document.querySelector('.cal-wk-scroll').scrollTop")
            want = (max(0, now.hour * 60 + now.minute - 60) if today in days else 480) / 60 * 68
            most = page.evaluate("(() => { const s = document.querySelector('.cal-wk-scroll'); return s.scrollHeight - s.clientHeight; })()")
            slack = 48 if want > most else 24      # late in the day the grid stops at its end, and the all-day row arriving after moves that end
            want = min(want, most)
            need(abs(st - want) <= slack, "first scroll %dpx, expected about %dpx" % (st, want))
            need(page.query_selector('.cal-col[data-date="%s"] .cal-chip[data-ev="%s"]' % (tue, mid)) is not None
                 and page.query_selector('.cal-col[data-date="%s"] .cal-chip[data-ev="%s"]' % (wed, mid)) is not None,
                 "midnight-crossing event drawn in both days")
            need(page.query_selector('.cal-ad .cal-bar[data-ev="%s"]' % allday) is not None, "all-day event in the all-day row")
            ro = page.evaluate("""() => [...document.querySelectorAll('[data-can-time="0"]')].filter(e => e.querySelector('.cal-rs')).length""")
            nro = page.evaluate("""() => document.querySelectorAll('[data-can-time="0"]').length""")
            need(ro == 0, "read-only events have no resize handle (%d read-only drawn)" % nro)

            print("draft")
            page.evaluate("window.CalUI.openQuick = (a) => { window.__q = a; }")
            page.evaluate("document.querySelector('.cal-wk-scroll').scrollTop = 7 * 68")
            page.wait_for_timeout(200)
            geo = page.evaluate("""() => { const r = document.querySelector('.cal-cols').getBoundingClientRect();
              const col = [...document.querySelectorAll('.cal-col')].map(c => { const b = c.getBoundingClientRect();
                return {x: b.left + b.width/2, w: b.width, n: c.querySelectorAll('.cal-chip').length}; });
              return {top: r.top, cols: col}; }""")
            free = next((k for k in geo["cols"] if k["n"] == 0), None)
            need(free is not None, "an empty day column exists for the draft drag")
            if free:
                y0 = geo["top"] + (9 + 7 / 60) * 68
                y1 = geo["top"] + (10 + 20 / 60) * 68
                drag(page, free["x"], y0, free["x"], y1)
                page.wait_for_timeout(300)
                q = page.evaluate("window.__q")
                need(bool(q) and q["start"].endswith("T09:00:00") and q["end"].endswith("T10:30:00"), "drag on empty grid opens quick with 9:00 to 10:30 (%s)" % q)
                need(page.query_selector(".cal-draft") is not None, "draft box drawn")
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                need(page.query_selector(".cal-draft") is None, "Esc clears the draft")

            print("move and resize")
            box = page.query_selector('.cal-chip[data-ev="%s"]' % mv).bounding_box()
            colw = page.evaluate("document.querySelector('.cal-col').getBoundingClientRect().width")
            cx, cy = box["x"] + box["width"] / 2, box["y"] + 14
            drag(page, cx, cy, cx + colw, cy + 34)      # next day, +30 minutes
            s, e = wait_for(lambda: (lambda w: w if w[0].date().isoformat() == thu else None)(ev_wall(cid, mv)))
            need(s.date().isoformat() == thu and (s.hour, s.minute) == (14, 30) and e - s == timedelta(minutes=90),
                 "move: Thursday 14:30, 90 minutes kept (%s to %s)" % (s, e))
            page.wait_for_timeout(1500)
            need(page.query_selector('.cal-col[data-date="%s"] .cal-chip[data-ev="%s"]' % (thu, mv)) is not None, "moved event drawn on Thursday after refetch")

            box = page.query_selector('.cal-chip[data-ev="%s"]' % rs).bounding_box()
            hx, hy = box["x"] + box["width"] / 2, box["y"] + box["height"] - 3
            drag(page, hx, hy, hx, hy + 68)               # one hour longer
            s, e = wait_for(lambda: (lambda w: w if w[1].hour == 18 else None)(ev_wall(cid, rs)))
            need((s.hour, s.minute) == (16, 0) and (e.hour, e.minute) == (18, 0), "resize: end 18:00, start unchanged (%s to %s)" % (s, e))
            page.wait_for_timeout(1500)

            print("render")
            clips = page.evaluate(CLIP_PROBE)
            for k in clips:
                fails.append("CLIP dark " + k)
            need(not clips, "CLIP probe dark: %d" % len(clips))
            os.makedirs(SHOT, exist_ok=True)
            page.evaluate("document.querySelector('.cal-wk-scroll').scrollTop = 8 * 68 - 24")
            page.screenshot(path=SHOT + "/week-dark-1280x1300.png")
            lt = ctx("light")
            lp = lt.new_page()
            lp.goto("%s/calendar/?view=week&date=%s" % (BASE, wed), wait_until="networkidle")
            lp.wait_for_selector(".cal-chip", timeout=20000)
            lp.wait_for_timeout(500)
            lp.evaluate("document.querySelector('.cal-wk-scroll').scrollTop = 8 * 68 - 24")
            lp.screenshot(path=SHOT + "/week-light-1280x1300.png")
            lclips = lp.evaluate(CLIP_PROBE)
            for k in lclips:
                fails.append("CLIP light " + k)
            need(not lclips, "CLIP probe light: %d" % len(lclips))
            lp.goto("%s/calendar/?view=day&date=%s" % (BASE, wed), wait_until="networkidle")
            lp.wait_for_selector(".cal-chip", timeout=20000)
            lp.screenshot(path=SHOT + "/day-light-1280x1300.png")
        finally:
            browser.close()
    refresh_server_calendars_after()
    need(testcal.his_snapshot() == before, "his events unchanged")


def his_hidden_ctx(browser, surface, cid, size):
    """A context showing only the temporary calendar: every other calendar is hidden through the page's own localStorage key."""
    others = [c["id"] for c in gcal._calendars(force=True) if c["id"] != cid]
    x = browser.new_context(viewport=size, service_workers="block")
    x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','%s');localStorage.setItem('cal.hidden',%r)"
                      % (surface, __import__("json").dumps(others)))
    return x


def first_sunday_grid(today):
    first = today.replace(day=1)
    return first - timedelta(days=(first.weekday() + 1) % 7)


def month(pw):
    today = datetime.now(NY).date()
    g0 = first_sunday_grid(today)
    def wk(w, d):
        return (g0 + timedelta(days=7 * w + d)).isoformat()
    heavy, mvday, target = wk(2, 3), wk(1, 1), wk(1, 4)
    svc = gcal._get_service()
    before = testcal.his_snapshot()
    with testcal.temp_calendar() as cid:
        def mk(name, start, end):
            return (svc.events().insert(calendarId=cid, body={
                "summary": TITLE + " " + name, "start": start, "end": end}).execute()["id"])
        for h in range(8, 17):
            mk("Heavy %d" % h, timed(heavy, h), timed(heavy, h + 1))
        bar = mk("Bar", {"date": wk(3, 2)}, {"date": wk(3, 5)})       # Tue to Thu, end exclusive
        mv = mk("Move", timed(mvday, 14, 30), timed(mvday, 15, 30))
        browser = pw.chromium.launch(channel="chrome")
        try:
            dark = his_hidden_ctx(browser, "dark", cid, {"width": 1280, "height": 1300})
            refresh_server_calendars(dark)
            page = dark.new_page()
            page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
            page.goto("%s/calendar/?view=month&date=%s" % (BASE, today.isoformat()), wait_until="networkidle")
            page.wait_for_selector('.cal-mev[data-ev="%s"]' % mv, timeout=20000)
            page.wait_for_timeout(500)

            print("grid")
            need(page.locator(".cal-mw").count() == 6, "six week rows")
            need(page.locator(".cal-mday").count() == 42, "42 day cells")
            need(page.locator(".cal-mday.today").count() == 1, "today marked once")
            more = page.query_selector('[data-more="%s"]' % heavy)
            need(more is not None, "a day with nine events shows an N more button")
            if more:
                n = int(more.inner_text().split()[0])
                shown = page.locator('.cal-mw:nth-child(3) .cal-mtimed').count()
                need(n >= 1 and shown + n == 9, "%d shown + %d more = 9" % (shown, n))
                more.click()
                page.wait_for_timeout(200)
                rows = page.locator(".cal-daylist .cal-dl-row").count()
                need(rows == 9, "N more opens the day list with all 9 events (%d)" % rows)
                page.screenshot(path=SHOT + "/month-more-dark-1280x1300.png") if os.path.isdir(SHOT) else None
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                need(page.locator(".cal-daylist").count() == 0, "Esc closes the day list")
            b = page.query_selector('.cal-mbar[data-ev="%s"]' % bar)
            cw = page.evaluate("document.querySelector('.cal-mday').getBoundingClientRect().width")
            bw = b.bounding_box()["width"] if b else 0
            need(b is not None and 2.8 * cw < bw < 3.1 * cw, "three-day all-day event draws as one bar (%dpx wide, column %dpx)" % (bw, cw))

            print("drag")
            box = page.query_selector('.cal-mtimed[data-ev="%s"]' % mv).bounding_box()
            tb = page.query_selector('.cal-mday[data-date="%s"]' % target).bounding_box()
            drag(page, box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, tb["x"] + tb["width"] / 2, tb["y"] + 60)
            s, e = wait_for(lambda: (lambda w: w if w[0].date().isoformat() == target else None)(ev_wall(cid, mv)))
            need(s.date().isoformat() == target and (s.hour, s.minute) == (14, 30) and e - s == timedelta(hours=1),
                 "drag to another day keeps 14:30 and one hour (%s to %s)" % (s, e))
            page.wait_for_timeout(1500)
            need(page.query_selector('.cal-mw:nth-child(2) .cal-mday[data-date="%s"]' % target) is not None
                 and page.locator('.cal-mtimed[data-ev="%s"]' % mv).count() == 1, "moved event drawn once after refetch")

            print("render")
            clips = page.evaluate(CLIP_PROBE)
            for k in clips:
                fails.append("CLIP dark " + k)
            need(not clips, "CLIP probe dark: %d" % len(clips))
            os.makedirs(SHOT, exist_ok=True)
            page.screenshot(path=SHOT + "/month-dark-1280x1300.png")
            lt = his_hidden_ctx(browser, "light", cid, {"width": 1280, "height": 1300})
            lp = lt.new_page()
            lp.goto("%s/calendar/?view=month&date=%s" % (BASE, today.isoformat()), wait_until="networkidle")
            lp.wait_for_selector(".cal-mev", timeout=20000)
            lp.wait_for_timeout(500)
            lp.screenshot(path=SHOT + "/month-light-1280x1300.png")
            lclips = lp.evaluate(CLIP_PROBE)
            for k in lclips:
                fails.append("CLIP light " + k)
            need(not lclips, "CLIP probe light: %d" % len(lclips))
        finally:
            browser.close()
    refresh_server_calendars_after()
    need(testcal.his_snapshot() == before, "his events unchanged")


def schedule(pw):
    today = datetime.now(NY).date()
    def day(n):
        return (today + timedelta(days=n)).isoformat()
    svc = gcal._get_service()
    before = testcal.his_snapshot()
    with testcal.temp_calendar() as cid:
        def mk(name, start, end):
            return (svc.events().insert(calendarId=cid, body={
                "summary": TITLE + " " + name, "start": start, "end": end}).execute()["id"])
        ids: dict[Any, str] = {n: mk("S%d" % n, timed(day(n), 9), timed(day(n), 10)) for n in range(1, 15)}
        ids[35] = mk("S35", timed(day(35), 9), timed(day(35), 10))
        ids["two"] = mk("S1b", timed(day(1), 13), timed(day(1), 14))
        browser = pw.chromium.launch(channel="chrome")
        try:
            tall = his_hidden_ctx(browser, "dark", cid, {"width": 1280, "height": 1300})
            refresh_server_calendars(tall)
            page = tall.new_page()
            page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
            page.goto("%s/calendar/?view=schedule&date=%s" % (BASE, day(0)), wait_until="networkidle")
            page.wait_for_selector('.cal-srow[data-ev="%s"]' % ids[1], timeout=20000)
            print("short page")
            need(page.locator('.cal-sday[data-date="%s"] .cal-srow' % day(1)).count() == 2, "two events on one day group under one day heading")
            need(page.locator(".cal-sday").count() >= 14, "days with events are grouped (%d)" % page.locator(".cal-sday").count())
            got = wait_for(lambda: page.query_selector('.cal-srow[data-ev="%s"]' % ids[35]), 15)
            need(got is not None, "page too short to scroll: the next 30 days load at once, no click")
            page.wait_for_timeout(800)
            clips = page.evaluate(CLIP_PROBE)
            for k in clips:
                fails.append("CLIP dark " + k)
            need(not clips, "CLIP probe dark: %d" % len(clips))
            os.makedirs(SHOT, exist_ok=True)
            page.screenshot(path=SHOT + "/schedule-dark-1280x1300.png")

            print("long page")
            small = his_hidden_ctx(browser, "light", cid, {"width": 1280, "height": 560})
            sp = small.new_page()
            sp.goto("%s/calendar/?view=schedule&date=%s" % (BASE, day(0)), wait_until="networkidle")
            sp.wait_for_selector('.cal-srow[data-ev="%s"]' % ids[1], timeout=20000)
            sp.wait_for_timeout(2000)
            need(sp.query_selector('.cal-srow[data-ev="%s"]' % ids[35]) is None, "a page that scrolls does not load more by itself")
            sp.screenshot(path=SHOT + "/schedule-light-1280x560.png")
            sp.evaluate("(q) => window.CalUI.openQuick(q)", {"start": day(2) + "T15:00:00", "end": day(2) + "T16:00:00", "calendar_id": cid})
            sp.fill('.cal-quick [name="title"]', TITLE + " Weekly")
            sp.click(".cal-quick .cal-opts")
            sp.wait_for_selector('.cal-ed [name="repeat"]', timeout=5000)
            weekly = sp.eval_on_selector('.cal-ed [name="repeat"]', "(s) => [...s.options].map((o) => o.value).find((v) => /week/i.test(v))")
            sp.select_option('.cal-ed [name="repeat"]', weekly)
            sp.click(".cal-ed .cal-save")
            wrows = sp.locator(".cal-srow", has_text=TITLE + " Weekly")
            need(wait_for(lambda: wrows.count() > 1), "a weekly event added shows its later weeks")
            sp.wait_for_timeout(2500)
            need(sp.locator('.cal-sday[data-date="%s"] .cal-srow' % day(2), has_text=TITLE + " Weekly").count() == 1, "and one row on its first day, not two")
            sp.evaluate("document.querySelector('.cal-loadmore').scrollIntoView()")
            sp.click(".cal-loadmore")
            got = wait_for(lambda: sp.query_selector('.cal-srow[data-ev="%s"]' % ids[35]), 15)
            need(got is not None, "Load more appends the next 30 days")
            need(sp.locator('.cal-srow[data-ev="%s"]' % ids[1]).count() == 1, "earlier days kept")
            lclips = sp.evaluate(CLIP_PROBE)
            for k in lclips:
                fails.append("CLIP light " + k)
            need(not lclips, "CLIP probe light: %d" % len(lclips))
            tl = his_hidden_ctx(browser, "light", cid, {"width": 1280, "height": 1300}).new_page()
            tl.goto("%s/calendar/?view=schedule&date=%s" % (BASE, day(0)), wait_until="networkidle")
            tl.wait_for_selector(".cal-srow", timeout=20000)
            tl.wait_for_timeout(1500)
            tl.screenshot(path=SHOT + "/schedule-light-1280x1300.png")
        finally:
            browser.close()
    refresh_server_calendars_after()
    need(testcal.his_snapshot() == before, "his events unchanged")


def refresh_server_calendars_after():
    import urllib.request
    urllib.request.urlopen(BASE + "/calendar/api/meta?refresh=1", timeout=60).read()


def find_ev(cid, summary):
    svc = gcal._get_service()
    for e in svc.events().list(calendarId=cid, q=summary, singleEvents=False).execute().get("items", []):
        if e.get("summary") == summary:
            return e
    return None


def stub_book(ctx):
    """The charges of an event come from here, never from his book. Returns the charges by event id (a list, or None
    for a failed read)."""
    charges: dict[str, Any] = {}

    def answer(r):
        u = r.request.url
        if "event-charges" in u:
            rows = charges.get(u.split("event_id=")[1].split("&")[0], [])
            if rows is None:
                return r.fulfill(status=500, json={"error": "stub"})
            return r.fulfill(json={"charges": rows, "total_cents": sum(x["amount_cents"] for x in rows), "mine_cents": sum(x["mine_cents"] for x in rows)})
        return r.fallback()
    ctx.route("**/finances/api/book/**", answer)
    ctx.route("**/calendar/api/places*", lambda r: r.fulfill(json={"results": []}))
    return charges


CORE = ("description", "location", "start", "end", "reminders", "transparency", "visibility", "colorId", "recurrence")


HTML_NOTE = '<p>Bring <b>two</b> bags</p>Door code 4412<br><ul><li>Side entrance</li></ul><a href="https://example.com/hub-test">the form</a>'


def editor(pw):
    now = datetime.now(NY)
    today = now.date()
    sun = today - timedelta(days=(today.weekday() + 1) % 7)
    days = [sun + timedelta(days=i) for i in range(7)]
    sunday, tue, wed, thu, fri = (days[i].isoformat() for i in (0, 2, 3, 4, 5))
    svc = gcal._get_service()
    before = testcal.his_snapshot()
    size = {"width": 1280, "height": 1000}
    with testcal.temp_calendar() as cid:
        def ins(name, start, end, **kw):
            return (svc.events().insert(calendarId=cid, body={
                "summary": TITLE + " " + name, "start": start, "end": end, **kw}).execute()["id"])
        card = ins("Card", timed(tue, 10), timed(tue, 11, 30), location="Test Hall", description="Notes https://example.com/hub-test")
        edid = ins("Editor", timed(wed, 10), timed(wed, 11), location="Juniper and Co", description=HTML_NOTE,
                   transparency="transparent", visibility="private",
                   reminders={"useDefault": False, "overrides": [{"method": "popup", "minutes": 30}]})
        mv = ins("Move", timed(thu, 10), timed(thu, 11))
        ser = ins("Series", timed(fri, 14), timed(fri, 15), recurrence=["RRULE:FREQ=WEEKLY;COUNT=4"])
        gone = ins("Gone", timed(tue, 16), timed(tue, 17))
        once = ins("Once", timed(thu, 14), timed(thu, 15))
        browser = pw.chromium.launch(channel="chrome")
        try:
            dark = his_hidden_ctx(browser, "dark", cid, size)
            charges = stub_book(dark)
            refresh_server_calendars(dark)
            page = dark.new_page()
            page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
            writes: list[str] = []
            page.on("request", lambda r: writes.append(r.method + " " + (r.post_data or "")) if r.method != "GET" and "/calendar/api/" in r.url else None)
            url = "%s/calendar/?view=week&date=%s" % (BASE, wed)

            def load(p):
                p.goto(url, wait_until="networkidle")
                p.wait_for_selector('.cal-chip[data-ev="%s"]' % edid, timeout=20000)
                p.evaluate("document.querySelector('.cal-wk-scroll').scrollTop = 7 * 68")
                p.wait_for_timeout(500)

            def chip(p, eid, prefix=False):
                return p.locator('.cal-chip[data-ev%s="%s"]' % ("^" if prefix else "", eid)).first

            def quick_drag(p, h=9):
                geo = p.evaluate("""() => { const c = document.querySelector('.cal-col[data-date="%s"]').getBoundingClientRect();
                  return {x: c.left + c.width / 2, top: document.querySelector('.cal-cols').getBoundingClientRect().top}; }""" % sunday)
                drag(p, geo["x"], geo["top"] + (h + 7 / 60) * 68, geo["x"], geo["top"] + (h + 1 + 20 / 60) * 68)
                p.wait_for_selector(".cal-quick", timeout=5000)

            def esc_all(p):
                for _ in range(3):
                    p.keyboard.press("Escape")
                    p.wait_for_timeout(250)

            def shots(p, theme):
                os.makedirs(SHOT, exist_ok=True)
                chip(p, card).click()
                p.wait_for_selector(FORM + " .cal-sw", timeout=10000)
                p.wait_for_timeout(600)
                p.screenshot(path="%s/editor-event-%s.png" % (SHOT, theme))
                esc_all(p)
                quick_drag(p, 15)
                p.fill('.cal-quick [name="title"]', TITLE + " Shot")
                p.wait_for_timeout(300)
                p.screenshot(path="%s/editor-quick-%s.png" % (SHOT, theme))
                esc_all(p)
                b = chip(p, ser, True).bounding_box()
                drag(p, b["x"] + b["width"] / 2, b["y"] + 14, b["x"] + b["width"] / 2, b["y"] + 38)
                p.wait_for_selector(".cal-scope", timeout=5000)
                p.wait_for_timeout(300)
                p.screenshot(path="%s/editor-repeat-%s.png" % (SHOT, theme))
                p.click(".cal-scope .cal-cancel")
                p.wait_for_timeout(600)

            load(page)

            def opened(p, eid, prefix=False, ready=True):
                chip(p, eid, prefix).click()
                p.wait_for_selector(FORM, timeout=5000)
                if ready:
                    p.wait_for_selector(FORM + " [name=desc]:enabled", timeout=20000)

            def closed(p):
                p.wait_for_selector(FORM, state="detached", timeout=5000)

            def val(f):
                return page.input_value('%s [name="%s"]' % (FORM, f))

            def settled():      # the saves so far have been read back, so a chip shows what Google holds
                page.wait_for_timeout(2500)

            def outside():
                page.mouse.move(4, 400)
                page.mouse.move(6, 420)
                page.mouse.down()
                page.mouse.up()

            print("opened event")
            opened(page, card)
            need(val("title") == TITLE + " Card" and (val("sd"), val("st"), val("ed"), val("et")) == (tue, "10:00", tue, "11:30"), "form shows the title and time")
            need(page.locator(FORM + " [name=cal] option:checked").inner_text().startswith(testcal.TEST_CAL_PREFIX), "form shows the calendar")
            need(val("loc") == "Test Hall" and "destination=Test%20Hall" in (page.get_attribute(FORM + " .cal-evf-loc a", "href") or ""), "form shows the place, with Directions")
            need("example.com" in (page.get_attribute(FORM + ' [data-f="link"]', "href") or ""), "form shows the link")
            need(page.locator(FORM + " .cal-del").count() == 1 and page.locator(FORM + " .cal-evf-sum").count() == 0, "Delete offered, no Spending row without charges")
            for how, act in (("Done", lambda: page.click(FORM + " .cal-done")), ("the X", lambda: page.click(FORM + " .cal-ico")), ("a press outside", outside)):
                if page.locator(FORM).count() == 0:
                    opened(page, card)
                act()
                closed(page)
                need(writes == [], "%s with nothing changed sends nothing %s" % (how, writes))
            opened(page, card)
            page.fill(FORM + " [name=title]", TITLE + " Dropped")
            page.keyboard.press("Escape")
            closed(page)
            page.wait_for_timeout(400)
            need(writes == [] and "Dropped" not in chip(page, card).inner_text(), "Escape discards")

            print("opened event: title in place, notes untouched")
            raw0 = gcal.get_event(edid, cid)
            opened(page, edid)
            need(val("desc") == "Bring two bags\nDoor code 4412\nSide entrance\nthe form (https://example.com/hub-test)", "HTML notes read as text (%r)" % val("desc"))
            need(val("loc") == "Juniper and Co", "the raw location, not the display one")
            need(page.locator(FORM + " [name=notif] option:checked").inner_text() == "30 min before", "a reminder of its own is named")
            sw = page.locator(FORM + " .cal-sw").count()
            need(sw == 25, "colour picker shows Calendar default plus 24 swatches (%d)" % sw)
            page.fill(FORM + " [name=title]", TITLE + " Editor renamed")
            page.click(FORM + " .cal-done")
            need("Editor renamed" in chip(page, edid).inner_text(), "the calendar shows it in the press")
            need(wait_for(lambda: gcal.get_event(edid, cid).get("summary") == TITLE + " Editor renamed"), "title saved")
            raw1 = gcal.get_event(edid, cid)
            diff = [k for k in CORE if raw0.get(k) != raw1.get(k)]
            need(not diff, "Google's other fields are byte-identical after a title-only save, HTML notes included (changed: %s)" % diff)
            settled()

            print("opened event: a press outside saves, colour, notes")
            opened(page, edid)
            page.fill(FORM + " [name=et]", "11:30")
            outside()
            need(wait_for(lambda: ev_wall(cid, edid)[1].strftime("%H:%M") == "11:30"), "a press outside saves the new end")
            settled()
            opened(page, edid)
            pick = page.locator(FORM + " .cal-sw[data-label]:not([data-label=''])").nth(3)
            lab = pick.get_attribute("data-label")
            pick.click()
            page.fill(FORM + " [name=desc]", "Line one\nLine two")
            page.click(FORM + " .cal-done")
            need(wait_for(lambda: gcal.get_event(edid, cid).get("eventLabelId") == lab), "colour change saved as a label id")
            need(gcal.get_event(edid, cid).get("description") == "Line one\nLine two", "edited notes saved as plain text (%r)" % gcal.get_event(edid, cid).get("description"))
            settled()

            print("opened event: repeating")
            opened(page, ser, True)
            need(page.locator(FORM + " [name=repeat] option:checked").inner_text() == "Custom (kept)", "repeat shows Custom (kept) for a COUNT rule")
            page.fill(FORM + " [name=title]", TITLE + " One night")
            page.click(FORM + " .cal-done")
            page.wait_for_selector(".cal-scope", timeout=5000)
            page.click(".cal-scope .cal-cancel")
            page.wait_for_timeout(400)
            need(val("title") == TITLE + " One night", "cancelling the question returns to the form with the text")
            page.click(FORM + " .cal-done")
            page.wait_for_selector(".cal-scope", timeout=5000)
            page.click(".cal-scope .cal-ok")

            def nights():
                return [e.get("summary", "").replace(TITLE + " ", "") for e in sorted(svc.events().instances(calendarId=cid, eventId=ser).execute()["items"], key=lambda e: e["start"]["dateTime"])]
            need(wait_for(lambda: nights() == ["One night", "Series", "Series", "Series"]), "this event: one night renamed (%s)" % nights())
            settled()
            opened(page, ser, True)
            page.fill(FORM + " [name=loc]", "Side Door")
            page.click(FORM + " .cal-done")
            page.wait_for_selector(".cal-scope", timeout=5000)
            page.check(".cal-scope [value=all]")
            page.click(".cal-scope .cal-ok")
            need(wait_for(lambda: gcal.get_event(ser, cid).get("location") == "Side Door"), "all events: the series has the place")
            settled()
            opened(page, once)
            page.select_option(FORM + " [name=repeat]", "daily")
            page.click(FORM + " .cal-done")
            need(wait_for(lambda: gcal.get_event(once, cid).get("recurrence") == ["RRULE:FREQ=DAILY"]), "a one-off event can be made to repeat")
            settled()

            print("opened event: refused, early, locked")
            one = re.compile(r"/calendar/api/events/[^/?]+(\?.*)?$")
            page.route(one, lambda r: r.fulfill(status=400, json={"error": "forced refusal"}) if r.request.method == "PATCH" else r.continue_())
            opened(page, card)
            page.fill(FORM + " [name=title]", TITLE + " Refused")
            page.click(FORM + " .cal-done")
            page.wait_for_selector(FORM + " .cal-ed-err", timeout=8000)
            need("Forced refusal" in page.locator(FORM + " .cal-ed-err").inner_text() and val("title") == TITLE + " Refused", "a refused save opens the form again with the text and the reason")
            need("Refused" not in chip(page, card).inner_text() and page.locator(".hub-save-card").count() == 0, "the change is off the calendar, no second Not saved card")
            page.screenshot(path=SHOT + "/editor-refused-dark.png")
            page.keyboard.press("Escape")
            closed(page)
            page.unroute(one)
            held: list[Any] = []
            page.route(one, lambda r: held.append(r) if r.request.method == "GET" else r.continue_())
            opened(page, card, ready=False)
            page.fill(FORM + " [name=title]", TITLE + " Card early")
            need(page.locator(FORM + " :is([name=repeat], [name=notif], [name=desc]):disabled").count() == 3, "repeat, reminder and notes wait for the raw event")
            wait_for(lambda: held or page.wait_for_timeout(100), 10)
            for r in held:
                r.continue_()
            page.unroute(one)
            page.wait_for_selector(FORM + " [name=desc]:enabled", timeout=20000)
            need(val("title") == TITLE + " Card early" and "example.com" in val("desc"), "the title typed before it came is kept, the notes fill in")
            page.click(FORM + " .cal-done")
            need(wait_for(lambda: gcal.get_event(card, cid).get("summary") == TITLE + " Card early"), "and saves")
            settled()

            def lock(r):
                j = r.fetch().json()
                for e in j["events"]:
                    if e["id"] == card:
                        e.update(can_edit=False, can_time=False, can_color=False, can_calendar=False)
                r.fulfill(json=j)
            days_read = re.compile(r"/calendar/api/events\?")
            page.route(days_read, lock)
            charges[card] = [{"uid": "t9", "payee": "Whole Foods", "memo": "Pie", "amount_cents": 2199, "mine_cents": 2199}]
            load(page)
            writes.clear()
            opened(page, card, ready=False)
            page.wait_for_selector(FORM + " .cal-evf-sum", timeout=5000)
            need(page.locator(FORM + " :is(input, select, textarea):enabled").count() == 0 and page.locator(FORM + " .cal-del").count() == 0, "a locked calendar: every field disabled, no Delete")
            page.click(FORM + " .cal-evf-sum")
            need(page.locator(FORM + " .cal-evf-charge").is_visible(), "a locked calendar: Spending opens")
            page.click(FORM + " .cal-done")
            closed(page)
            need(writes == [], "a locked calendar: Done just closes")
            page.unroute(days_read)

            print("spending")

            def cost(uid, payee, memo, cents, mine=None):
                return {"uid": uid, "payee": payee, "memo": memo, "amount_cents": cents, "mine_cents": cents if mine is None else mine}

            def spending(rows):
                charges[card] = rows
                load(page)
                opened(page, card)
                page.wait_for_timeout(800)
                s = page.locator(FORM + " .cal-evf-sum")
                line = s.inner_text().split("\n") if s.count() else None
                if line:
                    need(s.get_attribute("aria-expanded") == "false", "Spending starts closed")
                    s.click()
                tots = page.locator(FORM + " .cal-evf-tots")
                return line, page.locator(FORM + " .cal-evf-charge").count(), tots.inner_text().split("\n") if tots.count() else []
            got = spending([cost("t1", "Chase ATM", "Cash", 6000)])
            need(got == (["Chase ATM", "$60.00"], 1, []), "one charge: shop and amount, no total (%s)" % (got,))
            need(page.get_attribute(FORM + " .cal-evf-charge", "href") == "/finances/?txn=t1#transactions", "a charge links to Finances")
            got = spending([cost("t1", "Blue Bottle", "Latte", 1450), cost("t2", "Joe's Pizza", "", 2200), cost("t3", "Uber", "Home", 3000)])
            need(got == (["3 charges", "$66.50"], 3, ["Total", "$66.50"]), "three charges: count and total (%s)" % (got,))
            got = spending([cost("t1", "Uber", "Ride", 3000, 1500)])
            need(got == (["Uber", "$30.00"], 1, ["Your part", "$15.00"]), "a shared charge: your part (%s)" % (got,))
            need(spending([])[0] is None and spending(None)[0] is None, "no charges, or a failed read: no row")
            esc_all(page)

            print("a link to an event")
            def link(eid, day):
                page.goto("%s/calendar/?event=%s&cal=%s&view=day#%s" % (BASE, eid, cid, day), wait_until="load")
            link(card, tue)
            page.wait_for_selector(FORM, timeout=20000)
            at = page.evaluate("location.search + location.hash")
            need(val("title") == TITLE + " Card early" and at == "?view=day" + ("" if tue == today.isoformat() else "#" + tue), "opens the event on its day, event and cal leave the address (%s)" % at)
            esc_all(page)
            page.reload(wait_until="networkidle")
            page.wait_for_timeout(800)
            need(page.locator(FORM).count() == 0, "a reload does not open it again")
            svc.events().delete(calendarId=cid, eventId=gone).execute()
            link(gone, tue)
            page.wait_for_selector(".cal-toast", timeout=20000)
            page.wait_for_timeout(300)
            need("no longer on the calendar" in page.locator(".cal-toast").inner_text(), "a deleted event says so")
            page.route(one, lambda r: r.fulfill(status=429, json={"error": "busy"}))
            link(card, tue)
            page.wait_for_selector(".cal-toast", timeout=20000)
            need("could not be opened" in page.locator(".cal-toast").inner_text(), "any other failure is not read as deleted")
            page.unroute(one)
            load(page)

            print("quick create")
            quick_drag(page)
            need(page.input_value('.cal-quick [name="st"]') == "09:00" and page.input_value('.cal-quick [name="et"]') == "10:30", "quick popup time is editable and starts at 09:00 to 10:30")
            page.fill('.cal-quick [name="title"]', TITLE + " More")
            page.fill('.cal-quick [name="st"]', "09:30")
            page.click(".cal-quick .cal-opts")
            page.wait_for_selector(".cal-ed", timeout=5000)
            need(page.input_value('.cal-ed [name="title"]') == TITLE + " More" and page.input_value('.cal-ed [name="st"]') == "09:30",
                 "More options carries the typed title and edited time")
            esc_all(page)
            quick_drag(page)
            page.fill('.cal-quick [name="title"]', TITLE + " Quick")
            page.select_option('.cal-quick [name="cal"]', cid)
            page.click(".cal-quick .cal-save")
            q = wait_for(lambda: find_ev(cid, TITLE + " Quick"))
            need(q is not None, "quick Create makes the event on the temporary calendar")
            if q:
                need(not (q.get("reminders") or {}).get("useDefault"), "new event saves with reminders.useDefault false (%s)" % q.get("reminders"))
                s, e = ev_wall(cid, q["id"])
                need((s.hour, s.minute, e.hour, e.minute) == (9, 0, 10, 30), "quick event is 9:00 to 10:30 (%s to %s)" % (s, e))
            page.wait_for_timeout(1500)
            page.click(".cal-create")
            page.wait_for_selector(".cal-quick", timeout=5000)
            tom = (today + timedelta(days=1)).isoformat()
            need(page.input_value('.cal-quick [name="sd"]') == tom and page.input_value('.cal-quick [name="st"]') == "09:00",
                 "Create button opens tomorrow at 9:00")
            esc_all(page)

            print("recurring drag and failures")
            b = chip(page, ser, True).bounding_box()
            y0 = b["y"]
            drag(page, b["x"] + b["width"] / 2, b["y"] + 14, b["x"] + b["width"] / 2, b["y"] + 38)
            page.wait_for_selector(".cal-scope", timeout=5000)
            need(page.locator(".cal-scope .cal-radio").count() == 3, "recurring drag shows the three-way dialog")
            page.click(".cal-scope .cal-cancel")
            page.wait_for_timeout(800)
            b = chip(page, ser, True).bounding_box()
            assert b is not None
            need(abs(b["y"] - y0) < 3, "Cancel snaps the chip back")
            series_ev = find_ev(cid, TITLE + " Series")
            assert series_ev is not None
            need(gcal.get_event(ser, cid)["start"] == series_ev["start"], "Cancel wrote nothing")

            m0 = gcal.get_event(mv, cid)["start"]
            b = chip(page, mv).bounding_box()
            y0 = b["y"]
            page.route(re.compile(r"/calendar/api/events/[^/?]+$"), lambda r: r.fulfill(status=500, content_type="application/json", body='{"error":"forced failure"}')
                       if r.request.method == "PATCH" else r.continue_())
            drag(page, b["x"] + b["width"] / 2, b["y"] + 14, b["x"] + b["width"] / 2, b["y"] + 38)
            page.wait_for_selector(".hub-save-card", timeout=8000)
            words = page.locator(".hub-save-card").inner_text()
            need("not saved" in words.lower() and "forced failure" in words.lower(), "forced 500 shows the Not saved card with the reason (%r)" % words)
            page.wait_for_timeout(1500)
            need(abs(chip(page, mv).bounding_box()["y"] - y0) < 3 and gcal.get_event(mv, cid)["start"] == m0, "forced 500 snaps back, Google unchanged")
            page.unroute(re.compile(r"/calendar/api/events/[^/?]+$"))

            page.click(".hub-save-card >> text=Dismiss")
            page.route(re.compile(r"/calendar/api/events/[^/?]+$"), lambda r: r.abort("timedout") if r.request.method == "PATCH" else r.continue_())
            b = chip(page, mv).bounding_box()
            drag(page, b["x"] + b["width"] / 2, b["y"] + 14, b["x"] + b["width"] / 2, b["y"] + 38)
            page.wait_for_selector(".hub-save-card", timeout=8000)
            need("Not confirmed" in page.locator(".hub-save-card").inner_text(), "a save cut off shows the Not confirmed card")
            page.unroute(re.compile(r"/calendar/api/events/[^/?]+$"))
            page.wait_for_timeout(3500)
            need(abs(chip(page, mv).bounding_box()["y"] - y0) < 3
                 and gcal.get_event(mv, cid)["start"] == m0, "then Google's state shows (unchanged)")

            print("render")
            clips = page.evaluate(CLIP_PROBE)
            for k in clips:
                fails.append("CLIP dark " + k)
            need(not clips, "CLIP probe dark: %d" % len(clips))
            load(page)
            shots(page, "dark")
            pc = his_hidden_ctx(browser, "dark", cid, PHONE)
            stub_book(pc)
            ph = pc.new_page()
            ph.goto("%s/calendar/?view=day&date=%s" % (BASE, tue), wait_until="networkidle")
            ph.wait_for_selector('.cal-chip[data-ev="%s"]' % card, timeout=20000)
            opened(ph, card)
            ph.wait_for_timeout(400)
            box, foot = ph.locator(FORM).bounding_box(), ph.locator(FORM + " .cal-evf-foot").bounding_box()
            need(box["x"] == 0 and box["width"] == 390 and round(box["y"] + box["height"]) == 844 and round(foot["y"] + foot["height"]) <= 844, "phone: a sheet from the bottom, its buttons on screen (%s)" % box)
            need(ph.evaluate(CLIP_PROBE) == [] and ph.evaluate("document.documentElement.scrollWidth") <= 390, "phone: nothing clipped, no sideways scroll")
            ph.screenshot(path=SHOT + "/editor-event-phone-dark.png")
            lt = his_hidden_ctx(browser, "light", cid, size)
            stub_book(lt)
            lp = lt.new_page()
            load(lp)
            shots(lp, "light")
        finally:
            browser.close()
    refresh_server_calendars_after()
    need(testcal.his_snapshot() == before, "his events unchanged")



PHONE = {"width": 390, "height": 844}


def phone(pw):
    """390x844: only Day and Schedule, the rail is a drawer, a tap on an empty slot opens the quick popup."""
    before = testcal.his_snapshot()
    # ponytail: nothing here saves an event, so no temp calendar (spares Google's calendar-create quota)
    browser = pw.chromium.launch(channel="chrome")
    try:
        x = browser.new_context(viewport=PHONE, is_mobile=True, has_touch=True, service_workers="block")
        x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','dark');localStorage.setItem('cal.view','week')")
        stub_book(x)
        refresh_server_calendars(x)
        page = x.new_page()
        page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
        page.goto(BASE + "/calendar/?view=week", wait_until="networkidle")
        page.wait_for_selector(".cal-wk", timeout=20000)
        page.wait_for_timeout(500)
        labels = page.evaluate("() => [...document.querySelectorAll('.cal-seg .hub-btn')].map(b => b.textContent)")
        need(labels == ["Day", "Schedule"], "view switch offers only Day and Schedule (%s)" % labels)
        need(page.evaluate("document.querySelectorAll('.cal-dh').length") == 1, "a stored week view falls back to one Day column")
        need(not page.locator("#cal-rail").is_visible(), "the rail starts closed")
        need(page.locator(".cal-menu").is_visible(), "the menu button is in the top bar")
        page.tap(".cal-menu")
        page.wait_for_timeout(400)
        box = page.locator("#cal-rail").bounding_box()
        need(page.locator("#cal-rail").is_visible() and box and box["x"] >= -1 and box["width"] <= 390,
             "the rail opens as a drawer inside the screen %s" % box)
        need(page.locator("#cal-rail .cal-mini").is_visible() and page.locator("#cal-rail .cal-create").is_visible()
             and page.locator("#cal-rail .cal-list").is_visible(), "drawer holds Create, mini month and calendar list")
        page.screenshot(path=SHOT + "/final-drawer-dark-390x844.png")
        need(page.evaluate(CLIP_PROBE) == [], "no clipped element with the drawer open %s" % page.evaluate(CLIP_PROBE))
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        need(not page.locator("#cal-rail").is_visible(), "Esc closes the drawer")
        page.tap(".cal-menu")
        page.wait_for_timeout(300)
        page.tap(".cal-drawer-scrim", position={"x": 360, "y": 400})
        page.wait_for_timeout(400)
        need(not page.locator("#cal-rail").is_visible(), "tapping the scrim closes the drawer")
        r = page.locator(".cal-col").bounding_box()   # the column is the whole 24 hours, so aim at the screen, not the column
        free = page.evaluate("""([x]) => { for (let y = 340; y < 640; y += 20) if (document.elementFromPoint(x, y)?.classList.contains('cal-col')) return y; }""", [r["x"] + r["width"] / 2])   # not on one of his events
        need(free is not None, "an empty slot is on screen")
        page.touchscreen.tap(r["x"] + r["width"] / 2, free)
        page.wait_for_selector(".cal-quick", timeout=5000)
        need(page.locator(".cal-quick").is_visible(), "tapping an empty slot opens the quick popup")
        qb = page.locator(".cal-quick").bounding_box()
        need(qb["x"] >= 0 and qb["x"] + qb["width"] <= 390, "the quick popup fits the screen %s" % qb)
        page.keyboard.press("Escape")
        page.wait_for_timeout(500)
        need(page.locator(".cal-quick").count() == 0, "Esc closes the popup")
        page.tap(".cal-seg .hub-btn:has-text('Schedule')")
        page.wait_for_selector(".cal-sched", timeout=10000)
        page.wait_for_timeout(500)
        need(page.evaluate("document.documentElement.scrollWidth") <= 390, "no sideways scroll")
    finally:
        browser.close()
    refresh_server_calendars_after()
    need(testcal.his_snapshot() == before, "his events unchanged")


def keys(pw):
    """t d w m a j k left right c Esc act; none fires while a field has focus; a popup lets only Esc act."""
    today = datetime.now(NY).date()
    start = (today + timedelta(days=10)).isoformat()
    browser = pw.chromium.launch(channel="chrome")
    try:
        x = browser.new_context(viewport={"width": 1280, "height": 1000}, service_workers="block")
        x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','dark')")
        page = x.new_page()
        page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
        page.goto("%s/calendar/?view=week&date=%s" % (BASE, start), wait_until="networkidle")
        page.wait_for_selector(".cal-wk", timeout=20000)
        def st():
            return page.evaluate("() => { const p = new URLSearchParams(location.search); return [p.get('view'), location.hash.slice(1) || '%s']; }" % today.isoformat())
        def press(k):
            return (page.keyboard.press(k), page.wait_for_timeout(350))
        press("t")
        need(st()[1] == today.isoformat(), "t goes to today %s" % st())
        for k, v in (("d", "day"), ("w", "week"), ("m", "month"), ("a", "schedule")):
            press(k)
            need(st()[0] == v, "%s opens %s %s" % (k, v, st()))
        press("w")
        press("t")
        d0 = st()[1]
        for k, step in (("j", 7), ("k", -7), ("ArrowRight", 7), ("ArrowLeft", -7)):
            press(k)
            want = (date.fromisoformat(d0) + timedelta(days=step)).isoformat()
            need(st()[1] == want, "%s steps to %s %s" % (k, want, st()))
            press({"j": "k", "k": "j", "ArrowRight": "ArrowLeft", "ArrowLeft": "ArrowRight"}[k])
        need(st()[1] == d0, "stepping back returns to %s" % d0)
        press("c")
        page.wait_for_selector(".cal-quick", timeout=5000)
        need(True, "c opens the create popup")
        title = page.locator(".cal-quick input[name=title]")
        need(title.evaluate("e => document.activeElement === e"), "the title field has focus")
        view0 = st()
        for k in "dmatjk":
            page.keyboard.type(k)
        page.wait_for_timeout(300)
        need(st() == view0 and title.input_value() == "dmatjk", "typing d m a t j k in a field fires nothing (%s)" % title.input_value())
        page.locator(".cal-quick").click(position={"x": 5, "y": 5})   # focus leaves the field, the popup stays
        press("m")
        press("ArrowRight")
        press("t")
        need(st() == view0, "with a popup open only Esc acts %s" % st())
        press("Escape")
        page.wait_for_timeout(400)
        need(page.locator(".cal-quick").count() == 0, "Esc closes the popup")
        page.click(".cal-mini-day >> nth=10")
        page.wait_for_timeout(300)
        press("m")
        need(st()[0] == "month", "keys still work after the popup")
    finally:
        browser.close()


def shots(pw):
    """The final screenshot set: Day, Week, Month, Schedule at 2560x1300 and 1280x1300, then Day and Schedule at 390x844, dark and light."""
    os.makedirs(SHOT, exist_ok=True)
    today = datetime.now(NY).date().isoformat()
    browser = pw.chromium.launch(channel="chrome")
    try:
        sizes = [(2560, 1300, ("day", "week", "month", "schedule")), (1280, 1300, ("day", "week", "month", "schedule")), (390, 844, ("day", "schedule"))]
        for surface in ("dark", "light"):
            for w, h, views in sizes:
                x = browser.new_context(viewport={"width": w, "height": h}, service_workers="block", is_mobile=w < 700, has_touch=w < 700)
                x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','%s')" % surface)
                page = x.new_page()
                page.on("pageerror", lambda e: fails.append("PAGEERROR " + str(e)))
                for v in views:
                    for _try in range(3):   # the Hub restarts now and then; a page that never mounted is loaded again
                        page.goto("%s/calendar/?view=%s&date=%s" % (BASE, v, today), wait_until="networkidle")
                        try:
                            page.wait_for_selector(".cal-wk, .cal-month, .cal-sched", timeout=12000)
                            break
                        except Exception:
                            if _try == 2:
                                raise
                            time.sleep(10)
                    page.wait_for_timeout(1200)
                    clip = page.evaluate(CLIP_PROBE)
                    name = "final-%s-%s-%dx%d" % (v, surface, w, h)
                    need(clip == [], "%s: clipped elements %s" % (name, clip))
                    if v in ("day", "week"):
                        need(page.evaluate("document.querySelectorAll('.cal-now').length") == 1, "%s: now-line on today" % name)
                    page.screenshot(path="%s/%s.png" % (SHOT, name))
                x.close()
        # FAMILY is listed and its events open locked
        x = browser.new_context(viewport={"width": 1280, "height": 1300}, service_workers="block")
        x.add_init_script("localStorage.setItem('hub.theme','liquid');localStorage.setItem('hub.surface','dark')")
        stub_book(x)
        page = x.new_page()
        page.goto("%s/calendar/?view=schedule&date=%s" % (BASE, today), wait_until="networkidle")
        page.wait_for_selector(".cal-sched", timeout=20000)
        page.wait_for_timeout(800)
        need(page.locator(".cal-list-row", has_text="FAMILY").count() == 1, "FAMILY is listed in the calendar list")
        rows = page.locator(".cal-srow", has=page.locator(".cal-scal", has_text="FAMILY"))
        if rows.count():
            rows.first.click()
            page.wait_for_selector(FORM, timeout=5000)
            need(page.locator(FORM + " :is(input, select, textarea):enabled").count() == 0, "a FAMILY event opens locked")
        else:   # no FAMILY event in range: serve one real row as a FAMILY reader row and open it
            fam = [c["id"] for c in page.evaluate("() => fetch('/calendar/api/meta').then(r => r.json())")["calendars"] if c["name"] == "FAMILY"][0]

            def as_family(route):
                j = route.fetch().json()
                ev = next(e for e in j["events"] if not e.get("all_day"))
                ev.update(calendar_id=fam, summary="ZZ family read-only probe", can_edit=False, can_time=False, can_color=False, can_calendar=False)
                route.fulfill(json=j)
            page.route("**/calendar/api/events?*", as_family)
            page.reload(wait_until="networkidle")
            page.wait_for_selector(".cal-sched", timeout=20000)
            page.wait_for_timeout(800)
            page.locator(".cal-srow", has_text="ZZ family read-only probe").first.click()
            page.wait_for_selector(FORM, timeout=5000)
            need(page.locator(FORM + " [name=cal] option:checked").inner_text() == "FAMILY", "the opened event names FAMILY")
            need(page.locator(FORM + " :is(input, select, textarea):enabled").count() == 0, "a FAMILY (can_edit false) event opens locked")
            need(page.locator(FORM + " .cal-del").count() == 0, "a FAMILY (can_edit false) event offers no Delete")
            page.wait_for_timeout(400)
            page.screenshot(path=SHOT + "/final-family-card-dark-1280x1300.png")
        x.close()
    finally:
        browser.close()


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "week"
    runs = {"week": week, "month": month, "schedule": schedule, "editor": editor, "phone": phone, "keys": keys, "shots": shots}
    if cmd not in runs and cmd != "all":
        print("not implemented yet: " + cmd)
        sys.exit(2)
    # takes turns with other tabs' tests while the PC is full; dashboard/ is on the path already
    import workload  # pyright: ignore[reportMissingImports]
    workload.wait_turn("Calendar page check")
    with sync_playwright() as pw:
        for name in (runs if cmd == "all" else [cmd]):
            print("== " + name)
            runs[name](pw)
    print()
    if fails:
        print("%d finding(s):" % len(fails))
        for f in fails:
            print("  " + f)
        sys.exit(1)
    print("clean")


main()
