"""Export /jc/ as the standalone "Juniper & Co Bar Back" artifact: Hub bar, modules launcher and
theme machinery out, the artifact's own header back in, map and shifts embedded as snapshots.
Needs the Hub running on :5002. Usage: python3 export_artifact.py <out.html>, then publish that
file to https://claude.ai/artifact/5AnPuUnsJuryqS91PoCft9."""
import base64, json, re, sys, urllib.request
from pathlib import Path

HUB = Path("/app/dashboard/hub/jc/frontend")
OUT = Path(sys.argv[1])
src = (HUB / "barback.html").read_text()
mapcss = (HUB / "static/map.css").read_text()
mapjs = (HUB / "static/map.js").read_text()
sorrel = base64.b64encode((HUB / "static/sorrel.png").read_bytes()).decode()

def get(u):
    return json.load(urllib.request.urlopen("http://127.0.0.1:5002" + u, timeout=10))
tree = get("/batch/api/batch/storage/tree")["data"]
tree = tree.get("tree", tree)
shifts = get("/jc/api/shifts?from=2026-01-01&to=2027-12-31")

def cut(s, old, new="", count=1):
    assert old in s, old[:80]
    return s.replace(old, new, count)

# 1. head: drop everything from the Hub bootstrap comment up to the page's own base <style>
head_end = src.index("<style>:root{color-scheme:light}")
s = '<!doctype html><html lang="en"><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1">\n<meta name="theme-color" content="#114038">\n' + src[head_end:]

# 2. map.css / map.js inline (map read-only off an embedded snapshot)
s = cut(s, '<link rel="stylesheet" href="/jc/static/map.css?v=1">', "<style>\n" + mapcss + "\n</style>")
mapjs = cut(mapjs, "  async function call(method, path, body) {",
            "  // ponytail: artifact copy has no Hub API; the map is a snapshot and never writes\n"
            "  async function call(method) { if (method === \"GET\") S.tree = window.JC_MAP; paint(); }\n"
            "  async function _unusedHubCall(method, path, body) {")
mapjs = cut(mapjs, ', el("button", { class: "jm-edit-toggle"', ', null && el("button", { class: "jm-edit-toggle"')
mapjs = cut(mapjs, "Drag a chip to move it; Edit to rename, add or delete in place.", "A snapshot of the Hub map; edit it on the Hub.")
mapjs = cut(mapjs, '  document.addEventListener("pointerdown", (e) => {\n',
            '  document.addEventListener("pointerdown", (e) => {\n    return; // read-only snapshot: no drag\n')
s = cut(s, '<script src="/jc/static/map.js?v=2"></script>',
        "<script>window.JC_MAP=" + json.dumps(tree, separators=(",", ":")) + ";</script>\n<script>\n" + mapjs + "\n</script>")

# 3. Hub type tiers the page borrows from base.css
s = cut(s, "<style>:root{color-scheme:light}",
        "<style>:root{--fs-caption:11px;--fs-footnote:13px;--fs-subhead:15px;--fs-body:17px;--fs-title:22px;--fs-large-title:34px;color-scheme:light}")

# 4. Hub token block, topbar/launcher rules, phone dock rules
s = re.sub(r"/\* Hub top bar, J&Co colours\..*?align-self:center\}\n", "", s, flags=re.S)
s = re.sub(r"/\* Phones: the Hub bar parks.*?\n\}\n", "", s, flags=re.S)
assert "data-theme" not in s.split("<script>window.JC=")[0], "hub token block left"

# 5. the artifact's own header back in place of the Hub bar
TOP_CSS = """
.top{position:sticky;top:0;z-index:20;background:linear-gradient(var(--bg) 85%,rgba(17,64,56,0));backdrop-filter:blur(6px)}
.top .wrap{display:flex;align-items:center;gap:12px;height:56px}
.mark{width:30px;height:30px;flex:none}
.brand{font-family:var(--display);text-transform:uppercase;letter-spacing:-.01em;font-size:var(--fs-title);line-height:1;white-space:nowrap}
.brand small{display:block;font:500 var(--fs-caption)/1 var(--body);letter-spacing:.14em;color:var(--ink-dim);margin-top:5px;text-transform:uppercase}
"""
s = cut(s, "/* top bar */\n", "/* top bar */" + TOP_CSS)
s = re.sub(r'<header class="topbar">.*?</header>',
           '<div class="top"><div class="wrap">\n  <img class="mark" alt="" src="data:image/png;base64,' + sorrel + '">\n'
           '  <div class="brand">Bar Back<small>Juniper &amp; Co</small></div>\n'
           '  <span id="syncDot" class="sync local">this device</span>\n</div></div>', s, count=1, flags=re.S)

# 6. shifts from the embedded snapshot, not the Hub endpoint
s = cut(s, 'fetch("/jc/api/shifts?from=" + from + "&to=" + to).then((r) => (r.ok ? r.json() : {}))',
        'Promise.resolve(window.JC_SHIFTS)')
s = cut(s, "<script>window.JC=", "<script>window.JC_SHIFTS=" + json.dumps(shifts) + ";</script>\n<script>window.JC=")

s = cut(s, "body{margin:0;background:transparent;", "body{margin:0;background:var(--bg);")  # Hub showed its wallpaper through

# 7. the --bar-b measurer only served the Hub bar
s = re.sub(r"<script>\n/\* Phone tab row parks under the Liquid bar.*?</script>\n", "", s, flags=re.S)

for bad in ["/static/", "/jc/", "/batch/", "hub-modules", "topbar", "launcher", "theme-switch", "/jsx/"]:
    hits = [m.start() for m in re.finditer(re.escape(bad), s)]
    hits = [h for h in hits if "fonts.googleapis" not in s[max(0, h - 60):h]]
    if hits: print("LEFTOVER", bad, len(hits), repr(s[hits[0]-80:hits[0]+60]))
OUT.write_text(s)
print("wrote", OUT, len(s), "bytes; map areas", len(tree["areas"]), "shifts", len(shifts))
