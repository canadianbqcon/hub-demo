import pytest

import app as hub_app
from gaming import api


def _by_id(d):
    return {g["id"]: g for g in d["games"]}


def test_games_and_their_modules():
    d = api.summary()
    g = _by_id(d)
    assert [x["id"] for x in d["games"]] == ["league", "tft", "cs2", "clash", "idleslayer", "chess"]
    assert [m["url"] for m in g["league"]["modules"]] == [
        "/forge/", "/forge/patch", "/forge/stats", "/forge/draft", "/forge/edit"]
    assert [m["url"] for m in g["tft"]["modules"]] == ["/tft/"]
    assert [m["url"] for m in g["cs2"]["modules"]] == ["/armory/"]
    assert [m["url"] for m in g["clash"]["modules"]] == ["/clash/"]
    assert [m["url"] for m in g["idleslayer"]["modules"]] == ["/idleslayer/"]
    assert [m["url"] for m in g["chess"]["modules"]] == ["/chess/", "/chess/board/"]
    assert g["league"]["launch"][1] == "/forge/" and g["cs2"]["launch"][1] == "/armory/"
    assert all(x["count"] == len(x["modules"]) for x in d["games"])
    # modules are Hub pages, never outside artifact links
    assert all(m["url"].startswith("/") for x in d["games"] for m in x["modules"])


def test_stats_come_from_the_data(monkeypatch):
    monkeypatch.setattr(api, "_league_stats", lambda: {"patch": "26.22", "champions": 120, "sets": 4,
                                                       "rank": "Gold 1 66 LP", "record": "120W 111L"})
    monkeypatch.setattr(api, "_cs2_stats", lambda: {"mark": "$1,165.31", "items": 109})
    g = _by_id(api.summary())
    by_url = {m["url"]: m for m in g["league"]["modules"]}
    assert by_url["/forge/"]["stat"] == "4 saved sets"
    assert by_url["/forge/patch"]["stat"] == "Patch 26.22"
    assert by_url["/forge/stats"]["stat"] == "120W 111L"
    assert by_url["/forge/stats"]["desc"] == "Your rank, match history and champion record"
    assert g["league"]["headline"] == {"label": "Solo / Duo", "value": "Gold 1 66 LP"}
    assert g["cs2"]["modules"][0]["stat"] == "$1,165.31 across 109 items"
    assert g["cs2"]["headline"] == {"label": "Inventory", "value": "$1,165.31"}


def test_rank_reads_the_cached_profile(monkeypatch, tmp_path):
    (tmp_path / "forge-me.json").write_text('{"ranks": [{"queue": "FLEXRANKED", "tier": "BRONZE", "division": 2, '
                                            '"lp": 5, "win": 5, "lose": 3}, {"queue": "SOLORANKED", "tier": "GOLD", '
                                            '"division": 1, "lp": 66, "win": 120, "lose": 111}]}')
    monkeypatch.setattr(api, "_DATA", tmp_path)
    assert api._solo_rank() == {"rank": "Gold 1 66 LP", "record": "120W 111L"}
    (tmp_path / "forge-me.json").write_text('{"ranks": [{"queue": "SOLORANKED", "tier": "GOLD", "division": 1, "lp": 66, '
                                            '"win": 1, "lose": 1, "emblem": "https://x/gold.png"}]}')
    assert api._solo_rank()["emblem"] == "https://x/gold.png"  # the band shows the rank emblem
    headline = api._headline("league", api._solo_rank(), {})
    assert headline is not None
    assert headline["img"] == "https://x/gold.png"
    (tmp_path / "forge-me.json").write_text('{"ranks": []}')
    assert api._solo_rank() == {}


def test_no_rank_falls_back_to_patch(monkeypatch):
    monkeypatch.setattr(api, "_league_stats", lambda: {"patch": "26.22", "champions": 120, "sets": 4})
    monkeypatch.setattr(api, "_cs2_stats", lambda: {})
    g = _by_id(api.summary())
    assert g["league"]["headline"] == {"label": "Patch", "value": "26.22"}
    assert {m["url"]: m for m in g["league"]["modules"]}["/forge/stats"]["stat"] == ""


