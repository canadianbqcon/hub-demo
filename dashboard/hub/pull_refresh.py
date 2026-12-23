"""Pull down at the top of any Hub page on a phone to reload it (Sam's pick, 2026-10-08).

The Hub runs as a home-screen app, where iOS gives no pull-to-reload of its own.
The look is Workbench pick F "The page sinks behind frosted glass" (2026-11-11,
data/workbench/options/hub-pull-to-refresh-liquid, replacing the 2026-10-08 line-and-halves
pick): the page under the top bar blurs, dims and sinks as you pull, the Hub mark sits bare
in the gap and lights at the trigger point, then turns half-turns while the page reloads.
The top bar stays put; the dock and wallpaper no longer ride along.

Smoothness rebuild 2026-12-09 ("much much much smoother and less laggy"): the old drag wrote
three inherited custom properties on <html> every touchmove, so every element on the page
restyled per frame (115-280 ms of style work per move at phone CPU), and it animated a CSS
blur on the whole page, which re-rasters it every frame. Now each frame touches only the
moved page block (translate, scale), one glass layer's backdrop blur and the mark, written once
per animation frame. The frost is that glass layer's backdrop-filter, ramping with the pull,
instead of a filter on the page. The old 22% dim is dropped: on a backdrop it greys the wallpaper.

Injected into every HTML response like zoom_lock, so a new template cannot miss it.
Touch screens only. A pull starts only when nothing under the finger is scrolled
down and the finger is not on a map, so it never steals an inner list's scroll or
a map pan. Opt a region out with data-no-ptr.
"""

