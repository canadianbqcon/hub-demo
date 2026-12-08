"""Machines page shell: Wheel, Claude tabs and Merges tabs on one page.

The Claude tabs pane is the conductor's own page (conductor/frontend), loaded from its
current URLs; machines.js draws the Wheel pane and merges-tab.js the Merges pane.
"""
from __future__ import annotations

from pathlib import Path

from flask import Blueprint, send_from_directory

bp = Blueprint("machines", __name__, url_prefix="/machines", static_folder="frontend/static")

_FRONTEND_DIR = Path(__file__).resolve().parent / "frontend"


@bp.route("/")
def index():
    return send_from_directory(_FRONTEND_DIR, "machines.html")
