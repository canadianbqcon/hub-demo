"""API keys: the process environment, else dashboard/.env."""

import pathlib
import sys

_DASHBOARD = str(pathlib.Path(__file__).resolve().parents[2])
if _DASHBOARD not in sys.path:
    sys.path.append(_DASHBOARD)  # append: hub-local names must keep winning


def key(name: str) -> str | None:
    import services

    return services.env(name) or None