_TAG = b"""<script data-hub-ptr>(function(){
if(!matchMedia("(pointer:coarse)").matches)return;
var TRIG=141,REST=73,MAX=200,SPRING="cubic-bezier(.34,1.56,.64,1)",d=document,html=d.documentElement;
var ind,at,mk,glass,mv=[],tick,hit=false,y0=null,pull=0,live=false,busy=false,raf=0,want=null,shown="",rest=0;
var still=matchMedia("(prefers-reduced-motion:reduce)");
// The glass sits at z-index 1 in the root: above the moved page block (its translate makes it a
// stacking context at z 0), under the sticky top bar (80), the scroll island (60) and the dock (1040),
// so the same things stay sharp as under the old whole-page filter.
function build(){
 var st=d.createElement("style");
 st.textContent=".hub-ptr{position:fixed;left:0;right:0;top:var(--ptr-top,0px);height:0;pointer-events:none;z-index:2147483000}"+
  ".hub-ptr-at{position:absolute;left:50%;top:0;width:34px;height:34px;margin-left:-17px}"+
  ".hub-ptr-mk{display:block;width:34px;height:34px;overflow:visible;fill:currentColor;color:var(--fg,#fff);opacity:0;filter:drop-shadow(0 2px 6px rgba(0,0,0,.45))}"+
  ".hub-ptr[data-s=armed] .hub-ptr-mk{color:var(--accent,#1d4ed8);filter:drop-shadow(0 0 10px color-mix(in srgb,var(--accent,#1d4ed8) 80%,transparent))}"+
  ".hub-ptr[data-s=go] .hub-ptr-mk{color:var(--accent,#1d4ed8);animation:hub-ptr-spin 1.2s cubic-bezier(.6,0,.2,1) infinite}"+
  ".hub-ptr[data-s=ok]{--pc:var(--good,#1d7a3f)}.hub-ptr[data-s=bad]{--pc:var(--alert,#c0291f)}"+
  ".hub-ptr:is([data-s=ok],[data-s=bad]) .hub-ptr-mk{color:var(--pc);filter:drop-shadow(0 0 10px var(--pc))}"+
  ".hub-ptr[data-s=bad] .hub-ptr-mk{animation:hub-ptr-no .4s}@keyframes hub-ptr-no{25%{translate:-4px 0}75%{translate:4px 0}}"+
  "@keyframes hub-ptr-spin{0%{rotate:0deg}50%{rotate:180deg}100%{rotate:360deg}}"+
  ".hub-ptr-glass{position:fixed;left:0;right:0;top:var(--ptr-top,0px);height:100vh;pointer-events:none;z-index:1;will-change:translate,backdrop-filter}"+
  "@media (prefers-reduced-motion:reduce){.hub-ptr *{animation:none!important}}";
 d.head.appendChild(st);
 ind=d.createElement("div");ind.className="hub-ptr";ind.setAttribute("aria-hidden","true");
 ind.innerHTML='<div class="hub-ptr-at"><svg class="hub-ptr-mk" viewBox="0 0 64 64"><path d="M8 8 H40 V20 H20 V40 H8 Z"/><path d="M56 56 H24 V44 H44 V24 H56 Z"/></svg></div>';
 at=ind.firstChild;mk=at.firstChild;
 glass=d.createElement("div");glass.className="hub-ptr-glass";glass.setAttribute("aria-hidden","true");
 html.appendChild(glass);html.appendChild(ind);
}
// the phone island floats in a clear bar, so the gap opens under the island, not under the bar box
function anchorTop(){
 var bar=d.querySelector(".topbar"),a=bar&&innerWidth<=640?d.querySelector(".topbar-l")||bar:bar;
 html.style.setProperty("--ptr-top",(a?Math.round(a.getBoundingClientRect().bottom):0)+"px");
}
// once per pull: the page block under the top bar (body children on pages without .hub-shell)
function begin(){
 if(!ind)build();clearTimeout(rest);
 mv=[].slice.call(d.querySelectorAll(d.querySelector(".hub-shell")?".hub-shell>:not(.topbar)":"body>:not(script,style,.topbar)"));
 mv.forEach(function(e){e.style.transformOrigin="50% 0";e.style.willChange="translate,scale"});
 anchorTop();
}
function blocked(t){
 for(var e=t;e&&e!==html;e=e.parentElement){
  if(e.nodeType!==1)continue;
  if(e.hasAttribute("data-no-ptr")||/\\b(leaflet-container|maplibregl-map)\\b/.test(e.getAttribute("class")||""))return true;
  if(e.scrollTop>0)return true;
 }
 return (d.scrollingElement||html).scrollTop>0;
}
// px: page travel, p: progress to the trigger (0-1), t: tension past it (0-1)
function set(px,p,t,state,ease){
 if(!ind)build();
 var tr=ease&&!still.matches?"translate .45s "+SPRING+",scale .45s "+SPRING+",opacity .3s ease":"",y="0 "+px.toFixed(1)+"px";
 for(var i=0;i<mv.length;i++){var s=mv[i].style;s.transition=tr;s.translate=y;s.scale=(1-p*.035).toFixed(4)}
 // the old page filter's blur ramp (p*3 + t*3 px) on the glass's backdrop: no page repaint, and no
 // brightness, which on a backdrop greys the wallpaper too and draws a hard edge at the glass top
 var bf="blur("+(p*3+t*3).toFixed(2)+"px)",g=glass.style;
 g.transition=tr?"translate .45s "+SPRING+",backdrop-filter .3s ease,-webkit-backdrop-filter .3s ease":"";g.translate=y;g.webkitBackdropFilter=g.backdropFilter=bf;
 at.style.transition=tr;at.style.translate="0 "+(px/2-17).toFixed(1)+"px";
 mk.style.transition=(tr?tr+",":"")+"color .2s,filter .2s";
 mk.style.scale=(.6+p*.4+t*.12).toFixed(3);mk.style.opacity=state==="pull"&&p<1?(p*.9).toFixed(3):"1";
 var s2=state==="pull"&&p>=1?"armed":state;
 if(s2!==shown){ind.setAttribute("data-s",s2);shown=s2}
}
// back to rest: inline styles off the page block so nothing is left composited
function clear(){
 mv.forEach(function(e){var s=e.style;s.transition=s.translate=s.scale=s.transformOrigin=s.willChange=""});mv=[];
 if(ind){glass.style.webkitBackdropFilter=glass.style.backdropFilter="";mk.style.opacity="0";ind.removeAttribute("data-s");shown=""}
}
function frame(){raf=0;if(want){set.apply(null,want);want=null}}
d.addEventListener("touchstart",function(e){
 if(busy||e.touches.length!==1||blocked(e.target)){y0=null;return}
 y0=e.touches[0].clientY;pull=0;live=false;hit=false;
},{passive:true});
d.addEventListener("touchmove",function(e){
 if(y0===null||busy)return;
 var dy=e.touches[0].clientY-y0;
 if(!live){if(dy<=0){y0=null;return}live=true;begin()}
 e.preventDefault();
 // Trigger and travel are separate: the reload fires at TRIG px of thumb (2026-10-08: 336 -30%, then -40%),
 // while the page moves on a rubber band: easy at first, stiffer the further you go, never past MAX.
 // Elasticity halved 2026-10-08: the page closes half the gap between the band and the thumb.
 // ponytail: tune .5 for how much the band holds back, .571 for its curve, TRIG for when it fires
 pull=Math.max(dy,0);var band=MAX*(1-1/(pull*.571/MAX+1));
 // tension: past the trigger only, the mark swells a little, flattening toward a cap
 want=[pull-(pull-band)*.5,Math.min(pull/TRIG,1),pull>TRIG?1-1/((pull-TRIG)/150+1):0,"pull",false];
 if(!raf)raf=requestAnimationFrame(frame);
 if(pull>=TRIG&&!hit){hit=true;buzz()}else if(pull<TRIG)hit=false;
},{passive:false});
function end(){
 if(!live){y0=null;return}
 live=false;y0=null;want=null;if(raf){cancelAnimationFrame(raf);raf=0}
 if(pull>=TRIG){busy=true;set(REST,1,0,"go",true);check()}
 else{set(0,0,0,"pull",true);rest=setTimeout(clear,520)}
}
// One tick when the pull crosses the trigger. Android: vibrate. iOS Safari has no vibrate,
// but since iOS 18 toggling a switch-style checkbox gives the system tick, so click a hidden one.
// ponytail: the iOS path is an undocumented side effect; if a release drops it, it just goes silent.
function buzz(){
 if(navigator.vibrate){navigator.vibrate(10);return}
 if(!tick){tick=d.createElement("label");tick.style.cssText="position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  tick.innerHTML='<input type="checkbox" switch tabindex="-1" aria-hidden="true">';ind.appendChild(tick)}
 tick.click();
}
// A reload can't report back once the page is gone, so ask the server first:
// green then reload if it answers, red then spring back (keeping this page) if not.
function check(){
 var ac=window.AbortController?new AbortController():null,t=setTimeout(function(){ac&&ac.abort()},8000);
 fetch(location.href,{method:"HEAD",cache:"no-store",signal:ac&&ac.signal}).then(function(r){
  clearTimeout(t);flash(r.ok);
 },function(){clearTimeout(t);flash(false)});
}
// the green holds 250 ms (was 600, cut 2026-12-09 as dead wait before the reload starts)
function flash(ok){
 set(REST,1,0,ok?"ok":"bad",true);
 setTimeout(function(){
  if(ok){location.reload();return}
  set(0,0,0,"bad",true);setTimeout(function(){clear();busy=false},520);
 },ok?250:1100);
}
d.addEventListener("touchend",end);d.addEventListener("touchcancel",function(){pull=0;end()});
// a reload restored from the back/forward cache comes back mid-spin
addEventListener("pageshow",function(e){if(e.persisted&&ind){busy=false;clear()}});
})();</script>"""


