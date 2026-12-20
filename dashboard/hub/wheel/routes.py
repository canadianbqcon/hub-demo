"""Which write routes the wheel guard refuses. One table, one lookup. See CLAUDE.md here.

synced       writes a tracked database (see fence.synced_dbs): refused without the wheel.
waits        writes only lists, trips or tasks: without the wheel it saves into the live copy and is
             sent to the holder later (wheel/offline.py, spec docs/specs/2026-12-16-mac-offline-saves-design.md
             point 4). Routes under a waits prefix that need the internet or another service are named
             below as synced endpoints, so they stay refused.
per_machine  writes only this machine's own state (an untracked db, a local file): always allowed.
outside      writes only to Google, another service or the session cookie: always allowed.

A key starting with "/" is a rule prefix; any other key is an exact endpoint name. The longest
matching prefix wins, an endpoint name beats any prefix, and there is no default: test_wheel.py
fails when a non-GET route in app.url_map has no class. An unclassed route is refused at run time
(fail closed) until it is added here.
"""
SYNCED, PER_MACHINE, OUTSIDE, WAITS = "synced", "per_machine", "outside", "waits"

CLASSES = {
    # per machine
    "/wheel/": PER_MACHINE,
    "/notify/": PER_MACHINE,
    "/conductor/": PER_MACHINE,
    "/mail/": PER_MACHINE,                    # mail.db is untracked
    "/viewer/": PER_MACHINE,                  # data/viewer is gitignored
    "/console/": PER_MACHINE,                 # this machine's Claude tabs and in-memory permission requests
    "/inventory/": PER_MACHINE,               # data/inventory/<this machine>/
    "/automations/api/act": PER_MACHINE,      # automations.db and Gmail
    "/automations/api/note/": PER_MACHINE,    # automations.db
    "/forge/api/draft/": PER_MACHINE,         # live draft state of the game on this machine
    # outside data
    "/login": OUTSIDE,
    "/logout": OUTSIDE,
    "/apply": OUTSIDE,                        # legacy redirect, writes nothing
    "/api/calendar/": OUTSIDE,                # Google Calendar
    "/calendar/": OUTSIDE,                    # Google Calendar (calendar_view); a series split also appends log/calendar-view-snapshots.jsonl
    # waits: lists, trips and tasks save offline on the machine without the wheel
    "/api/tasks/": WAITS,
    "/checklists/": WAITS,
    "/trips/api/trips": WAITS,
    "/trips/api/crew-packing/": WAITS,
    "/trips/api/reader-ticks/": WAITS,
    "trips.api_search_fares": SYNCED,         # fare search needs the internet
    "trips.api_geocode_trip": SYNCED,         # geocoder
    "trips.api_submit_intake": SYNCED,        # writes intakes, outside the offline tables
    "trips.api_analyze_interest": SYNCED,     # model call
    # synced
    "/api/pins": SYNCED,                      # tracked data/hub-pins.json
    "/api/briefing/snapshot": SYNCED,         # tasks.db
    "/automations/api/rules/": SYNCED,        # a finance-lane rule re-sorts book.db
    "/automations/api/finance/": SYNCED,      # book.db
    "/automations/api/decisions/": SYNCED,    # book.db
    "/barback/": SYNCED,
    "/batch/": SYNCED,
    "/clash/": SYNCED,
    "/finances/": SYNCED,
    "/forge/": SYNCED,                        # tracked data/forge-*.json; fail closed
    "/idleslayer/": SYNCED,
    "/jobs/": SYNCED,
    "/marks/": SYNCED,
    "/merges/": SYNCED,                       # merges run only on the holder (spec Stepping down); data/merges itself is per machine
    "/news/": SYNCED,
    "/purchases/": SYNCED,
    "/recipes/": SYNCED,
    "/trips/": SYNCED,
    "/vault-map/": SYNCED,
    "/workbench/": SYNCED,
}


def class_of(rule: str, endpoint: str | None = None) -> str | None:
    if endpoint in CLASSES:
        return CLASSES[endpoint]
    hits = [k for k in CLASSES if k.startswith("/") and rule.startswith(k)]
    return CLASSES[max(hits, key=len)] if hits else None
