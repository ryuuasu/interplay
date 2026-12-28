'use strict';

/* Refraction is an original implementation of a rounded-bezel optical model:
   Snell: theta_t = asin(sin(theta_i) / 1.46).
   SVG samples at p + scale * (channel - 0.5). Inspired by the technical
   discussion on https://kube.io/blog/liquid-glass-css-svg/ and MDN's
   https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Element/feDisplacementMap.
   A fixed, low-resolution field is cached on each floating surface size. No animation
   frames, screen capture, external libraries or network requests. */
(function initLiquidGlass() {
  const limit = (v,lo,hi) => Math.min(hi,Math.max(lo,v));
  const smooth = t => { t=limit(t,0,1); return t*t*(3-2*t); };
  function glassDisplacement(x,y,width,height,radius,bezel,scale=32) {
    const dx=x-width/2,dy=y-height/2;
    const qx=Math.abs(dx)-width/2+radius,qy=Math.abs(dy)-height/2+radius;
    const ox=Math.max(qx,0),oy=Math.max(qy,0),corner=Math.hypot(ox,oy);
    const depth=radius-corner-Math.min(Math.max(qx,qy),0);
    if(depth<=0||depth>=bezel) return [128,128];
    let nx=0,ny=0;
    if(corner>0) {nx=Math.sign(dx)*ox/corner;ny=Math.sign(dy)*oy/corner;}
    else if(qx>qy) nx=Math.sign(dx);
    else ny=Math.sign(dy);
    const t=limit(depth/bezel,.025,1),inv=1-t;
    const slope=inv**3 / Math.max(.035,(1-inv**4)**.75);
    const theta=Math.atan(.95*slope);
    const refracted=Math.asin(Math.sin(theta)/1.46);
    const edgeFade=smooth(depth/(bezel*.14));
    const shift=limit(bezel*1.65*Math.tan(theta-refracted)*edgeFade,0,scale*.46);
    // Convex rim bends the sample toward the interior, not outside the element.
    return [Math.round(limit(255*(.5-nx*shift/scale),0,255)),
            Math.round(limit(255*(.5-ny*shift/scale),0,255))];
  }
  function isLightInk(ink) {
    const channels=String(ink).trim().split(/\s+/).slice(0,3).map(Number);
    return channels.length===3&&channels.every(Number.isFinite)&&
      channels[0]*.2126+channels[1]*.7152+channels[2]*.0722<120;
  }
  // Read the target palette, not its interpolating CSS value, when switching
  // light/dark presets. Custom ink is explicitly provided by the color editor.
  function liquidTone(theme,inlineInk,computedInk) {
    if(theme==='frosted-alabaster'||theme==='soft-mocha'||theme==='light')return 'light';
    if(theme==='custom')return isLightInk(inlineInk||computedInk)?'light':'dark';
    if(['midnight-glass','dynamic','plum-nocturne','copper-hour','forest-rain','abyssal-tide','ember-rose','blue-hour'].includes(theme))return 'dark';
    return isLightInk(computedInk)?'light':'dark';
  }
  const doc=document,html=doc.documentElement,dock=doc.getElementById('globalPlayerDock');
  if(!dock)return;
  const reduceTransparency=matchMedia('(prefers-reduced-transparency: reduce)');
  const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)');
  const desktop=html.classList.contains('is-windows')&&!html.classList.contains('is-touch-device');
  // OS-composited blur or Acrylic behind the translucent HTML surfaces.
  // Never capture the desktop or render a wallpaper copy.
  const desktopGlass=doc.getElementById('chkDesktopGlass');
  if(html.classList.contains('is-windows')&&desktopGlass) {
    doc.getElementById('desktopGlassRow').hidden=false;
    try {desktopGlass.checked=localStorage.getItem('interplay-desktop-glass')!=='false';}
    catch {desktopGlass.checked=true;}
    const styleControl=doc.getElementById('desktopGlassStyle');
    const styleButtons=[...styleControl.querySelectorAll('button[data-glass-style]')];
    let glossy=true;
    try {glossy=localStorage.getItem('interplay-desktop-glass-style')!=='matte';}catch {}
    function syncStyle() {
      styleControl.hidden=!desktopGlass.checked;
      html.dataset.desktopGlassStyle=glossy?'glossy':'matte';
      for(const button of styleButtons)button.setAttribute('aria-pressed',String((button.dataset.glassStyle==='glossy')===glossy));
    }
    let backdropRevision=0;
    const apply=async()=>{
      const revision=++backdropRevision;
      const enabled=desktopGlass.checked&&!reduceTransparency.matches;
      syncStyle();
      // Keep the solid app visible until the compositor confirms its backdrop.
      if(!enabled)html.classList.remove('desktop-transparent');
      try {
        const material=await window.__TAURI__.core.invoke('set_desktop_glass',{enabled});
        if(revision!==backdropRevision)return;
        html.classList.toggle('desktop-transparent',enabled&&(material==='acrylic'||material==='blur'));
        html.dataset.desktopMaterial=material||'off';
      } catch {
        if(revision===backdropRevision) {
          html.classList.remove('desktop-transparent');
          html.dataset.desktopMaterial='unavailable';
        }
      }
    };
    desktopGlass.addEventListener('change',()=>{
      try {localStorage.setItem('interplay-desktop-glass',String(desktopGlass.checked));}catch {}
      apply();
    });
    for(const button of styleButtons)button.addEventListener('click',()=>{
      const next=button.dataset.glassStyle==='glossy';
      if(next===glossy)return;
      glossy=next;
      try {localStorage.setItem('interplay-desktop-glass-style',glossy?'glossy':'matte');}catch {}
      syncStyle();
    });
    reduceTransparency.addEventListener?.('change',apply);
    apply();
  }
  const svgNS='http://www.w3.org/2000/svg';
  const surfaces=[
    {element:dock,id:'ipx-liquid-refract'},
    {element:doc.getElementById('sidebar'),id:'ipx-liquid-nav-refract'}
  ].filter(x=>x.element);
  let timer=0,toneFrame=0,contact=null;
  function refreshTone() {
    toneFrame=0;
    const tone=liquidTone(html.dataset.theme,html.style.getPropertyValue('--ink-rgb'),getComputedStyle(html).getPropertyValue('--ink-rgb'));
    if(html.dataset.liquidTone!==tone)html.dataset.liquidTone=tone;
  }
  function scheduleTone() {
    if(!toneFrame)toneFrame=requestAnimationFrame(refreshTone);
  }
  function canRefract() {
    return desktop&&typeof CSS!=='undefined'&&CSS.supports('backdrop-filter','url("#ipx-liquid-refract")')&&
      !html.classList.contains('render-lite')&&!html.classList.contains('motion-off')&&
      !doc.body.classList.contains('eco-mode')&&!doc.hidden&&!reduceTransparency.matches;
  }
  function createFilter(surface) {
    const make=tag=>doc.createElementNS(svgNS,tag);
    const svg=make('svg');svg.setAttribute('width','0');svg.setAttribute('height','0');
    svg.setAttribute('aria-hidden','true');svg.classList.add('icon-sprite');
    const filter=surface.filter=make('filter');filter.id=surface.id;
    filter.setAttribute('filterUnits','userSpaceOnUse');filter.setAttribute('primitiveUnits','userSpaceOnUse');
    filter.setAttribute('color-interpolation-filters','sRGB');
    filter.setAttribute('x','0');filter.setAttribute('y','0');
    const image=surface.image=make('feImage');image.setAttribute('x','0');image.setAttribute('y','0');
    image.setAttribute('preserveAspectRatio','none');image.setAttribute('result','bezel');
    const displace=make('feDisplacementMap');
    for(const [key,val] of Object.entries({in:'SourceGraphic',in2:'bezel',scale:'32',xChannelSelector:'R',yChannelSelector:'G'}))
      displace.setAttribute(key,val);
    filter.append(image,displace);svg.append(filter);doc.body.append(svg);
  }
  function disableRefraction() {
    for(const surface of surfaces)surface.element.removeAttribute('data-liquid-refract');
  }
  function rebuild() {
    timer=0;
    if(!canRefract()) {disableRefraction();return;}
    for(const surface of surfaces) {
      const element=surface.element,width=element.clientWidth,height=element.clientHeight;
      if(width<40||height<30) {element.removeAttribute('data-liquid-refract');continue;}
      const radius=limit(parseFloat(getComputedStyle(element).borderTopLeftRadius)||20,5,Math.min(width,height)/2);
      const next=[width,height,radius].join(':');
      if(next===surface.signature&&surface.filter) {element.dataset.liquidRefract='';continue;}
      try {
        if(!surface.filter)createFilter(surface);
        const canvas=doc.createElement('canvas');
        const factor=Math.min(1,360/width,300/height,Math.sqrt(36000/(width*height)));
        canvas.width=Math.max(16,Math.ceil(width*factor));canvas.height=Math.max(16,Math.ceil(height*factor));
        const ctx=canvas.getContext('2d',{alpha:false});
        if(!ctx)throw new Error('Canvas unavailable');
        const map=ctx.createImageData(canvas.width,canvas.height),bezel=limit(Math.min(width,height)*.28,12,27);
        for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++) {
          const [r,g]=glassDisplacement((x+.5)*width/canvas.width,(y+.5)*height/canvas.height,width,height,radius,bezel);
          const i=(y*canvas.width+x)*4;
          map.data[i]=r;map.data[i+1]=g;map.data[i+2]=128;map.data[i+3]=255;
        }
        ctx.putImageData(map,0,0);
        for(const node of [surface.image,surface.filter]) {node.setAttribute('width',String(width));node.setAttribute('height',String(height));}
        surface.image.setAttribute('href',canvas.toDataURL('image/png'));
        surface.signature=next;element.dataset.liquidRefract='';
      } catch {element.removeAttribute('data-liquid-refract');surface.signature='';}
    }
  }
  function scheduleRefract() {
    clearTimeout(timer);
    if(!canRefract()){disableRefraction();return;}
    timer=setTimeout(rebuild,150);
  }
  if(desktop) {
    if(window.ResizeObserver) {
      const observer=new ResizeObserver(scheduleRefract);
      for(const surface of surfaces)observer.observe(surface.element);
    }
    new MutationObserver(scheduleRefract).observe(html,{attributes:true,attributeFilter:['class']});
    doc.addEventListener('visibilitychange',scheduleRefract);
    doc.addEventListener('interplay-motion',scheduleRefract);
    reduceTransparency.addEventListener?.('change',scheduleRefract);
    scheduleRefract();
  }
  if(window.ResizeObserver) {
    const workspace=dock.parentElement;
    let lastClearance=0;
    new ResizeObserver(()=>{
      const amount=dock.offsetHeight+16;
      if(amount===lastClearance)return;
      lastClearance=amount;
      workspace.style.setProperty('--lg-dock-clearance',amount+'px');
    }).observe(dock);
  }
  doc.addEventListener('interplay-palette',scheduleTone);
  refreshTone();
  const motionAllowed=()=>!doc.hidden&&(!reduceMotion.matches||html.classList.contains('force-app-motion'))&&!reduceTransparency.matches&&
    !html.classList.contains('motion-off')&&!doc.body.classList.contains('eco-mode');
  // A single travelling lens per control group. FLIP uses two measurements at
  // selection time, not a render loop; interrupted selections start at the current lens.
  function bindLens(group,selector,attribute) {
    if(!group||!group.animate)return;
    const lens=doc.createElement('span');
    lens.className='lg-moving-lens';lens.setAttribute('aria-hidden','true');lens.hidden=true;
    group.append(lens);
    let selected=group.querySelector(selector),animation=null;
    const stop=()=>{
      animation?.cancel();animation=null;lens.hidden=true;group.removeAttribute('data-liquid-moving');
    };
    const sync=()=>{
      const next=group.querySelector(selector);
      if(next===selected)return;
      const previous=animation?lens.getBoundingClientRect():selected?.getBoundingClientRect();
      selected=next;stop();
      if(!motionAllowed()||!previous?.width||!next)return;
      const target=next.getBoundingClientRect(),parent=group.getBoundingClientRect();
      if(!target.width||!target.height||!previous.height)return;
      const x=target.left-parent.left-group.clientLeft+group.scrollLeft;
      const y=target.top-parent.top-group.clientTop+group.scrollTop;
      Object.assign(lens.style,{left:x+'px',top:y+'px',width:target.width+'px',height:target.height+'px',
        borderRadius:getComputedStyle(next).borderRadius});
      const dx=previous.left-target.left,dy=previous.top-target.top;
      if(Math.abs(dx)+Math.abs(dy)<2)return;
      const horizontal=Math.abs(dx)>Math.abs(dy),sx=previous.width/target.width,sy=previous.height/target.height;
      lens.hidden=false;group.dataset.liquidMoving='';
      const active=lens.animate([
        {transform:'translate('+dx+'px,'+dy+'px) scale('+sx+','+sy+')',opacity:.88},
        {transform:'translate('+(-dx*.035)+'px,'+(-dy*.035)+'px) scale('+(horizontal?1.06:.98)+','+(horizontal?.98:1.06)+')',opacity:1,offset:.72},
        {transform:'translate(0,0) scale(1)',opacity:1}
      ],{duration:430,easing:'cubic-bezier(.22,.75,.22,1)',fill:'both'});
      animation=active;
      active.finished.catch(()=>{}).then(()=>{if(animation===active)stop();});
    };
    const observer=new MutationObserver(sync);
    for(const button of group.querySelectorAll('button'))
      observer.observe(button,{attributes:true,attributeFilter:[attribute]});
    doc.addEventListener('interplay-motion',()=>{if(!motionAllowed())stop();});
    doc.addEventListener('visibilitychange',()=>{if(doc.hidden)stop();});
    reduceMotion.addEventListener?.('change',()=>{if(!motionAllowed())stop();});
    reduceTransparency.addEventListener?.('change',()=>{if(!motionAllowed())stop();});
    window.addEventListener('resize',stop,{passive:true});
  }
  bindLens(doc.getElementById('sidebar'),'.side-btn[data-nav].active','class');
  bindLens(doc.getElementById('settingsTabs'),'button[aria-selected="true"]','aria-selected');
  bindLens(doc.getElementById('searchSources'),'button[aria-pressed="true"]','aria-pressed');
  bindLens(doc.getElementById('desktopGlassStyle'),'button[aria-pressed="true"]','aria-pressed');

  // Momentary player actions share a single liquid bead, not a separate pulse
  // for every button. The current geometry is sampled before interrupting it.
  const lastPressed=new WeakMap();
  let pressLens=null,pressAnimation=null,pressGroup=null;
  function clearPressLens() {
    pressAnimation?.cancel();pressAnimation=null;
    pressLens?.remove();pressLens=null;pressGroup=null;
  }
  function pressControl(button) {
    const group=button.closest('#globalPlayerDock,.player-action-bar,.transport,.wave-tools,.studio-bar,.view-head');
    if(!group||!motionAllowed()||!button.getClientRects().length)return false;
    const style=getComputedStyle(group);
    if(style.display==='contents'||style.position==='static')return false;
    const rect=button.getBoundingClientRect(),parent=group.getBoundingClientRect();
    if(!rect.width||!rect.height||!parent.width||!parent.height)return false;
    const previous=pressGroup===group&&pressLens?pressLens.getBoundingClientRect():
      lastPressed.get(group)?.getBoundingClientRect();
    clearPressLens();
    lastPressed.set(group,button);
    const fx=group.offsetWidth/parent.width,fy=group.offsetHeight/parent.height;
    const lens=doc.createElement('span');lens.className='lg-press-lens';lens.setAttribute('aria-hidden','true');
    Object.assign(lens.style,{left:((rect.left-parent.left)*fx+group.scrollLeft-group.clientLeft)+'px',
      top:((rect.top-parent.top)*fy+group.scrollTop-group.clientTop)+'px',
      width:rect.width*fx+'px',height:rect.height*fy+'px',borderRadius:getComputedStyle(button).borderRadius});
    group.append(lens);pressGroup=group;pressLens=lens;
    const dx=previous?.width?(previous.left-rect.left)*fx:0;
    const dy=previous?.height?(previous.top-rect.top)*fy:0;
    const sx=previous?.width?limit(previous.width/rect.width,.55,1.8):.74;
    const sy=previous?.height?limit(previous.height/rect.height,.55,1.8):.74;
    const h=Math.abs(dx)>=Math.abs(dy);
    const frames=[
      {transform:'translate('+dx+'px,'+dy+'px) scale('+sx+','+sy+')',opacity:.68},
      {transform:'translate('+(-dx*.035)+'px,'+(-dy*.035)+'px) scale('+(h?1.13:.94)+','+(h?.94:1.13)+')',opacity:1,offset:.49},
      {transform:'translate(0,0) scale(1)',opacity:.92,offset:.70},
      {transform:'translate(0,0) scale(1)',opacity:0}
    ];
    const active=lens.animate(frames,{duration:730,easing:'cubic-bezier(.18,.7,.25,1)',fill:'both'});
    pressAnimation=active;
    active.finished.catch(()=>{}).then(()=>{if(pressAnimation===active)clearPressLens();});
    return true;
  }
  doc.addEventListener('interplay-motion',()=>{if(!motionAllowed())clearPressLens();});
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)clearPressLens();});
  reduceMotion.addEventListener?.('change',()=>{if(!motionAllowed())clearPressLens();});
  reduceTransparency.addEventListener?.('change',()=>{if(!motionAllowed())clearPressLens();});
  window.addEventListener('resize',clearPressLens,{passive:true});
  doc.addEventListener('click',e=>{if(e.detail===0){const target=e.target.closest('button:not(:disabled)');if(target)pressControl(target);}},true);

  // One short expanding reflection per press; never intercept scrolling or input.
  doc.addEventListener('pointerdown',event=>{
    if(!event.isPrimary||event.button!==0||!motionAllowed())return;
    const button=event.target.closest('button:not(:disabled)');
    if(button&&pressControl(button))return;
    if(!event.target.closest('button:not(:disabled),[role="button"],input[type="range"],label:has(input[type=checkbox]),summary'))return;
    const panel=event.target.closest('#globalPlayerDock,#sidebar,#settingsTabs,#settingsPage > .card,.player-action-bar,.wave-pane,.pl-card,.menu,.modal-card');
    if(!panel||typeof panel.animate!=='function'||getComputedStyle(panel).position==='static')return;
    contact?.remove();const light=doc.createElement('span');contact=light;
    light.className='lg-contact-glow';light.setAttribute('aria-hidden','true');
    const rect=panel.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    light.style.setProperty('--lg-contact-x',limit((event.clientX-rect.left)/rect.width*100,0,100)+'%');
    light.style.setProperty('--lg-contact-y',limit((event.clientY-rect.top)/rect.height*100,0,100)+'%');
    panel.append(light);
    const animation=light.animate([{opacity:0},{opacity:1,offset:.14},{opacity:0}],
      {duration:460,easing:'cubic-bezier(.16,1,.3,1)'});
    animation.finished.catch(()=>{}).then(()=>{light.remove();if(contact===light)contact=null;});
  },{passive:true,capture:true});
})();