def add_pull_refresh(resp):
    ctype = resp.headers.get("Content-Type", "").split(";")[0].strip()
    if ctype != "text/html" or resp.status_code != 200:
        return resp
    resp.direct_passthrough = False   # send_from_directory hands back a file wrapper
    body = resp.get_data()
    if b"data-hub-ptr" in body:
        return resp
    # ponytail: last </body> by rfind, not an HTML parser; a page without one gets it appended
    i = body.lower().rfind(b"</body>")
    resp.set_data(body[:i] + _TAG + body[i:] if i >= 0 else body + _TAG)
    return resp


if __name__ == "__main__":
    from flask import Response
    r = add_pull_refresh(Response(b"<html><body><p>x</p></body></html>", content_type="text/html"))
    out = r.get_data()
    assert out.count(b"data-hub-ptr") == 1 and out.index(b"data-hub-ptr") < out.index(b"</body>")
    assert add_pull_refresh(r).get_data() == out                          # idempotent
    assert b"data-hub-ptr" in add_pull_refresh(Response(b"<p>x</p>", content_type="text/html")).get_data()
    assert add_pull_refresh(Response(b"{}", content_type="application/json")).get_data() == b"{}"
    # the drag path must stay off <html>: no inherited custom property written per frame
    assert b"registerProperty" not in _TAG and b'html.style.setProperty("--ptr-p' not in _TAG
    print("pull_refresh ok")
