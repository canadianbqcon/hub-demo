"""Check an exported J&Co artifact in headless Chrome before it is published.

Usage: python3 jc/check_export.py <exported.html> [shots_dir]

Opens the file at 1280 and 390 wide with a stand-in for the artifact's db
capability, clicks every tab in #tabs and fails (exit 1) on a page error, an
empty tab, a map Edit button, or any request other than Google Fonts.
Screenshots of each tab land in shots_dir (default: next to the file).
"""
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

TABS = 6
ALLOWED = ("file:", "https://fonts.googleapis.com/", "https://fonts.gstatic.com/")

# Firestore-shaped stub of window.claude.use("db"): every read is empty, every write resolves.
DB_STUB = """(() => {
  const doc = () => ({update: () => Promise.resolve(), set: () => Promise.resolve(),
    get: () => Promise.resolve({exists: false, data: () => null}),
    onSnapshot: (cb) => { setTimeout(() => cb({exists: false, data: () => null}), 0); return () => {}; }});
  const col = () => { const c = {doc, add: () => Promise.resolve({id: "x"}),
    orderBy: () => c, limit: () => c, where: () => c,
    get: () => Promise.resolve({docs: [], forEach() {}}),
    onSnapshot: (cb) => { setTimeout(() => cb({docs: [], forEach() {}}), 0); return () => {}; }}; return c; };
  window.claude = {use: () => Promise.resolve({collection: col, doc})};
})();"""


def check(html, shots):
    problems = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        for w, h in ((1280, 900), (390, 844)):
            ctx = browser.new_context(viewport={"width": w, "height": h})
            outside = []

            def route(r):
                if r.request.url.startswith(ALLOWED):
                    return r.continue_()
                outside.append(r.request.url)  # noqa: B023  # called within the same iteration
                r.abort()

            ctx.route("**/*", route)
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))  # noqa: B023  # called within the same iteration
            page.add_init_script(DB_STUB)
            page.goto(html.as_uri())
            page.wait_for_timeout(1500)
            tabs = page.locator("#tabs button, #tabs a")
            n = tabs.count()
            if n != TABS:
                problems.append(f"{w}px: {n} tabs, expected {TABS}")
            for i in range(n):
                name = tabs.nth(i).inner_text().strip()
                tabs.nth(i).click()
                page.wait_for_timeout(900)
                slug = re.sub(r"\W+", "-", name.lower()).strip("-")
                page.screenshot(path=str(shots / f"{w}-{slug}.png"))
                if len(page.inner_text("#panel").strip()) < 200:
                    problems.append(f"{w}px {name}: tab is empty")
                if slug == "map" and page.locator(".jm-edit-toggle").count():
                    problems.append(f"{w}px map: Edit button present (map must be read-only)")
            problems += [f"{w}px page error: {e}" for e in errors]
            problems += [f"{w}px outside request: {u}" for u in sorted(set(outside))]
            ctx.close()
        browser.close()
    return problems


if __name__ == "__main__":
    html = Path(sys.argv[1]).resolve()
    shots = Path(sys.argv[2]) if len(sys.argv) > 2 else html.parent / (html.stem + "-shots")
    shots.mkdir(parents=True, exist_ok=True)
    # takes turns with other tabs' tests while the PC is full
    sys.path.append(str(Path(__file__).resolve().parents[2]))
    import workload  # pyright: ignore[reportMissingImports]
    workload.wait_turn("Juniper & Co export check")
    problems = check(html, shots)
    for line in problems:
        print("FAIL", line)
    print("OK" if not problems else f"{len(problems)} problem(s)", "- screenshots in", shots)
    sys.exit(1 if problems else 0)