@pytest.mark.parametrize("which", ["_league_stats", "_cs2_stats", "_clash_stats"])
def test_a_failing_source_leaves_stat_blank_not_a_500(monkeypatch, which):
    def boom():
        raise RuntimeError("source down")
    monkeypatch.setattr(api, which, boom)
    r = hub_app.app.test_client().get("/gaming/api/summary")
    assert r.status_code == 200
    d = r.get_json()
    assert [x["id"] for x in d["games"]] == ["league", "tft", "cs2", "clash", "idleslayer", "chess"]
    assert all(m["stat"] == "" for x in d["games"] for m in x["modules"]
               if x["id"] == {"_league_stats": "league", "_cs2_stats": "cs2", "_clash_stats": "clash"}[which])


def test_summary_endpoint_shape():
    r = hub_app.app.test_client().get("/gaming/api/summary")
    assert r.status_code == 200
    assert set(r.get_json()) == {"games"}


def test_page_renders_shell():
    r = hub_app.app.test_client().get("/gaming/")
    assert r.status_code == 200
    body = r.get_data(as_text=True)
    assert 'id="root"' in body
    assert "/jsx/gaming/frontend/static/gaming.jsx" in body


def test_gaming_module_registered():
    from hub_modules import MODULES
    m = [x for x in MODULES if x["name"] == "gaming"]
    assert len(m) == 1 and m[0]["href"] == "/gaming/" and m[0]["tier"] == "life"


def test_artifacts_page_keeps_every_row_including_games():
    d = hub_app.app.test_client().get("/artifacts/api/data").get_json()
    assert "moved" not in d
    assert any(a.get("category") == "Games" for a in d["artifacts"])
    assert not any("game" in a for a in d["artifacts"])


def test_clash_band_listed():
    g = _by_id(api.summary())["clash"]
    assert g["name"] == "Clash of Clans" and g["count"] == 1
    assert [m["title"] for m in g["modules"]] == ["Village"]


def test_clash_stat_blank_when_db_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "_DATA", tmp_path)
    monkeypatch.setattr(api, "_league_stats", lambda: {"patch": "26.22", "sets": 4})
    monkeypatch.setattr(api, "_cs2_stats", lambda: {"mark": "$1.00", "items": 1})
    g = _by_id(api.summary())
    assert not (tmp_path / "clash.db").exists()
    assert all(m["stat"] == "" for m in g["clash"]["modules"]) and g["clash"]["headline"] is None
    assert g["league"]["modules"][0]["stat"] == "4 saved sets"
    assert g["cs2"]["modules"][0]["stat"] == "$1.00 across 1 items"


def test_clash_stat_counts_busy_builders(monkeypatch, tmp_path):
    import sqlite3
    from datetime import datetime, timedelta, timezone
    def f(d):
        return (datetime.now(timezone.utc) + timedelta(hours=d)).strftime("%Y-%m-%dT%H:%M:%SZ")
    c = sqlite3.connect(tmp_path / "clash.db")
    c.executescript("""CREATE TABLE account(tag TEXT, builders INTEGER, updated_at TEXT);
        CREATE TABLE upgrade(tag TEXT, facility TEXT, finishes_at TEXT);
        INSERT INTO account VALUES ('#A', 5, '2026-01-01'), ('#B', 6, '2026-02-01');""")
    c.executemany("INSERT INTO upgrade VALUES (?,?,?)", [("#B", "builder", f(5)), ("#B", "builder", f(30)),
                  ("#B", "builder", f(-1)), ("#B", "lab", f(2)), ("#A", "builder", f(1))])
    c.commit()
    c.close()
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["clash"]
    assert g["headline"] == {"label": "Builders busy", "value": "2 of 6"}
    assert g["modules"][0]["stat"].startswith("next free in 4h")  # band headline carries busy of total


def _idle_db(tmp_path):
    """A one-node idleslayer.db built from the real migration: Factory open, 100 SP banked."""
    import sqlite3
    from pathlib import Path
    mig = Path(__file__).resolve().parents[3] / "db" / "migrations" / "idleslayer" / "001_init.sql"
    sql = mig.read_text().split("-- +migrate down")[0]
    c = sqlite3.connect(tmp_path / "idleslayer.db")
    c.executescript(sql)
    cols = {r[1] for r in c.execute("PRAGMA table_info(node)")}
    row = {"id": "base:factory", "phase": "base", "section": "Tier 1", "name": "Factory", "wiki_cost": 140000,
           "effect": "x", "requires_raw": "", "requires_json": "[]", "requires_all": 1, "requires_flag": 0,
           "reset": "ua", "astral_locked": 0, "gate": None, "grade": "S", "why": "best"}
    row = {k: v for k, v in row.items() if k in cols}
    c.execute(f"INSERT INTO node({','.join(row)}) VALUES({','.join('?' * len(row))})", list(row.values()))
    c.execute("UPDATE state SET sp_banked=100 WHERE id=1")
    if not c.execute("SELECT 1 FROM state").fetchone():
        c.execute("INSERT INTO state(id, sp_banked) VALUES(1, 100)")
    c.commit()
    c.close()


