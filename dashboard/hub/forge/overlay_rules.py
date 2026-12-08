"""Pure game rules for the League overlay.

Every function takes plain dicts (Riot Live Client `allgamedata` shapes) plus the
rules loaded from overlay-rules.json, and returns plain values. No network, no
Windows calls, so the tests run anywhere.
"""
import datetime
import json
import logging
import math
import pathlib

log = logging.getLogger("overlay_rules")

# Player tag thresholds (spec Design 1f).
SMURF_MAX_LEVEL = 60          # level under this ...
SMURF_MIN_WIN_PCT = 60        # ... and ranked win rate at or over this ...
SMURF_MIN_GAMES = 20          # ... over at least this many ranked games
ONE_TRICK_GAMES = 20          # ranked games looked at (OP.GG's match list caps at 20 of any queue) ...
ONE_TRICK_MIN_GAMES = 10      # ... of which at least this many must be there to judge
ONE_TRICK_MIN_PCT = 60        # one champion at or over this share of them
STREAK_MIN = 3

TRINKET_LEVEL = {"JUNGLE": 6, "UTILITY": 6}   # others use TRINKET_LEVEL_DEFAULT
TRINKET_LEVEL_DEFAULT = 9
WARD_LEVEL = {"JUNGLE": 6, "UTILITY": 6}   # jungle at 6: his call 2026-11-11, after the spec
WARD_LEVEL_DEFAULT = 9

# Plain key = Flash (or slot one without Flash); Shift form = other spell.
# Windows turns Shift+numpad into these navigation keys (spec Design 1g).
KEY_FOR_POSITION = {"TOP": "NUMPAD1", "MIDDLE": "NUMPAD2", "JUNGLE": "NUMPAD3",
                    "BOTTOM": "NUMPAD0", "UTILITY": "DECIMAL"}
SHIFT_KEYS = {"NUMPAD1": "END", "NUMPAD2": "DOWN", "NUMPAD3": "NEXT",
              "NUMPAD0": "INSERT", "DECIMAL": "DELETE"}

_TEAM = {"T1": "Blue", "T2": "Red"}
_LANE = {"L0": "bot", "L1": "mid", "L2": "top"}
_warned = set()


def load_rules(path):
    """Rules JSON with each entry collapsed to `override` if set, else `value`."""
    def walk(o):
        if "value" in o:
            return o["override"] if "override" in o else o["value"]
        return {k: walk(v) for k, v in o.items()}
    return walk(json.load(open(path)))


def refresh_rules(path, summoner_json):
    """Rewrite each spell's value from a Data Dragon summoner.json dict.

    Keeps `override`. A spell Data Dragon does not list for CLASSIC is left alone.
    """
    path = pathlib.Path(path)
    raw = json.load(open(path))
    base = {}
    for v in summoner_json["data"].values():
        if "CLASSIC" in v.get("modes", []) and v.get("cooldown"):
            base[v["name"]] = v["cooldown"][0]
    today = datetime.date.today().isoformat()
    for name, entry in raw["spells"].items():
        if name in base:
            entry.update(value=base[name], source="Data Dragon summoner.json",
                         patch=summoner_json["version"], fetched=today)
    path.write_text(json.dumps(raw, indent=1) + "\n")


def role_of(player):
    """His position; Practice Tool and blind games report "NONE", so Smite then means JUNGLE."""
    pos = player.get("position")
    if pos in KEY_FOR_POSITION:
        return pos
    s = player.get("summonerSpells") or {}
    return "JUNGLE" if any("Smite" in (v or {}).get("displayName", "") for v in s.values()) else None


def spell_name(name):
    """Unleashed / Primal Smite are Smite for icons and cooldowns."""
    return "Smite" if "Smite" in name else name


def _ids(items):
    """Item ids from Live Client {itemID: ...} dicts."""
    return {int(i["itemID"]) for i in items}


# ---------- objectives ----------
def _seconds(t):
    return max(0, math.ceil(t))


