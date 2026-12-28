import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const js=readFileSync(new URL('../src/liquid-glass.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../src/liquid-glass.css',import.meta.url),'utf8');
const a=js.indexOf('  const limit ='),b=js.indexOf('  const doc=document',a);
assert.ok(a>=0&&b>a);
const {glassDisplacement,isLightInk}=runInNewContext(js.slice(a,b)+'\n({glassDisplacement,isLightInk})',{});
test('optical bevel is bounded, symmetric and neutral on flat glass',()=>{
  const map=(x,y)=>Array.from(glassDisplacement(x,y,400,80,20,14));
  assert.deepEqual(map(200,40),[128,128]);
  assert.deepEqual(map(0,0),[128,128]);
  const top=map(200,3),bottom=map(200,77);
  assert.equal(top[0],128);assert.equal(bottom[0],128);
  assert.ok(top[1]>128&&bottom[1]<128);
  assert.ok(Math.abs(top[1]+bottom[1]-255)<=2);
  assert.ok(map(3,40)[0]>128&&map(397,40)[0]<128);
  for(let y=0;y<80;y++)for(let x=0;x<400;x++){
    for(const c of map(x+.5,y+.5))assert.ok(Number.isInteger(c)&&c>=0&&c<=255);
  }
});
test('material lighting adapts to both dark and light ink without hardcoded accent colors',()=>{
  assert.equal(isLightInk('15 23 42'),true);
  assert.equal(isLightInk('242 242 242'),false);
  assert.equal(isLightInk('52 36 31'),true);
  assert.equal(isLightInk('invalid'),false);
});
test('real refraction is desktop-only and disabled for low-power, reduced-transparency and hidden states',()=>{
  assert.match(js,/desktop&&typeof CSS/);
  assert.match(js,/!html\.classList\.contains\('render-lite'\)/);
  assert.match(js,/!doc\.hidden&&!reduceTransparency\.matches/);
  assert.match(css,/html\.is-windows:not\(\.render-lite,\.motion-off,\.is-background\)/);
  assert.match(css,/--panel-alpha/);
  assert.match(css,/--panel-blur/);
  assert.doesNotMatch(js,/fetch\(|XMLHttpRequest/);
});

test('both floating surfaces have independent optical maps and the desktop list reserves dock clearance',()=>{
  assert.match(js,/ipx-liquid-nav-refract/);
  assert.match(js,/scale:'32'/);
  assert.match(css,/url\("#ipx-liquid-nav-refract"\)/);
  assert.match(css,/padding-bottom:calc\(var\(--lg-dock-clearance/);
  assert.match(css,/position:absolute;\s*left:calc\(50% - 7px\)/);
});

test('selection lens starts from current position and never intercepts input',()=>{
  assert.match(js,/animation\?lens.getBoundingClientRect\(\):selected/);
  assert.match(js,/observer.observe\(button,\{attributes:true,attributeFilter:\[attribute\]/);
  assert.match(js,/if\(animation===active\)stop\(\)/);
  assert.match(css,/\.lg-moving-lens\s*\{[^}]*pointer-events:none/);
  assert.match(js,/!reduceMotion\.matches\|\|html.classList.contains\('force-app-motion'\)/);
  assert.match(css,/lg-contact-expand/);
});

test('desktop transparency restores the original background and is not exposed on mobile',()=>{
  assert.match(js,/html.classList.contains\('is-windows'\)&&desktopGlass/);
  assert.match(js,/localStorage.setItem\('interplay-desktop-glass'/);
  assert.match(css,/\.desktop-transparent \.app\s*\{[^}]*background:linear-gradient/);
  assert.match(js,/invoke\('set_desktop_glass',\{enabled\}\)/);
  assert.match(js,/material==='acrylic'\|\|material==='blur'/);
  assert.match(css,/\.desktop-transparent \.ambient \{display:none!important\}/);
});
test('momentary toolbar lens reuses the visible position and cannot block clicks',()=>{
  assert.match(js,/pressGroup===group&&pressLens\?pressLens.getBoundingClientRect/);
  assert.match(js,/pressAnimation===active\)clearPressLens\(\)/);
  assert.match(css,/\.lg-press-lens\s*\{[^}]*pointer-events:none/);
});
test('wheel units are normalized and time-based easing reaches the exact target',()=>{
  const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  const start=main.indexOf('function wheelPixels('),end=main.indexOf('(function initSmoothScroll()',start);
  const {wheelPixels,scrollEase}=runInNewContext(main.slice(start,end)+'\n({wheelPixels,scrollEase})',{clamp:(v,a,b)=>Math.max(a,Math.min(v,b))});
  assert.equal(wheelPixels(100,0,500),100);assert.equal(wheelPixels(3,1,500),48);assert.equal(wheelPixels(1,2,500),500);
  assert.equal(scrollEase(0),0);assert.equal(scrollEase(1),1);assert.equal(scrollEase(2),1);
  assert.ok(scrollEase(.3)<scrollEase(.7));
  assert.match(main,/t===1\?end:/);
});

test('glossy glass is the default, with acrylic and opaque alternatives',()=>{
  assert.match(js,/let glossy=true/);
  assert.match(js,/interplay-desktop-glass-style/);
  assert.match(css,/data-desktop-glass-style=glossy/);
  const native=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
  assert.match(js,/html.dataset.desktopGlassStyle=glossy/);
  assert.match(native,/window_vibrancy::clear_acrylic/);
  assert.match(native,/window_vibrancy::apply_acrylic/);
});

test('expanded player covers the glass desktop and underlying page',()=>{
  assert.match(css,/\.desktop-transparent\.player-dock-expanded \.app\s*\{[^}]*rgb\(var\(--bg-rgb\)\)/);
  assert.match(css,/\.desktop-transparent\.player-dock-expanded body \.workspace > \.player\.mob-expanded\.dock-expanded/);
  const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  assert.match(main,/classList.toggle\('player-dock-expanded', open\)/);
});
test('route, cover, source lens and dock metadata animate only on meaningful changes',()=>{
  const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  const wave=readFileSync(new URL('../src/wave-screen.js',import.meta.url),'utf8');
  assert.match(main,/if \(changed\) \{\s*const view = el.views\[name\]/);
  assert.match(main,/animateUI\(view,/);
  assert.match(main,/clearTimeout\(coverFallbackTimer\)/);
  assert.match(wave,/if\(node.textContent===value\)return/);
  assert.match(wave,/node===caption\|\|node===artist/);
  assert.match(js,/bindLens\(doc.getElementById\('searchSources'\)/);
});

test('Windows application animation policy is independent of disabled OS client-area effects',()=>{
  const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  assert.match(main,/force-app-motion',isWindows/);
  const a=main.indexOf('const motionOff ='),b=main.indexOf('function syncInterfaceMotion',a);
  for(const [win,reduce,ecoValue,expected] of [[true,true,false,true],[true,true,true,false],[false,true,false,false],[false,false,false,true]]){
    const value=runInNewContext(main.slice(a,b)+'\nmotionEnabled()',{
      eco:()=>ecoValue,isWindows:win,preferredReducedMotion:{matches:reduce},appHidden:false
    });
    assert.equal(value,expected);
  }
  assert.match(css,/html:not\(\.force-app-motion\) :is\(\.lg-moving-lens/);
});

test('palette tone uses the destination theme during crossfade, including custom swatches',()=>{
  const {liquidTone}=runInNewContext(js.slice(a,b)+'\n({liquidTone})',{});
  assert.equal(liquidTone('frosted-alabaster','','244 247 252'),'light');
  assert.equal(liquidTone('soft-mocha','','244 247 252'),'light');
  for(const name of ['midnight-glass','dynamic','plum-nocturne','copper-hour','forest-rain','abyssal-tide','ember-rose','blue-hour'])
    assert.equal(liquidTone(name,'','15 23 42'),'dark');
  assert.equal(liquidTone('custom','12 16 24','248 250 255'),'light');
  assert.equal(liquidTone('custom','248 250 255','12 16 24'),'dark');
  assert.match(css,/data-theme=custom.*player\.mob-expanded\.dock-expanded/);
});

test('native window corner preference matches the CSS and never introduces a GDI frame',()=>{
  const shape=readFileSync(new URL('../src-tauri/src/window_shape.rs',import.meta.url),'utf8');
  assert.match(shape,/DWMWA_WINDOW_CORNER_PREFERENCE/);
  assert.match(shape,/DWMWCP_ROUND/);
  assert.doesNotMatch(shape,/SetWindowRgn/);
  assert.match(css,/html\.is-windows:not\(\.maximized,\.player-fullscreen\) \.app\s*\{[^}]*border-radius:8px/);
});
