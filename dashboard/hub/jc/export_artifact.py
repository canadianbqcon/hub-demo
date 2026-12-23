"""Export /jc/ as the standalone "Juniper & Co Bar Back" artifact: Hub bar, modules launcher and
theme machinery out, the artifact's own header back in, map and shifts embedded as snapshots.
The page body is React (map.jsx, board.jsx): the export inlines the vendored React and the Hub's
transpiled JSX, and sets window.JC_MAP_READONLY so the map is a read-only snapshot.
Every cut asserts it matched and the leftover scan fails the run; the output is written to a temp
file and renamed only after every check passes, so a half-built file never lands.
Needs the Hub running on :5002. Usage: python3 export_artifact.py <out.html>, then publish that
file to https://claude.ai/artifact/5AnPuUnsJuryqS91PoCft9."""
import base64
import json
import os
import re
import sys
import tempfile
import urllib.request
from pathlib import Path

HUB = Path("/app/dashboard/hub/jc/frontend")
OUT = Path(sys.argv[1])
src = urllib.request.urlopen("http://127.0.0.1:5002/jc/", timeout=10).read().decode()  # recipes live from work.db
VENDOR = HUB.parent.parent / "static/vendor"
react = (VENDOR / "react.production.min.js").read_text() + "\n" + (VENDOR / "react-dom.production.min.js").read_text()
sorrel = base64.b64encode((HUB / "static/sorrel.png").read_bytes()).decode()

def get(u):
    return json.load(urllib.request.urlopen("http://127.0.0.1:5002" + u, timeout=10))

def text(u):
    return urllib.request.urlopen("http://127.0.0.1:5002" + u, timeout=30).read().decode()

def blob(v):  # same escaping as api.py embed_live, so no "</" closes the script early
    return json.dumps(v, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

INLINED = []  # inlined vendor and page code: its own API paths are dead in the artifact, so the leftover scan skips it

def inline_js(js):
    tag = "<script>\n" + js.replace("</script", "<\\/script") + "\n</script>"
    INLINED.append(tag)
    return tag
tree = get("/batch/api/batch/storage/tree")["data"]
tree = tree.get("tree", tree)
shifts = get("/jc/api/shifts?from=2026-01-01&to=2027-12-31")

def cut(s, old, new="", count=1):
    assert old in s, old[:80]
    return s.replace(old, new, count)

def rsub(pat, new, s, flags=0):
    out, n = re.subn(pat, new, s, count=1, flags=flags)
    assert n == 1, "no match: " + pat[:80]
    return out

# 1. head: drop everything from the Hub bootstrap comment up to the page's own base <style>
head_end = src.index("<style>:root{color-scheme:light}")
s = '<!doctype html><html lang="en"><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1">\n<meta name="theme-color" content="#114038">\n' + src[head_end:]

# 2. map.css and jc.css inline; React and the page's two JSX files inline (map read-only off an embedded snapshot)
s = re.sub(r"(/jc/static/(?:map|jc)\.css)\?v=\w+", r"\1", s)  # the Hub restamps ?v= with the file's mtime
for name in ("map", "jc"):
    s = cut(s, f'<link rel="stylesheet" href="/jc/static/{name}.css">', "<style>\n" + (HUB / f"static/{name}.css").read_text() + "\n</style>")
jsx = re.findall(r'<script defer src="(/jsx/jc/frontend/static/(map|board)\.jsx)(?:\?v=\w+)?"></script>', s)
assert [n for _, n in jsx] == ["map", "board"], "map.jsx then board.jsx tags not found: %r" % jsx
s = rsub(r'<script defer src="/jsx/jc/frontend/static/map\.jsx(?:\?v=\w+)?"></script>',
         lambda _m: "<script>window.JC_MAP=" + blob(tree) + ";window.JC_MAP_READONLY=true;</script>\n"
         + inline_js(react) + "\n" + inline_js(text(jsx[0][0])), s)
s = rsub(r'<script defer src="/jsx/jc/frontend/static/board\.jsx(?:\?v=\w+)?"></script>',
         lambda _m: inline_js(text(jsx[1][0])), s)

# 3. Hub type tiers the page borrows from base.css
s = cut(s, "<style>:root{color-scheme:light}",
        "<style>:root{--fs-caption:11px;--fs-footnote:13px;--fs-subhead:15px;--fs-body:17px;--fs-title:22px;--fs-large-title:34px;color-scheme:light}")

# 4. Hub token block, topbar/launcher rules, phone dock rules
s = rsub(r"/\* Hub top bar, J&Co colours\..*?align-self:center\}\n", "", s, flags=re.S)
s = rsub(r"/\* Phones: the Hub bar parks.*?\n\}\n", "", s, flags=re.S)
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
s = rsub(r'<header class="topbar">.*?</header>',
           '<div class="top"><div class="wrap">\n  <img class="mark" alt="" src="data:image/png;base64,' + sorrel + '">\n'
           '  <div class="brand">Bar Back<small>Juniper &amp; Co</small></div>\n'
           '  <span id="syncDot" class="sync local">this device</span>\n</div></div>', s, flags=re.S)

# 6. shifts from the embedded snapshot, not the Hub endpoint
s = cut(s, "<script>window.JC=", "<script>window.JC_SHIFTS=" + blob(shifts) + ";</script>\n<script>window.JC=")

s = cut(s, "body{margin:0;background:transparent;", "body{margin:0;background:var(--bg);")  # Hub showed its wallpaper through

# 7. the --bar-b measurer only served the Hub bar
s = rsub(r"<script>\n/\* Phone tab row parks under the Liquid bar.*?</script>\n", "", s, flags=re.S)

# 8. scripts the Hub injects into every page it serves (mark mode, pull to refresh)
s = rsub(r'<script defer src="/static/js/marks\.js.*?(?=</body>)', "", s, flags=re.S)

page = s
for tag in INLINED:
    assert tag in page, "inlined script changed after inlining"
    page = page.replace(tag, "")
for bad in ["/static/", "/jc/", "/batch/", "hub-modules", "topbar", "launcher", "theme-switch", "/jsx/"]:
    hits = [m.start() for m in re.finditer(re.escape(bad), page)]
    hits = [h for h in hits if "fonts.googleapis" not in page[max(0, h - 60):h]]
    if hits:
        print("LEFTOVER", bad, len(hits), repr(page[hits[0]-80:hits[0]+60]))
        bad_left = True
if "bad_left" in globals():
    sys.exit("export refused: Hub leftovers above; nothing written")
fd, tmp = tempfile.mkstemp(dir=OUT.parent, prefix=OUT.name + ".", suffix=".tmp")
with os.fdopen(fd, "w") as f:
    f.write(s)
os.replace(tmp, OUT)
print("wrote", OUT, len(s), "bytes; map areas", len(tree["areas"]), "shifts", len(shifts))
