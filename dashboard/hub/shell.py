"""The Hub's outer page: which pages open inside it, and who is given it.

A visit to a listed page gets templates/shell.html, which never reloads and keeps each page alive in its
own frame (static/js/hub-shell.js). Every other page, and every other kind of request, is served as before.
Taking a page out of the shell is deleting its line here."""

from __future__ import annotations

import os
import re

from flask import make_response, render_template, request

# Route rules of pages proven in the shell. "<x>" stands for one part of the address: "/trips/<id>".
# A page joins once tests/page_smooth_check.py passes on it. The variable replaces the list, for the checks:
# they run a sandbox Hub before a page is listed.
SHELL_PAGES: list[str] = ["/", "/checklists/", "/workbench/", "/calendar/", "/news/", "/machines/", "/automations/", "/inventory/", "/mail/",
                          "/work/", "/jc/", "/purchases/", "/jobs/",
                          "/finances/", "/gaming/", "/idleslayer/", "/tft/", "/chess/", "/armory/", "/clash/", "/clash/profile",
                          "/clash/war", "/clash/ores", "/clash/zapquake", "/clash/compare", "/clash/guide", "/clash/meta",
                          "/clash/layouts", "/clash/patch", "/forge/", "/forge/patch", "/forge/stats", "/forge/draft", "/forge/c/<champ>",
                          "/forge/c/<champ>/<role>", "/forge/c/<champ>/<role>/build", "/forge/edit", "/armory/i/<name>", "/trips/",
                          "/trips/<id>", "/trips/crew", "/trips/preferences", "/trips/research", "/food/", "/food/<area>", "/recipes/", "/viewer/",
                          "/vault-map/", "/artifacts/", "/blueprints/", "/capabilities/"]
if "HUB_SHELL_PAGES" in os.environ:
    SHELL_PAGES = [p for p in os.environ["HUB_SHELL_PAGES"].split(",") if p]


def rule_pattern(rule: str) -> str:
    """A route rule as a pattern both Python and the browser can match."""
    return "^" + "/".join("[^/]+" if p.startswith("<") else re.escape(p) for p in rule.split("/")) + "$"


def listed(path: str) -> bool:
    return any(re.match(rule_pattern(p), path) for p in SHELL_PAGES)


def wanted() -> bool:
    """A browser opening this address in a tab. Anything the Hub cannot tell apart gets the plain page."""
    dest = request.headers.get("Sec-Fetch-Dest", "")
    if request.method != "GET" or request.args.get("bare") == "1" or dest in ("iframe", "frame", "object", "embed"):
        return False
    if request.args.get("shell") == "1":   # the checks: headless Chrome gets plain pages otherwise
        return True
    return dest == "document" and "HeadlessChrome" not in request.headers.get("User-Agent", "") and listed(request.path)


def patterns() -> list[str]:
    return [rule_pattern(p) for p in SHELL_PAGES]


def render(warm: str = ""):
    resp = make_response(render_template("shell.html", pages=patterns(), warm=warm))
    resp.headers["X-Hub-Shell"] = "1"   # sw.js: never keep this as the page whose address it answered
    # It answers under a page's own address, where a stored copy would be handed to the frame as the page.
    resp.headers["Cache-Control"] = "no-store"
    return resp


def register(app, warm: str = "") -> None:
    """After the password check, so a signed-out visit goes to the sign-in page first.
    warm: the script that saves the trip pages for the phone, which runs in the top window only."""
    app.add_url_rule("/shell", "hub_shell", lambda: render(warm))
    app.before_request(lambda: render(warm) if wanted() and request.path != "/shell" else None)
