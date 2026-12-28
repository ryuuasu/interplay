// A view onto the shared player and personal radio queue. No second audio element.
window.waveScreen = (() => {
  const view = $('tracksView'), bar = $('studioBar');
  const home = document.createComment('studio toolbar');
  bar.before(home);
  const scene = document.createElement('section');
  scene.id = 'waveScene';
  scene.hidden = true;
  scene.setAttribute('aria-labelledby','waveHeading');
  const action = (id, name, label) =>
    '<button type="button" id="'+id+'" aria-label="'+label+'">'+ic(name)+'</button>';
  scene.innerHTML = `
    <div class="aura" aria-hidden="true"><div class="aura-field"><i></i><i></i><i></i></div></div>
    <div class="glass-grain" aria-hidden="true"></div>
    <div class="wave-tools">
      ${action('waveTune','sliders','Настройки волны')}
      <button id="waveOrder" type="button" aria-label="Очередь волны">
        <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M4 5h16M4 11h10M4 17h7"/><path d="M16 14l5 3-5 3z" fill="currentColor" stroke-linejoin="round"/>
        </svg>
      </button>
    </div>
    <div class="wave-hero">
      <div class="wave-hero-copy">
        <p class="wave-kicker">INTERPLAY <span></span> ПЕРСОНАЛЬНОЕ РАДИО</p>
        <h1 id="waveHeading">Моя волна</h1>
        <div class="wave-hero-actions"><button id="waveMood" type="button" aria-controls="waveOptions" aria-expanded="false" aria-label="Настроить настроение волны">${ic('sliders')}<span id="waveMoodText">Баланс · Любое настроение</span></button>
        <button id="waveLaunch" type="button" hidden>${ic('play')}<span>Слушать мою волну</span></button></div>
      </div>
      <div class="wave-visual" aria-hidden="true">
        <div class="wave-halo"></div><canvas id="waveCanvas"></canvas>
      </div>
    </div>
    <div class="wave-dock">
      <div class="wave-identity">
        <button type="button" class="wave-art" id="waveOpenCover" aria-label="Развернуть плеер" title="Развернуть плеер" disabled>${ic('note')}<img id="waveCover" alt="" hidden></button>
        <button type="button" id="waveOpenCaption" aria-label="Развернуть плеер" title="Развернуть плеер" disabled>
          <span id="waveCaption" aria-live="polite"></span><span id="waveArtist"></span><span id="waveSource" hidden></span>
        </button>
      </div>
      <div class="wave-center">
        <div class="wave-transport">
          ${action('waveShuffle','shuffle','Перемешать')}
          ${action('waveBack','prev','Предыдущий трек')}
          ${action('waveStart','play','Слушать волну')}
          ${action('waveForward','next','Следующий трек')}
          <button type="button" id="waveRepeat" aria-label="Повтор">${ic('repeat')}<span id="waveRepeatMark" hidden></span></button>
        </div>
        <div class="wave-seek">
          <span id="waveElapsed">0:00</span>
          <input id="waveSeek" type="range" min="0" max="100" step="0.1" value="0" aria-label="Перемотка трека волны" disabled>
          <span id="waveDuration">0:00</span>
        </div>
      </div>
      <div class="wave-actions">
        ${action('waveLike','heart','В лайкнутые')}
        <div class="wave-volume">${action('waveMute','vol-hi','Выключить звук')}<div class="wave-volume-popover"><input id="waveVolume" type="range" min="0" max="1" step="0.01" value=".8" aria-label="Громкость"><output id="waveVolumePercent" for="waveVolume">80%</output></div></div>
        ${action('waveEq','sliders','Эквалайзер')}
        ${action('waveLyrics','mic','Текст песни')}
        ${action('waveFx','wave','Скорость и эффекты')}
        ${action('waveMore','dots','Действия с треком')}
      </div>
    </div>
    <div class="wave-shade"></div>
    <div class="wave-clip">
    <section class="wave-pane" id="waveOptions" aria-label="Настройки волны" inert>
      <header>Настройки волны${action('waveTuneClose','x','Закрыть настройки')}</header>
      <button id="waveReload" type="button">${ic('refresh')} Обновить волну</button>
    </section>
    <section class="wave-pane" id="waveDrawer" aria-label="Очередь волны" inert>
      <header>Очередь волны${action('waveOrderClose','x','Закрыть очередь')}</header>
      <div id="waveRows"></div>
    </section></div>`;
  view.append(scene);
  // One persistent dock for every route. The existing main player is its full-screen surface.
  const dock = scene.querySelector('.wave-dock');
  dock.id = 'globalPlayerDock';
  dock.setAttribute('role','region');
  dock.setAttribute('aria-label','Плеер INTERPLAY');
  playerWorkspace.classList.add('interplay-global-dock');
  playerWorkspace.append(dock);
  // Size the dock by its own width; avoid CSS containment on the workspace
  // because the fixed full-screen player must be relative to the window.
  let dockLayoutFrame = 0, dockLayoutWidth = 0, dockLayoutBucket = null;
  const dockBreakpoints = [['compact',950],['mini',590],['narrow',410],['micro',310]];
  new ResizeObserver(([entry]) => {
    dockLayoutWidth = entry.borderBoxSize?.[0]?.inlineSize || dock.offsetWidth;
    if (dockLayoutFrame) return;
    dockLayoutFrame = requestAnimationFrame(() => {
      dockLayoutFrame = 0;
      const bucket = dockBreakpoints.map(([,limit])=>dockLayoutWidth<=limit);
      const signature = bucket.join(',');
      if (dockLayoutBucket===signature) return;
      dockLayoutBucket = signature;
      dockBreakpoints.forEach(([name],i)=>dock.classList.toggle('dock-'+name,bucket[i]));
    });
  }).observe(dock);
  const field = scene.querySelector('.aura-field'), caption = $('waveCaption'), artist = $('waveArtist'), source = $('waveSource');
  const hero = scene.querySelector('.wave-hero'), canvas = $('waveCanvas');
  // Do not replace text nodes or rewrite attributes when player state has
  // not changed: transport and timeupdate can fire several times per second.
  const putText = (node,value) => {
    if(node.textContent===value)return;
    node.textContent=value;
    // Track/artist/mood changes animate once. Clocks and meters never do.
    if(node===caption||node===artist||node.id==='waveMoodText')
      animateUI(node,[{opacity:.42,translate:'0px 5px'},{opacity:1,translate:'0px 0px'}],250);
  };
  const attr = (node,name,value) => { if (node.getAttribute(name) !== value) node.setAttribute(name,value); };
  const flag = (node,name,value) => { if (node[name] !== value) node[name] = value; };
  const style = (node,name,value) => { if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name,value); };
  const sphere = window.createInterplayVisualizer(canvas);
  let renderedMode = viz.dataset.visualizer || visualizerMode;
  canvas.dataset.visualizer = renderedMode;
  sphere.reset(renderedMode);
  function syncMode() {
    const current = viz.dataset.visualizer || visualizerMode;
    if (renderedMode === current) return;
    renderedMode = canvas.dataset.visualizer = current;
    sphere.reset(renderedMode);
    syncSphere();
  }
  const scrub = $('waveSeek'), elapsed = $('waveElapsed'), duration = $('waveDuration'), volume = $('waveVolume');
  if (systemVolume) { volume.hidden = true; $('waveMute').closest('.wave-volume').hidden = true; }
  let spectrum = null, sphereFrame = 0, lastSphereFrame = -Infinity, scrubbing = null;
  let panelFocus;
  const rows = $('waveRows'), cover = $('waveCover'), refresh = $('btnRefreshWave');
  const panels = new Map([[$('waveTune'),$('waveOptions')],[$('waveOrder'),$('waveDrawer')]]);
  let opened, shown, imageKey, rowTracks = [], rowSignature, active = false;
  const visible = () => active && !view.hidden;
  function close(restore = true) {
    if (!opened) return false;
    const trigger = opened;
    opened = null;
    trigger.setAttribute('aria-expanded','false');
    $('waveMood').setAttribute('aria-expanded','false');
    panels.get(trigger).inert = true;
    scene.removeAttribute('data-pane');
    dock.inert = false;
    hero.inert = false;
    if (restore) (panelFocus || trigger).focus({preventScroll:true});
    panelFocus = null;
    return true;
  }
  for (const [trigger,panel] of panels) {
    trigger.setAttribute('aria-controls',panel.id);
    trigger.setAttribute('aria-expanded','false');
    trigger.onclick = () => {
      if (opened === trigger) return close();
      close(false);
      panelFocus = trigger;
      opened = trigger;
      trigger.setAttribute('aria-expanded','true');
      $('waveMood').setAttribute('aria-expanded',String(trigger === $('waveTune')));
      scene.dataset.pane = panel.id;
      hero.inert = true;
      dock.inert = true;
      panel.inert = false;
      sync();
      panel.querySelector('button').focus({preventScroll:true});
    };
    panel.querySelector('header button').onclick = () => close();
  }
  $('waveMood').onclick = () => {
    $('waveTune').click();
    if (opened === $('waveTune')) panelFocus = $('waveMood');
  };
  document.addEventListener('pointerdown', e => {
    if (opened && !panels.get(opened).contains(e.target) && !e.target.closest('.wave-tools,#waveMood')) close(false);
  },true);
  scene.addEventListener('keydown', e => {
    if (e.key === 'Escape' && close()) { e.stopPropagation(); e.preventDefault(); }
  });
  let marqueeFrame = 0;
  function marquee() {
    if (marqueeFrame) return;
    marqueeFrame = requestAnimationFrame(() => {
      marqueeFrame = 0;
      const overflow = caption.scrollWidth - caption.parentElement.clientWidth > 1;
      if (caption.classList.contains('overflowing')!==overflow) caption.classList.toggle('overflowing',overflow);
    });
  }
  new ResizeObserver(marquee).observe(caption.parentElement);
  async function paint(t) {
    const url = t?.cover;
    const key = (t ? keyOf(t) : '')+'|'+(url || '');
    if (key === imageKey) return;
    imageKey = key;
    cover.hidden = true;
    if (url) cover.src = url;
    else cover.removeAttribute('src');
    const sampled = await cachedCoverColor(url);
    const rgb = sampled?.average;
    if (key !== imageKey) return;
    // Keep the existing cover treatment on other library screens. Wave uses
    // CSS theme tokens instead, so no track can recolor its scene or dock.
    if (rgb) {
      const [h,s] = rgb2hsl(...rgb), sat = clamp(s,.22,.71);
      const colors = [hsl2rgb(h,sat,.71),hsl2rgb(h+24,sat*.81,.48),hsl2rgb(h-28,sat*.72,.57)];
      ['accent','secondary','edge'].forEach((name,i) =>
        dock.style.setProperty('--dock-cover-'+name,'rgb('+colors[i].join(' ')+')'));
      const linear=colors[0].map(value=>{const v=value/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});
      const luminance=.2126*linear[0]+.7152*linear[1]+.0722*linear[2];
      dock.style.setProperty('--dock-cover-ink',luminance>.179?'#08101b':'#ffffff');
    } else {
      for (const name of ['accent','secondary','edge','ink']) dock.style.removeProperty('--dock-cover-'+name);
    }
  }
  cover.onload = () => { cover.hidden = false; animateUI(cover,[{opacity:.25,scale:1.08},{opacity:1,scale:1}],320); };
  cover.onerror = () => { cover.hidden = true; };
  function upcoming(limit = 15) {
    const playing = S.personalWaveQueue && S.track;
    const list = playing ? S.queue : S.wave;
    const start = playing && !S.shuffle ? S.qi+1 : 0;
    const next = [];
    for (let i=start;i<list.length && next.length<limit;i++) {
      const t = list[i];
      if (playing && i === S.qi) continue;
      if (RecommendationPolicy.allowedAudio(t) && availableForWave(t) && radioNext(t)) next.push(t);
    }
    return next;
  }
  function queue(next, current) {
    rowTracks = current ? [current,...next] : next;
    const signature = JSON.stringify([!!current,...rowTracks.map(keyOf)]);
    if (signature !== rowSignature) {
      rowSignature = signature;
      rows.innerHTML = rowTracks.map((t,i) => {
        const now = current && i===0;
        return '<div class="wave-row'+(now?' current':'')+'">'+
          '<button data-index="'+i+'"><span class="wave-thumb">'+ic('note')+
          (t.cover?'<img loading="lazy" alt="" src="'+esc(t.cover)+'">':'')+'</span>'+
          '<span><strong>'+esc(t.title)+'</strong><small>'+esc([t.author,RecommendationPolicy.sourceLabel(t)].filter(Boolean).join(' · '))+'</small></span>'+
          (now?'<i class="eqbars"><b></b><b></b><b></b></i>':'')+'</button>'+
          (now?'':'<button data-remove="'+i+'" aria-label="Убрать из очереди">'+ic('x')+'</button>')+'</div>';
      }).join('');
      revealItems(rows.children);
    }
    if (!rowTracks.length) putText(rows,caption.textContent);
  }
  rows.addEventListener('error',e=>{ if(e.target.tagName==='IMG') e.target.hidden=true; },true);
  function openNowPlaying(track, queueSelection = false, origin = null) {
    if (!track) return;
    const current = S.track && keyOf(S.track) === keyOf(track);
    if (!current || (queueSelection && !S.personalWaveQueue)) {
      const index = S.wave.findIndex(t => keyOf(t) === keyOf(track));
      if (index < 0 || !availableForWave(S.wave[index])) return;
      playFrom(S.wave, index);
    }
    close(false);
    document.dispatchEvent(new CustomEvent('interplay-open-player', {detail:{dock:true,origin}}));
  }
  for (const id of ['waveOpenCover','waveOpenCaption']) $(id).onclick = e => {
    e.stopPropagation();
    openNowPlaying(shown,false,e.currentTarget);
  };
  rows.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = rowTracks[Number(b.dataset.remove ?? b.dataset.index)];
    if (!t) return;
    if (b.hasAttribute('data-remove')) {
      updatePersonalWave(S.wave.filter(x=>keyOf(x)!==keyOf(t)));
      persistWaveRows();
      if (upcoming().length < 10) void requestMoreWave(true);
    } else {
      e.stopPropagation();
      openNowPlaying(t,true,$('waveOpenCaption'));
    }
  };
  function currentDockTrack() {
    return S.track && shown && (S.track === shown || keyOf(S.track)===keyOf(shown)) ? S.track : null;
  }
  function syncPosition() {
    const current = currentDockTrack(), loaded = !!current && Number.isFinite(audio.duration) && audio.duration>0;
    const token = current ? S.token : null;
    if (scrubbing !== null && scrubbing !== token) { scrubbing = null; seeking = false; }
    flag(scrub,'disabled',!loaded);
    const end = loaded ? audio.duration : Number(shown?.duration)||0;
    if (scrubbing === null) {
      const pos = loaded ? clamp(audio.currentTime,0,end) : 0;
      const pct = loaded ? pos/end*100 : 0;
      const step = Math.round(pct*10)/10;
      if (+scrub.value !== step) scrub.value = step;
      style(scrub,'--val',pct+'%');
      putText(elapsed,fmt(pos));
    }
    putText(duration,fmt(end));
  }
  scrub.addEventListener('pointerdown', () => {
    if (scrub.disabled) return;
    scrubbing = S.token;
    seeking = true;
  });
  const finishScrub = () => {
    if (scrubbing !== null) { scrubbing = null; seeking = false; syncPosition(); }
  };
  window.addEventListener('pointerup',finishScrub);
  window.addEventListener('pointercancel',finishScrub);
  scrub.oninput = () => {
    if (!currentDockTrack() || !Number.isFinite(audio.duration) || audio.duration<=0 ||
        (scrubbing!==null && scrubbing!==S.token)) return;
    el.seek.value = scrub.value;
    el.seek.dispatchEvent(new Event('input',{bubbles:true}));
    scrub.style.setProperty('--val',scrub.value+'%');
    elapsed.textContent = fmt(audio.currentTime);
  };
  function syncVolume() {
    const val = systemVolume ? audio.volume : +el.vol.value;
    const muted = audio.muted || val===0;
    const icon = muted ? 'vol-off' : val<.5 ? 'vol-lo' : 'vol-hi';
    const button = $('waveMute');
    setIcon(button,icon);
    attr(button,'aria-label',muted?'Включить звук':'Выключить звук');
    attr(button,'aria-pressed',String(muted));
    const step = Math.round(val*100)/100;
    if (+volume.value !== step) volume.value = step;
    style(volume,'--val',val*100+'%');
    const percent = Math.round(val*100)+'%';
    putText($('waveVolumePercent'),percent);
    attr(volume,'aria-valuetext',percent);
  }
  volume.oninput = () => {
    if (!systemVolume) {
      el.vol.value = volume.value;
      el.vol.dispatchEvent(new Event('input',{bubbles:true}));
      syncVolume();
    }
  };
  const graphReady = () => !!analyser && graphAudio===audio && audioCtx?.state==='running';
  function canAnimateSphere() {
    return visible() && !document.hidden && motionEnabled() && visualizerEnabled.checked &&
      !!shown && !topPlayer.classList.contains('wave-expanded');
  }
  function isWavePlaying() {
    return !!currentDockTrack() && vizActive();
  }
  function stopSphere() {
    if (sphereFrame) cancelAnimationFrame(sphereFrame);
    sphereFrame = 0;
    lastSphereFrame = -Infinity;
    if (field.style.transform) field.style.transform = '';
  }
  function drawSphere(ts) {
    sphereFrame = 0;
    if (!canAnimateSphere()) return stopSphere();
    const playing = isWavePlaying();
    const frame = mediaFrameTime(ts, lastSphereFrame, visualFrameInterval(playing));
    if (frame !== lastSphereFrame) {
      lastSphereFrame = frame;
      if (!playing) {
        if (field.style.transform) field.style.transform = '';
        sphere.idle?.(ts);
      } else if (graphReady()) {
        if (!spectrum || spectrum.length!==analyser.frequencyBinCount) spectrum = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(spectrum);
        sphere.render(ts,spectrum,audioCtx.sampleRate,analyser.fftSize);
      } else {
        // The procedural rhythm follows the media clock when FFT is unavailable.
        sphere.ambient(audio.currentTime,ts,audio.playbackRate || 1,audio.readyState>=3 && !audio.seeking);
      }
    }
    sphereFrame = requestAnimationFrame(drawSphere);
  }
  function syncSphere() {
    const enabled = visualizerEnabled.checked;
    scene.classList.toggle('wave-visualizer-disabled',!enabled);
    if (!canAnimateSphere()) return stopSphere();
    if (!sphereFrame) sphereFrame = requestAnimationFrame(drawSphere);
  }
  function providerName(track) {
    if (!track) return '';
    const verifiedSource=RecommendationPolicy.sourceLabel(track);
    if (verifiedSource) return verifiedSource;
    if (track.localId) return 'Из файлов';
    const id = String(track.provider || track.source || '').trim().toLowerCase();
    if (!id) return '';
    if (!track.stream_url && id==='spotify') return 'Spotify · каталог';
    if (!track.stream_url && id==='yandex') return 'Яндекс Музыка · каталог';
    const labels = {hitmotop:'Hitmotop',muzofond:'Muzofond',mp3party:'MP3party',zvuk:'Звук',yandex:'Яндекс Музыка'};
    return searchSources.get(id) || labels[id] || SRC_LABEL[id] || id;
  }
  let launchIntent = null;
  function sync() {
    if (!window.studio) return;
    const inWave = visible();
    dock.classList.toggle('dock-wave',inWave);
    const waveCurrent = inWave && S.personalWaveQueue && S.track && window.studio.allowed(S.track) ? S.track : null;
    const next = inWave && (opened === $('waveOrder') || !waveCurrent) ? upcoming(opened === $('waveOrder') ? 15 : 1) : [];
    // Navigation never replaces the active song. While there is no song, Wave can
    // show its next candidate and the Play control starts that station.
    shown = S.track || (inWave ? next[0] : null);
    const current = currentDockTrack();
    const running = !!current && !audio.paused && !audio.ended;
    scene.classList.toggle('running',running);
    const busy = inWave && refresh.hasAttribute('aria-busy');
    const title = shown?.title || '';
    const prefix = shown?.author || '';
    const text = shown ? title : busy ? 'Подбираем треки…' : inWave ? 'Обновить волну' : 'Ничего не играет';
    if (caption.textContent !== text) { caption.textContent = text; marquee(); }
    const byline = shown ? prefix : inWave ? (busy ? 'Проверяем доступные записи…' : !wavePlan().artists.size ? 'Лайкните, послушайте или добавьте треки в плейлист' : 'Нет проверенных записей этих артистов') : 'Найдите трек в поиске';
    putText(artist,byline);
    const provider = providerName(shown);
    flag(source,'hidden',!provider);
    putText(source,provider);
    attr($('waveOpenCaption'),'aria-label', shown ? [title,prefix,provider,'Развернуть плеер'].filter(Boolean).join('. ') : 'Развернуть плеер');
    if (inWave) {
      const {mode,mood} = window.studio.radioOptions();
      const modeNames = {mix:'Баланс',favorites:'Любимое',new:'Незнакомое',popular:'Популярное'};
      const moodNames = {personal:'Любое настроение',energy:'Бодрое',calm:'Спокойное',sad:'Грустное',focus:'Фокус'};
      putText($('waveMoodText'),(modeNames[mode]||modeNames.mix)+' · '+(moodNames[mood]||moodNames.personal));
    }
    flag($('waveLaunch'),'hidden',!inWave || !!waveCurrent);
    flag($('waveLaunch'),'disabled',false);
    void paint(shown);
    const start = $('waveStart');
    const loading = !!current && el.play.classList.contains('busy');
    flag(start,'disabled',false);
    attr(start,'aria-pressed',String(running));
    attr(start,'aria-label',running || loading ? 'Пауза' : current ? 'Воспроизвести' : inWave ? shown?'Слушать волну':'Обновить волну' : 'Воспроизвести');
    start.classList.toggle('busy',loading);
    setIcon(start,running || loading ? 'pause' : (!shown&&inWave?'refresh':'play'));
    flag($('waveBack'),'disabled',!current || !!(S.personalWaveQueue && !S.qi && !S.shuffle));
    flag($('waveForward'),'disabled',!shown);
    for (const [id, sourceButton] of [['waveShuffle',el.shuffle],['waveRepeat',el.repeat]]) {
      const button = $(id); flag(button,'disabled',!current);
      attr(button,'aria-pressed',String(sourceButton.classList.contains('active')));
      attr(button,'aria-label',sourceButton.getAttribute('aria-label'));
    }
    flag($('waveRepeatMark'),'hidden',S.repeat === 'off');
    const repeatText = S.repeat === 'once' ? '1' : '∞';
    putText($('waveRepeatMark'),repeatText);
    flag($('waveLyrics'),'disabled',!current);
    flag($('waveMore'),'disabled',!shown);
    flag($('waveReload'),'disabled',busy);
    for (const id of ['waveLike','waveOpenCover','waveOpenCaption']) flag($(id),'disabled',!shown);
    const liked = !!shown && isLiked(shown);
    attr($('waveLike'),'aria-pressed',String(liked));
    attr($('waveLike'),'aria-label',liked?'Убрать из лайкнутых':'В лайкнутые');
    syncPosition();
    syncVolume();
    syncSphere();
    if (opened === $('waveOrder')) queue(next,waveCurrent);
    if (launchIntent) tryLaunchWave();
  }
  const launchButton = $('waveLaunch');
  function setLaunchBusy(busy) {
    if (busy) launchButton.setAttribute('aria-busy','true');
    else launchButton.removeAttribute('aria-busy');
    if (systemVolume) putText(launchButton.querySelector('span'), busy ? 'Подбираем треки…' : 'Слушать мою волну');
  }
  function tryLaunchWave() {
    const intent = launchIntent;
    if (!intent) return false;
    if (!visible() || S.token !== intent.token) {
      launchIntent = null;
      setLaunchBusy(false);
      return false;
    }
    const next = upcoming(1)[0];
    const index = next ? S.wave.findIndex(t=>keyOf(t)===keyOf(next)) : -1;
    if (index < 0) return false;
    launchIntent = null;
    setLaunchBusy(false);
    playFrom(S.wave,index);
    return true;
  }
  function launchWave() {
    if (!visible() || launchIntent) return;
    const intent = launchIntent = {token:S.token};
    if (tryLaunchWave()) return;
    if (!wavePlan().artists.size) {
      launchIntent = null;
      toast('Лайкните, послушайте или добавьте любимые треки в плейлист, чтобы собрать волну','wave');
      return;
    }
    setLaunchBusy(true);
    // Reuse a running request and start as soon as its first verified song arrives.
    // A changed taste may start a replacement generation while the older IPC
    // calls finish. The older failure must not clear the new launch intent.
    const watch = pending => Promise.resolve(pending).catch(()=>{}).finally(()=>{
      if (launchIntent !== intent || tryLaunchWave()) return;
      if (launchIntent !== intent) return;
      const replacement = waveRun?.loading;
      if (replacement && replacement!==pending) { void watch(replacement); return; }
      launchIntent = null;
      setLaunchBusy(false);
      if (visible() && S.token===intent.token) toast('Не нашли проверенных треков этих артистов. Добавьте другого исполнителя или попробуйте обновить волну позже.','wave');
      sync();
    });
    void watch(waveRun?.loading || generateWave(true));
  }
  // Mobile WebViews can drop the synthetic click after a touch. Start on
  // release inside the button, without turning a scroll into playback.
  launchButton.onclick = launchWave;
  if (systemVolume) {
    let tap = null, handledAt = -Infinity;
    launchButton.addEventListener('touchstart', event => {
      const finger = event.touches[0];
      tap = event.touches.length === 1 ? {id:finger.identifier,x:finger.clientX,y:finger.clientY} : null;
    }, {passive:true});
    launchButton.addEventListener('touchcancel', () => { tap = null; });
    launchButton.addEventListener('touchend', event => {
      const start = tap, finger = event.changedTouches[0];
      tap = null;
      if (!start || !finger || finger.identifier !== start.id || event.touches.length) return;
      if (event.cancelable) event.preventDefault();
      handledAt = performance.now();
      const rect = launchButton.getBoundingClientRect();
      const {clientX:x,clientY:y} = finger;
      if (Math.hypot(x-start.x,y-start.y) <= 14 &&
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) launchWave();
    }, {passive:false});
    launchButton.onclick = event => {
      if (event.detail && performance.now()-handledAt < 500) return;
      launchWave();
    };
  }
  $('waveStart').onclick = () => {
    if (S.track) togglePlayback();
    else if (visible()) launchWave();
    else togglePlayback(); // existing empty-player notification
  };
  $('waveForward').onclick = () => {
    if (S.track) void playNext(false);
    else if (visible()) { const list=upcoming(); playFrom(S.wave,S.wave.indexOf(list[1] || list[0])); }
  };
  $('waveBack').onclick = () => {
    if (!S.track) return;
    if (!S.personalWaveQueue || S.shuffle) playPrev();
    else for (let i=S.qi-1;i>=0;i--) if (canQueue(S.queue[i])) {S.qi=i;startTrack(S.queue[i],true);break;}
  };
  $('waveLike').onclick = () => { if (shown) toggleLike(shown); sync(); };
  $('waveShuffle').onclick = () => { el.shuffle.click(); sync(); };
  $('waveRepeat').onclick = () => { el.repeat.click(); sync(); };
  $('waveEq').onclick = () => $('btnEq').click();
  $('waveFx').onclick = () => $('btnFx').click();
  $('waveLyrics').onclick = e => {
    if (!S.track) return;
    openNowPlaying(S.track,false,e.currentTarget);
    $('btnLyrics').click();
  };
  $('waveMore').onclick = e => {
    e.stopPropagation();
    if (shown) openTrackMenu(shown,e.currentTarget,true);
  };
  $('waveMute').onclick = () => {
    if (systemVolume || audio.muted) audio.muted = !audio.muted;
    else el.mute.click();
    sync();
  };
  $('waveReload').onclick = () => { close(); void generateWave(true); };
  onAudio('volumechange', syncVolume);
  for (const event of ['timeupdate','loadedmetadata','durationchange','seeked']) onAudio(event,syncPosition);
  for (const event of ['playing','pause','waiting','ended','emptied','error']) onAudio(event,sync);
  for (const event of ['wave-visibility','interplay-visibility','interplay-motion','visibilitychange']) document.addEventListener(event,syncSphere);
  visualizerEnabled.addEventListener('change',syncSphere);
  document.addEventListener('interplay-visualizer-change', syncMode);
  // Observe canonical selection also when a preference is restored programmatically.
  new MutationObserver(syncMode).observe(viz,{attributes:true,attributeFilter:['data-visualizer']});
  new MutationObserver(sync).observe(refresh,{attributes:true,attributeFilter:['aria-busy']});
  new MutationObserver(sync).observe(el.play,{attributes:true,attributeFilter:['class']});
  const transportObserver = new MutationObserver(sync);
  for (const button of [el.shuffle,el.repeat]) transportObserver.observe(button,{attributes:true,attributeFilter:['class','aria-label']});
  new MutationObserver(() => {
    if (!visible()) close(false);
    sync();
    document.dispatchEvent(new Event('wave-visibility'));
  }).observe(view,{attributes:true,attributeFilter:['hidden']});
  function mount(enabled) {
    if (!active && !enabled) { sync(); return; }
    active = enabled;
    scene.hidden = !enabled;
    if (enabled) {
      $('waveOptions').insertBefore(bar,$('waveReload'));
      syncMode();
      sync();
    } else {
      close(false);
      if (scene.contains(bar)) home.after(bar);
      rows.replaceChildren();
      rowTracks = [];
      rowSignature = null;
      finishScrub();
      stopSphere();
      sync();
    }
    document.dispatchEvent(new Event('wave-visibility'));
  }
  return {mount, sync, visible, close, beat:level => {
    // The existing studio pulse has a clock-only fallback. Only sample-backed beats
    // are allowed to move the cover glow; the sphere has its own truthful fallback.
    const transform = canAnimateSphere() && isWavePlaying() && graphReady() ? 'scale('+(1+level*.10).toFixed(3)+')' : '';
    if (field.style.transform !== transform) field.style.transform = transform;
  }};
})();
