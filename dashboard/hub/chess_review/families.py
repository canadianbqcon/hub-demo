"""Opening family from a chess.com opening name, by the prefix map in families.json."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def _rules() -> list[tuple[re.Pattern, str]]:
    data = json.loads((Path(__file__).with_name("families.json")).read_text())
    return [(re.compile(rx), fam) for rx, fam in data["rules"]]


def normalise(name: str) -> str:
    s = name.lower().replace("'", "").replace(":", " ").replace("-", " ")
    return " ".join(s.split())


def family(opening_name: str) -> str:
    n = normalise(opening_name or "")
    for rx, fam in _rules():
        if rx.search(n):
            return fam
    return "other"
