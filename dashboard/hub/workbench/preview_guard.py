"""Save blocker for Workbench live previews (Sam's ask, 2026-11-16).

A live preview is the real Hub page in an iframe, on his real data. Before this, the only
thing stopping a click in a preview from saving was a per-set script each option set had
to write itself (16 of 55 live sets had one), and it was added after the page loaded.

The Workbench loader adds wb_preview=1 to every live frame's src. This after_request hook
puts a blocker as the first thing in that page's <head>, so it runs before any page code:
every fetch, XHR, sendBeacon and form post that is not GET/HEAD/OPTIONS is answered with a
fake {"ok":true} and never reaches the server. Reads still go through.

A navigation inside the frame stays guarded when its Referer carries wb_preview=1 (one hop).
ponytail: a second in-frame hop loses it; rewrite in-frame links if that ever matters.
Fails open like marks/inject.py: any error returns the page untouched.
"""

import re
from urllib.parse import urlsplit, parse_qs

from flask import request

_TAG = b"""<script data-wb-guard>(function(){
var W=window;if(W.__wbGuard)return;W.__wbGuard={blocked:0};
function wr(m){m=String(m||"GET").toUpperCase();return m!=="GET"&&m!=="HEAD"&&m!=="OPTIONS";}
var t;function note(){W.__wbGuard.blocked++;try{var d=document,el=d.getElementById("wb-guard-note");
if(!el){el=d.createElement("div");el.id="wb-guard-note";el.textContent="Preview: nothing saved";
el.style.cssText="position:fixed;left:50%;bottom:16px;translate:-50% 0;z-index:2147483646;padding:6px 12px;border-radius:999px;background:rgba(0,0,0,.78);color:#fff;font:600 var(--fs-footnote,13px) system-ui,sans-serif;pointer-events:none";
(d.body||d.documentElement).appendChild(el);}el.hidden=false;clearTimeout(t);t=setTimeout(function(){el.hidden=true},1800);}catch(e){}}
function fake(){return new Response('{"ok":true}',{status:200,headers:{"Content-Type":"application/json"}});}
var f=W.fetch;W.fetch=function(u,o){var m=(o&&o.method)||(u&&typeof u==="object"&&u.method);
if(wr(m)){note();return Promise.resolve(fake());}return f.apply(this,arguments);};
var X=XMLHttpRequest.prototype,op=X.open,sd=X.send;
X.open=function(m){this.__wbW=wr(m);return op.apply(this,arguments);};
X.send=function(){if(!this.__wbW)return sd.apply(this,arguments);note();var x=this;
[["readyState",4],["status",200],["statusText","OK"],["responseText",'{"ok":true}'],["response",'{"ok":true}']].forEach(function(p){Object.defineProperty(x,p[0],{value:p[1],configurable:true});});
setTimeout(function(){["readystatechange","load","loadend"].forEach(function(n){var h=x["on"+n];if(typeof h==="function")h.call(x,new Event(n));x.dispatchEvent(new Event(n));});},0);};
if(navigator.sendBeacon)navigator.sendBeacon=function(){note();return true;};
var fs=HTMLFormElement.prototype.submit;HTMLFormElement.prototype.submit=function(){if(wr(this.method)){note();return;}return fs.apply(this,arguments);};
document.addEventListener("submit",function(e){if(wr(e.target&&e.target.method)){e.preventDefault();e.stopImmediatePropagation();note();}},true);
})();</script>"""

_HEAD = re.compile(rb"<head\b[^>]*>", re.I)


def is_preview() -> bool:
    if request.args.get("wb_preview") == "1":
        return True
    ref = request.headers.get("Referer", "")
    return (request.headers.get("Sec-Fetch-Dest") == "iframe"
            and parse_qs(urlsplit(ref).query).get("wb_preview") == ["1"])


def add_guard(resp):
    try:
        ctype = resp.headers.get("Content-Type", "").split(";")[0].strip()
        if ctype != "text/html" or resp.status_code != 200 or not is_preview():
            return resp
        resp.direct_passthrough = False
        body = resp.get_data()
        if b"data-wb-guard" in body:
            return resp
        m = _HEAD.search(body)
        resp.set_data(body[:m.end()] + _TAG + body[m.end():] if m else _TAG + body)
        return resp
    except Exception:
        return resp