def objectives(events, game_time, rules, team_of=None):
    """One row per objective: dict(name, state, seconds).

    State is rebuilt from the whole event list each call. `team_of` maps a
    killer name to ORDER/CHAOS (DragonKill carries no team); a kill with no
    known team counts toward no team's four.
    """
    ob = rules["objectives"]
    team_of = team_of or {}
    seen, evs = set(), []
    for e in events:
        if not isinstance(e, dict) or "EventName" not in e or "EventTime" not in e:
            continue
        key = e.get("EventID")
        if key is None:
            key = (e["EventName"], e["EventTime"], json.dumps(e, sort_keys=True, default=str))
        if key in seen:
            continue
        seen.add(key)
        if e["EventTime"] <= game_time:
            evs.append(e)
    evs.sort(key=lambda e: e["EventTime"])

    drake = {"ready": ob["dragon"]["first"], "killed": False}
    elder = None            # set once a team has four
    teams = {}
    herald_killed = baron = None
    inhibs = {}
    for e in evs:
        t, n = e["EventTime"], e["EventName"]
        if n == "DragonKill":
            if e.get("DragonType") == "Elder":
                elder = {"ready": t + ob["elder"]["respawn"], "killed": True}
            else:
                team = e.get("Team") or team_of.get(e.get("KillerName"))
                teams[team] = teams.get(team, 0) + 1
                if team and teams[team] == 4:
                    elder = {"ready": t + ob["elder"]["spawn_after_fourth"], "killed": True}
                else:
                    drake = {"ready": t + ob["dragon"]["respawn"], "killed": True}
        elif n == "HeraldKill":
            herald_killed = t
        elif n == "BaronKill":
            baron = t + ob["baron"]["respawn"]
        elif n == "InhibKilled":
            parts = str(e.get("InhibKilled", "")).split("_")
            if len(parts) == 3 and parts[1] in _TEAM and parts[2] in _LANE:
                inhibs[f"Inhib {_TEAM[parts[1]]} {_LANE[parts[2]]}"] = t + ob["inhibitor"]["respawn"]

    def timed(name, rec):
        if game_time >= rec["ready"]:
            return {"name": name, "state": "up", "seconds": 0}
        return {"name": name, "state": "dead" if rec["killed"] else "pending",
                "seconds": _seconds(rec["ready"] - game_time)}

    rows = [timed("Elder" if elder else "Dragon", elder or drake)]
    g = ob["grubs"]
    if game_time >= g["despawn"]:
        rows.append({"name": "Grubs", "state": "gone", "seconds": 0})
    else:
        rows.append(timed("Grubs", {"ready": g["first"], "killed": False}))
    h = ob["herald"]
    if herald_killed is not None or game_time >= h["despawn"]:
        rows.append({"name": "Herald", "state": "gone", "seconds": 0})
    else:
        rows.append(timed("Herald", {"ready": h["first"], "killed": False}))
    rows.append(timed("Baron", {"ready": baron if baron is not None else ob["baron"]["first"],
                                "killed": baron is not None}))
    for name, ready in sorted(inhibs.items()):
        if game_time < ready:
            rows.append({"name": name, "state": "dead", "seconds": _seconds(ready - game_time)})
    return rows


# ---------- items ----------
def item_lead(players, my_team, costs):
    """(my team's item gold minus theirs, complete). Unknown ids count 0 and clear `complete`."""
    total = {}
    complete = True
    for p in players:
        for it in p.get("items", []):
            if it.get("consumable"):
                continue
            iid = int(it["itemID"])
            cost = costs.get(iid)
            if cost is None:
                complete = False
                if iid not in _warned:
                    _warned.add(iid)
                    log.warning("item id %s not in catalog", iid)
                cost = 0
            total[p["team"]] = total.get(p["team"], 0) + cost * int(it.get("count", 1))
    mine = total.get(my_team, 0)
    theirs = sum(v for k, v in total.items() if k != my_team)
    return mine - theirs, complete


def reminders(role, level, items, rules):
    """Trinket then Control Ward reminders still due at this level."""
    held = _ids(items)
    ids = rules["items"]
    out = []
    sweeper = role in TRINKET_LEVEL
    if level >= TRINKET_LEVEL.get(role, TRINKET_LEVEL_DEFAULT):
        trinket = ids["oracle_lens"] if sweeper else ids["farsight"]
        if trinket not in held:
            out.append("Sweeper" if sweeper else "Farsight")
    if level >= WARD_LEVEL.get(role, WARD_LEVEL_DEFAULT) and ids["control_ward"] not in held:
        out.append("Control Ward")
    return out


# ---------- summoner timers ----------
def cooldown(spell, haste, rules):
    """Cooldown in whole seconds after summoner haste, or None for an unknown spell."""
    base = rules["spells"].get(spell)
    if base is None:
        return None
    return int(base * 100 / (100 + haste) + 0.5)


def haste_for(enemy_items, rules):
    """Cosmic Insight is assumed; Lucidity boots add theirs when held."""
    h = rules["haste"]
    return h["cosmic"] + (h["lucidity"] if _ids(enemy_items) & set(h["lucidity_ids"]) else 0)


def hotkey_targets(players, my_team):
    """Plain key -> (champion, flash_spell, other_spell), or None for a missing or doubled position."""
    by_pos = {}
    for p in players:
        if p["team"] != my_team:
            by_pos.setdefault(p.get("position"), []).append(p)
    out = {}
    for pos, key in KEY_FOR_POSITION.items():
        found = by_pos.get(pos, [])
        if len(found) != 1:
            out[key] = None
            continue
        s = found[0]["summonerSpells"]
        one, two = (spell_name(s[k]["displayName"]) for k in ("summonerSpellOne", "summonerSpellTwo"))
        out[key] = (found[0]["championName"], two, one) if two == "Flash" else (found[0]["championName"], one, two)
    return out


# ---------- player tags ----------
def tags(profile):
    """Tags from a profile dict; None (lookup failed) gives ["?"], never "no tag".

    profile: level, ranked_games, ranked_wins, recent_results (newest first, W/L),
    recent_champs (last ranked games, newest first).
    """
    if not profile:
        return ["?"]
    out = []
    g = profile.get("ranked_games", 0)
    if (profile.get("level", 999) < SMURF_MAX_LEVEL and g >= SMURF_MIN_GAMES
            and profile.get("ranked_wins", 0) * 100 >= SMURF_MIN_WIN_PCT * g):
        out.append("smurf")
    champs = profile.get("recent_champs", [])[:ONE_TRICK_GAMES]
    if len(champs) >= ONE_TRICK_MIN_GAMES and max(champs.count(c) for c in set(champs)) * 100 >= ONE_TRICK_MIN_PCT * len(champs):
        out.append("one-trick")
    res = profile.get("recent_results", [])
    n = 0
    while n < len(res) and res[n] == res[0]:
        n += 1
    if n >= STREAK_MIN:
        out.append(f"{n}{res[0]} streak")
    return out
