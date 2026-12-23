"""dashboard/.env into the environment, for the Hub and the Console program.

Not in config.py on purpose: the public trips site and the mail and calendar scripts import that
too, and would receive every key in the file.
"""
import os
from pathlib import Path

PATH = Path(__file__).parent / ".env"


def read(path: Path | None = None) -> dict[str, str]:
    path, out = path or PATH, {}
    if not path.exists():
        return out
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.partition("=")
            v = v.strip()
            out.setdefault(k.strip(), v[1:-1] if len(v) > 1 and v[0] == v[-1] and v[0] in "\"'" else v)
    return out


def load(path: Path | None = None) -> None:
    """Call before importing config. A value the environment already has wins."""
    for k, v in read(path).items():
        os.environ.setdefault(k, v)
    said = os.environ.get("DASHBOARD_EXPOSED", "")
    if said not in ("", "0", "1"):  # read as off, it would leave the Hub open without a word
        raise SystemExit(f"Refusing to start: DASHBOARD_EXPOSED is {said!r} in dashboard/.env or the environment. It takes 1 (ask for the password) or 0.")


def sign_in_elsewhere() -> bool:
    """The sign-in switch says something else in the environment than in the file, which is all the Console program reads."""
    return (os.environ.get("DASHBOARD_EXPOSED", "0") == "1") != (read().get("DASHBOARD_EXPOSED", "0") == "1")