def test_idleslayer_band_headline_is_the_target(monkeypatch, tmp_path):
    _idle_db(tmp_path)
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["idleslayer"]
    assert g["name"] == "Idle Slayer" and g["launch"][1] == "/idleslayer/"
    assert g["headline"] == {"label": "Target", "value": "Save for Factory", "sp": "139,900 more"}  # drawn with the SP icon
    assert g["modules"][0]["stat"] == "100 SP banked"


def test_idleslayer_band_blank_when_db_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["idleslayer"]
    assert not (tmp_path / "idleslayer.db").exists()
    assert g["headline"] is None and g["modules"][0]["stat"] == ""


def test_tft_band(monkeypatch):
    monkeypatch.setattr(api, "_tft_stats", lambda: {"rank": "Emerald IV 73 LP", "avg20": "5.35"})
    g = _by_id(api.summary())["tft"]
    assert g["name"] == "Teamfight Tactics" and g["launch"] == ["Open TFT", "/tft/"]
    assert g["headline"] == {"label": "Rank", "value": "Emerald IV 73 LP"}
    assert g["modules"][0]["stat"] == "Last 20: 5.35 avg"


def test_tft_band_missing_file(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["tft"]
    assert g["headline"] is None and g["modules"][0]["stat"] == ""


def test_tft_stats_read_the_cache(monkeypatch, tmp_path):
    import json
    import time
    games = [{"id": str(i), "t": 0, "place": 1 if i < 10 else 8} for i in range(30)]
    f = tmp_path / "tft-me.json"
    f.write_text(json.dumps({"data": {"rank": {"tier": "Emerald IV", "lp": 73}, "games": games},
                             "last_success_at": time.time()}))
    monkeypatch.setattr(api, "_DATA", tmp_path)
    assert api._tft_stats() == {"rank": "Emerald IV 73 LP", "avg20": "4.50"}
    f.write_text(json.dumps({"data": {"rank": {"tier": "EMERALD IV", "lp": 0}, "games": games},
                             "last_success_at": time.time() - 3 * 86400}))
    assert api._safe(api._tft_stats) == {}


def _chess_db(tmp_path):
    """data/chess.db from the real migrations: 12 losses decided in the middlegame, 2 more by a fork."""
    import sqlite3
    from pathlib import Path
    c = sqlite3.connect(tmp_path / "chess.db")
    for f in sorted((Path(__file__).resolve().parents[3] / "db" / "migrations" / "chess").glob("*.sql")):
        c.executescript(f.read_text().split("-- +migrate down")[0])
    for i in range(14):
        c.execute("INSERT INTO game (uuid, url, archive, end_epoch, time_class, time_control, colour, result, end_reason, "
                  "pgn, plies, pulled_at, status) VALUES (?, '', '2026/12', ?, 'rapid', '600', 'white', 'loss', "
                  "'resigned', '', 0, '', ?)", (f"g{i}", 1600000000 + i, "analyzed" if i < 12 else "pulled"))
        c.execute("INSERT INTO move_label (game_uuid, ply, label, win_drop, deciding) VALUES (?, 9, 'blunder', 30, 1)",
                  (f"g{i}",))
        c.execute("INSERT INTO tag (game_uuid, kind, name, ply) VALUES (?, ?, ?, 9)",
                  (f"g{i}",) + (("phase", "middlegame") if i < 12 else ("allowed", "fork")))
    c.commit()
    c.close()


def test_chess_band_headline_is_the_top_weak_spot(monkeypatch, tmp_path):
    _chess_db(tmp_path)
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["chess"]
    assert g["name"] == "Chess" and g["launch"] == ["Open Chess", "/chess/"]
    # the fork row has 2 games, under the 12-game gate, so it never heads the band
    assert g["headline"] == {"label": "Top weak spot", "value": "Decided in the middlegame"}
    assert g["modules"][0]["stat"] == "12 of 14 games analysed"


def test_chess_band_blank_when_db_missing(monkeypatch, tmp_path):
    monkeypatch.setattr(api, "_DATA", tmp_path)
    g = _by_id(api.summary())["chess"]
    assert not (tmp_path / "chess.db").exists()
    assert g["headline"] is None and g["modules"][0]["stat"] == ""
