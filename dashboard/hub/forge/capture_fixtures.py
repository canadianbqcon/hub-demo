"""One-shot: save the three real client responses the overlay is built against.

Run on Windows during a game:  python.exe forge\\capture_fixtures.py
Writes tests/fixtures/forge-allgamedata.json, forge-perk-pages.json and
forge-gameflow-session.json, each only if it answers, with player identities
redacted.
"""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path

try:
    from forge.lcu_poller import _LCU_TLS, TIMEOUT, Client
except ImportError:   # run as a plain script from the hub folder
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from forge.lcu_poller import _LCU_TLS, TIMEOUT, Client

ALLGAMEDATA = "https://127.0.0.1:2999/liveclientdata/allgamedata"
FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
_IDENTITY_KEYS = ("riotId", "summonerName", "puuid", "riotIdGameName", "riotIdTagLine",
                  "gameName", "tagLine", "summonerInternalName", "summonerId", "accountId",
                  "obfuscatedSummonerId", "obfuscatedPuuid")


def redact(body):
    """Copy of body with every identity value replaced by Player<n>#TAG, the same
    value always getting the same placeholder. Two passes: identity keys name the
    players, then any string equal to one (event KillerName, Assisters, ...) is
    replaced wherever it sits."""
    seen: dict = {}

    def collect(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k in _IDENTITY_KEYS and isinstance(v, (str, int)) and not isinstance(v, bool) and v:
                    seen.setdefault(v, f"Player{len(seen) + 1}#TAG")
                else:
                    collect(v)
        elif isinstance(x, list):
            for i in x:
                collect(i)

    def walk(x):
        if isinstance(x, dict):
            # numeric ids are replaced only under their own key: a bare int is too common to match anywhere
            return {k: (seen.get(v, v) if k in _IDENTITY_KEYS and isinstance(v, int) else walk(v))
                    for k, v in x.items()}
        if isinstance(x, list):
            return [walk(i) for i in x]
        return seen.get(x, x) if isinstance(x, str) else x

    collect(body)
    return walk(body)


def _live_client():
    try:
        with urllib.request.urlopen(ALLGAMEDATA, context=_LCU_TLS, timeout=TIMEOUT) as r:
            return json.loads(r.read() or b"null")
    except (OSError, ValueError):
        return None


def main() -> int:
    lcu = Client()
    sources = [
        ("forge-allgamedata.json", _live_client),
        ("forge-perk-pages.json", lambda: lcu.get("/lol-perks/v1/pages")[1]),
        ("forge-gameflow-session.json", lambda: lcu.get("/lol-gameflow/v1/session")[1]),
    ]
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, fetch in sources:
        body = fetch()
        if body is None:
            print(f"skipped {name} (no answer)")
            continue
        (FIXTURES / name).write_text(json.dumps(redact(body), indent=2), encoding="utf-8")
        print(f"saved {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
