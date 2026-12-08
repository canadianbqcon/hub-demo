"""Pull down at the top of any Hub page on a phone to reload it (Sam's pick, 2026-10-08).

The Hub runs as a home-screen app, where iOS gives no pull-to-reload of its own.
The look is Workbench pick F "The page sinks behind frosted glass" (2026-11-11,
data/workbench/options/hub-pull-to-refresh-liquid, replacing the 2026-10-08 line-and-halves
pick): the page under the top bar blurs, dims and sinks as you pull, the Hub mark sits bare
in the gap and lights at the trigger point, then turns half-turns while the page reloads.
The top bar stays put; the dock and wallpaper no longer ride along.

Injected into every HTML response like zoom_lock, so a new template cannot miss it.
Touch screens only. A pull starts only when nothing under the finger is scrolled
down and the finger is not on a map, so it never steals an inner list's scroll or
a map pan. Opt a region out with data-no-ptr.
"""

_TAG = b"""<script data-hub-ptr>(function(){
if(!matchMedia("(pointer:coarse)").matches)return;
var TRIG=141,REST=73,MAX=200,SPRING="cubic-bezier(.34,1.56,.64,1)",d=document,html=d.documentElement;
var ind,tick,hit=false,y0=null,pull=0,live=false,busy=false;
try{["px","p","t"].forEach(function(k){CSS.registerProperty({name:"--ptr-"+k,syntax:"<number>",inherits:true,initialValue:"0"})})}catch(e){}
// Page under the top bar sinks behind frosted glass; the Hub mark sits bare in the gap (Workbench pick F, 2026-11-11,
// data/workbench/options/hub-pull-to-refresh-liquid). Pages without .hub-shell move their body children instead.
function build(){
 var st=d.createElement("style"),mv=d.querySelector(".hub-shell")?".hub-shell>:not(.topbar)":"body>:not(script,style,.topbar)";
 st.textContent="html.hub-ptr-ease{transition:--ptr-px .45s "+SPRING+",--ptr-p .45s "+SPRING+",--ptr-t .3s ease}"+
  "html[data-ptr] "+mv+"{translate:0 calc(var(--ptr-px)*1px);filter:blur(calc(var(--ptr-p)*3px + var(--ptr-t)*3px)) brightness(calc(1 - var(--ptr-p)*.22));scale:calc(1 - var(--ptr-p)*.035);transform-origin:50% 0}"+
  ".hub-ptr{position:fixed;left:0;right:0;top:var(--ptr-top,0px);height:calc(var(--ptr-px)*1px);pointer-events:none;z-index:2147483000;--cy:calc(min(var(--ptr-px),73)*.5px + max(var(--ptr-px) - 73,0)*.5px)}"+
  ".hub-ptr-mk{position:absolute;left:50%;top:calc(var(--cy) - 17px);width:34px;height:34px;margin-left:-17px;overflow:visible;fill:currentColor;color:var(--fg,#fff);opacity:calc(var(--ptr-p)*.9);scale:calc(.6 + var(--ptr-p)*.4 + var(--ptr-t)*.12);filter:drop-shadow(0 2px 6px rgba(0,0,0,.45));transition:color .2s,filter .2s}"+
  ".hub-ptr-armed .hub-ptr-mk{color:var(--accent,#1d4ed8);opacity:1;filter:drop-shadow(0 0 10px color-mix(in srgb,var(--accent,#1d4ed8) 80%,transparent))}"+
  "html[data-ptr=go] .hub-ptr-mk{color:var(--accent,#1d4ed8);opacity:1;animation:hub-ptr-spin 1.2s cubic-bezier(.6,0,.2,1) infinite}"+
  "html[data-ptr=ok]{--pc:var(--good,#1d7a3f)}html[data-ptr=bad]{--pc:var(--alert,#c0291f)}"+
  "html:is([data-ptr=ok],[data-ptr=bad]) .hub-ptr-mk{color:var(--pc);opacity:1;filter:drop-shadow(0 0 10px var(--pc))}"+
  "html[data-ptr=bad] .hub-ptr-mk{animation:hub-ptr-no .4s}@keyframes hub-ptr-no{25%{translate:-4px 0}75%{translate:4px 0}}"+
  "@keyframes hub-ptr-spin{0%{rotate:0deg}50%{rotate:180deg}100%{rotate:360deg}}"+
  "@media (prefers-reduced-motion:reduce){html.hub-ptr-ease{transition:none}.hub-ptr *{animation:none!important}}";
 d.head.appendChild(st);
 ind=d.createElement("div");ind.className="hub-ptr";ind.setAttribute("aria-hidden","true");
 ind.innerHTML='<svg class="hub-ptr-mk" viewBox="0 0 64 64"><path d="M8 8 H40 V20 H20 V40 H8 Z"/><path d="M56 56 H24 V44 H44 V24 H56 Z"/></svg>';
 html.appendChild(ind);
}
// the phone island floats in a clear bar, so the gap opens under the island, not under the bar box
function anchorTop(){
 var bar=d.querySelector(".topbar"),a=bar&&innerWidth<=640?d.querySelector(".topbar-l")||bar:bar;
 html.style.setProperty("--ptr-top",(a?Math.round(a.getBoundingClientRect().bottom):0)+"px");
}
function blocked(t){
 for(var e=t;e&&e!==html;e=e.parentElement){
  if(e.nodeType!==1)continue;
  if(e.hasAttribute("data-no-ptr")||/\\b(leaflet-container|maplibregl-map)\\b/.test(e.getAttribute("class")||""))return true;
  if(e.scrollTop>0)return true;
 }
 return (d.scrollingElement||html).scrollTop>0;
}
function set(px,p,t,state,ease){
 if(!ind)build();
 html.classList.toggle("hub-ptr-ease",!!ease);
 html.style.setProperty("--ptr-px",px.toFixed(2));html.style.setProperty("--ptr-p",p.toFixed(3));html.style.setProperty("--ptr-t",t.toFixed(3));
 if(state)html.setAttribute("data-ptr",state);
 ind.classList.toggle("hub-ptr-armed",p>=1);
}
function clear(){html.removeAttribute("data-ptr");html.classList.remove("hub-ptr-ease")}
d.addEventListener("touchstart",function(e){
 if(busy||e.touches.length!==1||blocked(e.target)){y0=null;return}
 y0=e.touches[0].clientY;pull=0;live=false;hit=false;
},{passive:true});
d.addEventListener("touchmove",function(e){
 if(y0===null||busy)return;
 var dy=e.touches[0].clientY-y0;
 if(!live){if(dy<=0){y0=null;return}live=true;if(!ind)build();anchorTop()}
 e.preventDefault();
 // Trigger and travel are separate: the reload fires at TRIG px of thumb (2026-10-08: 336 -30%, then -40%),
 // while the page moves on a rubber band: easy at first, stiffer the further you go, never past MAX.
 // Elasticity halved 2026-10-08: the page closes half the gap between the band and the thumb.
 // ponytail: tune .5 for how much the band holds back, .571 for its curve, TRIG for when it fires
 pull=Math.max(dy,0);var band=MAX*(1-1/(pull*.571/MAX+1));
 // tension: past the trigger only, the mark swells a little, flattening toward a cap
 set(pull-(pull-band)*.5,Math.min(pull/TRIG,1),pull>TRIG?1-1/((pull-TRIG)/150+1):0,"pull",false);
 if(pull>=TRIG&&!hit){hit=true;buzz()}else if(pull<TRIG)hit=false;
},{passive:false});
function end(){
 if(!live){y0=null;return}
 live=false;y0=null;
 if(pull>=TRIG){busy=true;set(REST,1,0,"go",true);check()}
 else{set(0,0,0,"pull",true);setTimeout(clear,520)}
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
function flash(ok){
 set(REST,1,0,ok?"ok":"bad",true);
 setTimeout(function(){
  if(ok){location.reload();return}
  set(0,0,0,"bad",true);setTimeout(function(){clear();busy=false},520);
 },ok?600:1100);
}
d.addEventListener("touchend",end);d.addEventListener("touchcancel",function(){pull=0;end()});
// a reload restored from the back/forward cache comes back mid-spin
addEventListener("pageshow",function(e){if(e.persisted&&ind){busy=false;set(0,0,0,null,false);clear()}});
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
    print("pull_refresh ok")
