'use strict';
(() => {
  const panel = $('studio'),
    section = panel.querySelector('section'),
    status = panel.querySelector('output');
  const pref = store.json('studio-options', {}),
    blocked = new Set(store.json('studio-blocked', []));
  const history = store.json('studio-history', []);
  localStorage.removeItem('studio-words');
  const day = () => new Date().toLocaleDateString('sv-SE');
  const icons = { wallpaper:'photo', clearwall:'trash', resetglass:'refresh', history: 'clock', mood: 'wave', daily: 'shuffle',
    downloads: 'download', player: 'sliders', similar: 'wave' };
  const icon = (name) => '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  const button = (label, action, selected) =>
    '<button type="button" data-do="' + action + '"' +
    (selected == null ? '' : ' aria-pressed="' + selected + '"') + '>' +
    (icons[action] ? icon(icons[action]) : '') + '<span>' + esc(label) + '</span></button>';
  const group = (...items) => '<div class="studio-actions">' + items.join('') + '</div>';
  const hint = (text) => '<p>' + esc(text) + '</p>';
  function choice(key, label, options) {
    const id = 'studio-choice-' + key;
    const value = Object.hasOwn(options, pref[key]) ? String(pref[key]) : key === 'cache' ? '24' : Object.keys(options)[0];
    if (S.nav === 'settings' && !panel.open) {
      return '<div class="setting-segments" data-choice="' + key + '"><span id="' + id + '-label">' +
        esc(label) + '</span><div role="group" aria-labelledby="' + id + '-label">' +
        Object.entries(options).map(([v,n]) =>
          '<button type="button" data-value="' + esc(v) + '" aria-pressed="' + (v === value) + '">' +
          esc(n) + '</button>').join('') + '</div></div>';
    }
    return '<div class="studio-choice" data-choice="' + key + '">' +
      '<span id="' + id + '-label">' + esc(label) + '</span>' +
      '<button class="studio-choice-trigger" type="button" role="combobox" aria-expanded="false"' +
      ' aria-controls="' + id + '" aria-labelledby="' + id + '-label ' + id + '-value">' +
      '<span id="' + id + '-value">' + esc(options[value]) + '</span>' + icon('chev') + '</button>' +
      '<div class="studio-choice-menu" role="listbox" id="' + id + '" aria-labelledby="' + id + '-label" hidden>' +
      Object.entries(options).map(([v, n], i) =>
        '<div role="option" id="' + id + '-' + i + '" data-value="' + esc(v) +
        '" aria-selected="' + (v === value) + '"><span>' + esc(n) + '</span>' + icon('check') + '</div>',
      ).join('') + '</div></div>';
  }

  let openChoice;
  function closeChoice() {
    if (!openChoice) return false;
    const {trigger, menu} = openChoice;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    menu.hidden = true;
    menu.querySelector('.active')?.classList.remove('active');
    openChoice = null;
    return true;
  }
  function highlightChoice(index) {
    const {trigger, menu, options} = openChoice;
    openChoice.index = Math.min(Math.max(index, 0), options.length - 1);
    const option = options[openChoice.index];
    menu.querySelector('.active')?.classList.remove('active');
    option.classList.add('active');
    trigger.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }
  function expandChoice(trigger) {
    closeChoice();
    const row = trigger.closest('[data-choice]');
    const menu = row.querySelector('[role=listbox]');
    const options = [...menu.querySelectorAll('[role=option]')];
    openChoice = {row, trigger, menu, options};
    menu.hidden = false;
    revealItems(options);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.focus({preventScroll: true});
    highlightChoice(options.findIndex((o) => o.getAttribute('aria-selected') === 'true'));
  }
  function chooseOption(option) {
    const {row, trigger, options} = openChoice;
    const changed = option.getAttribute('aria-selected') !== 'true';
    options.forEach((o) => o.setAttribute('aria-selected', String(o === option)));
    trigger.firstElementChild.textContent = option.firstElementChild.textContent;
    closeChoice();
    trigger.focus();
    if (changed) updatePreference(row.dataset.choice, option.dataset.value);
  }
  section.addEventListener('mousedown', (e) => {
    if (e.target.closest('[role=option]')) e.preventDefault();
  });
  section.addEventListener('click', (e) => {
    const segment = e.target.closest('.setting-segments button');
    if (segment) {
      if (segment.getAttribute('aria-pressed') === 'true') return;
      const row = segment.closest('[data-choice]');
      for (const option of row.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === segment));
      updatePreference(row.dataset.choice, segment.dataset.value);
      return;
    }
    const trigger = e.target.closest('.studio-choice-trigger');
    const option = e.target.closest('.studio-choice-menu [role=option]');
    if (trigger) {
      if (openChoice?.trigger === trigger) closeChoice();
      else expandChoice(trigger);
    } else if (option && openChoice?.menu.contains(option)) chooseOption(option);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.studio-choice')) closeChoice();
  });
  section.addEventListener('keydown', (e) => {
    if (!e.target.matches('.studio-choice-trigger') || e.isComposing) return;
    const key = e.key;
    if (key === 'Tab') { closeChoice(); return; }
    if (!openChoice) {
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      e.preventDefault();
      expandChoice(e.target);
      return;
    }
    const {index, options} = openChoice;
    let next;
    if (key === 'Escape') closeChoice();
    else if (key === 'Enter' || key === ' ') chooseOption(options[index]);
    else if (key === 'ArrowDown') next = index + 1;
    else if (key === 'ArrowUp') next = index - 1;
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = options.length - 1;
    else if (key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const match = options.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(key.toLowerCase()));
      if (match >= 0) next = match;
    } else return;
    e.preventDefault();
    if (next != null) highlightChoice(next);
  });

  const rangeValue = (key, value, max) => key === 'glass' ? Math.round(value) : Math.round(value / max * 100);
  const rangeRatio = (value, min, max) => max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
  const rangeText = (key, value, max) =>
    rangeValue(key, value, max) + '%' + (key === 'blur' ? ', ' + Math.round(value) + ' пикселей' : '');
  function range(key, label, min, max, fallback) {
    const saved = Number(pref[key] ?? fallback);
    const value = Number.isFinite(saved) ? clamp(saved, min, max) : fallback;
    return '<label class="glass-range"><span class="glass-range-title">' + label + '</span>' +
      '<output class="glass-range-value" aria-hidden="true">' + rangeValue(key, value, max) + '%</output>' +
      '<span class="glass-range-track"><span class="glass-range-rail" aria-hidden="true">' +
      '<span class="glass-range-fill"></span></span>' +
      '<input data-pref="' + key + '" type="range" min="' + min + '" max="' + max + '" step="0.1" value="' + value +
      '" aria-label="' + label + '" aria-valuetext="' + rangeText(key, value, max) + '"></span></label>';
  }


  const moods = {
    personal: 'Для меня',
    energy: 'Энергия',
    calm: 'Спокойствие',
    sad: 'Грусть',
    love: 'Романтика',
    focus: 'Концентрация',
    night: 'Ночная поездка',

  };
  if (pref.mood === 'daily') pref.mood = 'personal';
  const genres = {
    energy: ['workout dance', 'energetic rock', 'phonk workout', 'dance pop hits'],
    calm: ['lofi chill', 'acoustic ambient', 'calm indie', 'chill soul'],
    sad: ['грустные песни', 'sad piano', 'sad indie', 'melancholic rap'],
    love: ['о любви', 'love songs', 'romantic r&b', 'romantic pop'],
    focus: ['lofi study', 'instrumental focus', 'ambient electronic', 'jazzhop'],
    night: ['late night r&b', 'night drive synthwave', 'chill electronic', 'night phonk'],
  };
  const save = () => store.setJson('studio-options', pref);
  const currentPlaylist = () => (S.nav.startsWith('pl_') ? findPlaylist(S.nav.slice(3)) : null);
  const meta = (t) => ({
    title: t.title,
    author: t.author || '',
    duration: t.duration || 0,
    ...(t.signals ? {signals:t.signals,source:t.source} : {}),
    ...(t.localId ? { localId: t.localId } : {}),
    ...(t.genre ? { genre: t.genre } : {}),
    ...(Array.isArray(t.tags) && t.tags.length ? { tags: t.tags.slice(0, 12) } : {}),
    ...(t.stream_url?.startsWith('https://api.audius.co/v1/tracks/') ? { stream_url: t.stream_url } : {}),
  });
  const unique = (list) => Array.from(new Map(list.map((t) => [keyOf(t), t])).values());
  const allowed = t => !blocked.has(keyOf(t)) && !blocked.has(radioId(t));
  function includeTrack(t) {
    blocked.delete(keyOf(t));
    blocked.delete(radioId(t));
    store.setJson('studio-blocked', [...blocked]);

  }
  function banTrack(t) {
    if (!t) return;
    if (!allowed(t)) {
      includeTrack(t);
      message('Трек снова доступен для волны');
    } else {
      blocked.add(radioId(t));
      const saved = store.setJson('studio-blocked', [...blocked]);

      message(saved ? 'Исключено из волны' : 'Исключено только до закрытия приложения');
      if (S.personalWaveQueue && S.track && keyOf(t) === keyOf(S.track) && !audio.paused) void playNext(false);
    }
    waveLibraryChanged();
  };
  let view = '',
    revision = 0,
    results = [],
    period = 30,
    timerEnd = 0,
    timerId,
    timerMinutes = 0,
    oldVolume;
  const settingsPage = $('settingsPage'), tools = $('settingsTools');
  const toolsFold = $('settingsToolsFold'), toolsBody = $('settingsToolsBody');
  const toolsSummary = toolsFold.querySelector('summary'), foldControl = bindSettingsFold(toolsFold);
  const expandedGroups = new Map();
  let toolsGroup = '';
  const tabBar = $('settingsTabs');
  const tabs = Array.from(tabBar.querySelectorAll('[role=tab]'));
  let activeTab = 'design';
  function selectTab(key) {
    const tab = tabs.find(item => item.dataset.settings === key);
    if (!tab) return;
    const changed = activeTab !== key;
    activeTab = key;
    for (const item of tabs) {
      item.tabIndex = item === tab ? 0 : -1;
      item.setAttribute('aria-selected', String(item === tab));
    }
    settingsPage.setAttribute('aria-labelledby', tab.id);
    settingsPage.dataset.active = key;
    $('settingsSubtitle').textContent = tab.getAttribute('aria-label');
    for (const card of settingsPage.querySelectorAll('[data-page]')) card.hidden = card.dataset.page !== key;
    settingsPage.scrollTop = 0;
    open(key);
    if (changed && S.nav === 'settings') animateUI(settingsPage,[
      {opacity:.18,translate:'18px 10px',scale:.988},
      {opacity:.86,translate:'0px 2px',scale:1,offset:.62},
      {opacity:1,translate:'0px 0px',scale:1}],500,0,'cubic-bezier(.24,.62,.22,1)');
    settingsPage.dispatchEvent(new CustomEvent('settings-page', {detail:key}));
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => selectTab(tab.dataset.settings);
    tab.onkeydown = e => {
      const keys = {ArrowRight:index+1, ArrowLeft:index-1, ArrowDown:index+1, ArrowUp:index-1, Home:0, End:tabs.length-1};
      if (!Object.hasOwn(keys, e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const next = tabs[(keys[e.key]+tabs.length)%tabs.length];
      next.focus();
      next.click();
    };
  });
  const inline = () => section.parentElement === toolsBody;
  const settingsViews = new Set([...tabs.map(t => t.dataset.settings), 'downloads']);
  function restoreDialog() {
    if (!inline()) return;
    closeChoice();
    revision++;
    view = '';
    section.replaceChildren();
    panel.insertBefore(section, status);
    tools.hidden = true;
  }
  function renderStudioContent(content) {
    section.innerHTML = content;
    for (const control of section.querySelectorAll('.glass-range input[type="range"]')) {
      const fill = control.closest('.glass-range').querySelector('.glass-range-fill');
      fill.style.transform = 'scaleX(' + rangeRatio(Number(control.value), Number(control.min), Number(control.max)) + ')';
    }
  }
  function show(name, title, content) {
    closeChoice();
    revision++;
    view = name;
    status.textContent = '';
    if (S.nav === 'settings' && settingsViews.has(name) && !panel.open) {
      tools.hidden = name === 'about' || name === 'network';
      const collapsible = name === 'design';
      if (toolsGroup !== name) {
        if (toolsGroup) expandedGroups.set(toolsGroup, foldControl.targetOpen());
        toolsGroup = name;
        foldControl.reset(!collapsible || expandedGroups.get(name) === true);
      }
      $('settingsToolsTitle').hidden = collapsible;
      $('settingsToolsTitle').textContent = title;
      toolsSummary.hidden = !collapsible;
      $('settingsToolsFoldTitle').textContent = title;
      if (!inline()) toolsBody.append(section);
      renderStudioContent(content);
      if (name === 'downloads') settingsPage.scrollTop = 0;
      animateUI(section, [{opacity:.5, translate:'0 5px'}, {opacity:1, translate:'0 0'}], 200);
      return;
    }
    restoreDialog();
    panel.dataset.view = name;
    panel.querySelector('h2').textContent = title;
    renderStudioContent(content);
    section.scrollTop = 0;
    if (!panel.open) panel.showModal();
    else animateUI(section, [{ opacity: .7, translate: '0px 4px' }, { opacity: 1, translate: '0px 0px' }], 170);
  }
  function message(text) {
    if (panel.open) status.textContent = text;
    else toast(text);
  }
  $('studioClose').onclick = () => panel.close();
  panel.onclose = () => {
    // A close event can arrive after another panel has already opened.
    if (panel.open || inline()) return;
    closeChoice();
    const closedAt = ++revision;
    view = '';
    const clear = () => { if (!inline() && !panel.open && revision === closedAt) section.replaceChildren(); };
    if (motionEnabled() && CSS.supports('transition-behavior', 'allow-discrete')) setTimeout(clear, 180);
    else clear();
  };
  panel.onkeydown = (e) => {
    e.stopPropagation();
  };
  function recentTracks() {
    const seen = new Set(), tracks = [];
    for (let i = history.length - 1; i >= 0 && tracks.length < 100; i--) {
      const t = history[i].t;
      if (!t || history[i].seconds < 10 || seen.has(keyOf(t))) continue;
      seen.add(keyOf(t));
      tracks.push(savedFiles.get(keyOf(t))?.track || t);
    }
    return tracks;
  }
  const moodCards = {
    personal: ['wave', 'По твоим лайкам и истории'],
    energy: ['next', 'Бодрый ритм для движения'],
    calm: ['disc', 'Мягкий фон без спешки'],
    sad: ['note', 'Меланхоличная подборка'],
    love: ['heart', 'Песни о любви'],
    focus: ['note', 'Музыка для учёбы и работы'],
    night: ['disc', 'Атмосфера ночной дороги'],
  };
  function dailyTrigger() {
    return '<button type="button" class="wave-daily-trigger" data-do="daily" aria-pressed="' + S.dailyMode + '">' +
      '<span class="wave-daily-icon">' + icon('shuffle') + '</span>' +
      '<span class="wave-mood-copy"><span class="wave-mood-title">Микс дня</span>' +
      '<span class="wave-mood-selection">Каждый день заново</span></span></button>';
  }
  function moodOptions() {
    const current = Object.prototype.hasOwnProperty.call(moods, pref.mood) ? pref.mood : 'personal';
    return '<div class="wave-mood-options" role="group" aria-label="Выбор настроения">' +
      Object.entries(moods).map(([mood, label]) => {
        const [glyph, description] = moodCards[mood];
        const selected = mood === current;
        return '<button type="button" class="wave-mood-option" data-do="mood-' + mood +
          '" data-wave-mood="' + mood + '" aria-pressed="' + selected + '"' +
          ' aria-labelledby="wave-mood-name-' + mood + '" aria-describedby="wave-mood-desc-' + mood + '"' +
          (selected ? ' autofocus' : '') + '><span class="wave-mood-icon">' + icon(glyph) + '</span>' +
          '<span class="wave-mood-copy"><strong id="wave-mood-name-' + mood + '">' + esc(label) + '</strong>' +
          '<span id="wave-mood-desc-' + mood + '">' + esc(description) + '</span></span>' +
          '<span class="wave-mood-mark">' + (selected ? icon('check') : '') + '</span></button>';
      }).join('') + '</div>';
  }
  function moodTrigger() {
    const mood = Object.prototype.hasOwnProperty.call(moods, pref.mood) ? pref.mood : 'personal';
    return '<button type="button" class="wave-mood-trigger" data-do="mood" data-wave-mood="' + mood +
      '" aria-pressed="' + !S.dailyMode + '" aria-haspopup="dialog" aria-controls="studio">' +
      '<span class="wave-mood-icon">' + icon('wave') + '</span>' +
      '<span class="wave-mood-copy"><span class="wave-mood-title">Настроение</span>' +
      '<span class="wave-mood-selection">' + esc(moods[mood]) + '</span></span>' + icon('chev') + '</button>';
  }
  let playlistToolbar;
  function placePlaylistControls(bar) {
    const view = $('tracksView');
    const filter = $('playlistFilterBox');
    const imports = $('deviceTrackActions');
    const active = Boolean(currentPlaylist());
    view.classList.toggle('playlist-tools-active', active);
    if (!active) {
      if (!playlistToolbar?.isConnected) return;
      playlistToolbar.before(bar, filter);
      $('audioFiles').after(imports);
      $('playlistFilterInput').placeholder = 'Трек или исполнитель';
      $('playlistFilterInput').removeAttribute('aria-label');
      playlistToolbar.remove();
      return;
    }
    if (!playlistToolbar) {
      playlistToolbar = document.createElement('div');
      playlistToolbar.id = 'playlistCommandBar';
      playlistToolbar.innerHTML =
        '<div class="playlist-command-row"><div class="playlist-command-actions" role="group" aria-label="Действия плейлиста">' +
        '<button type="button" class="playlist-add" aria-controls="deviceTrackActions" aria-expanded="false">' +
        icon('plus') + '<span>Добавить</span></button></div></div>';
      const add = playlistToolbar.querySelector('.playlist-add');
      const fold = document.createElement('div');
      fold.className = 'playlist-import-fold';
      fold.append(document.createElement('div'));
      playlistToolbar.append(fold);
      const expand = open => {
        if (open === !fold.inert) return;
        const height = fold.getBoundingClientRect().height;
        const opacity = Number(getComputedStyle(fold).opacity);
        fold.getAnimations().forEach(animation => animation.cancel());
        add.setAttribute('aria-expanded', String(open));
        fold.inert = !open;
        if (!motionEnabled() || !fold.animate) return;
        const target = open ? fold.firstElementChild.scrollHeight : 0;
        const reduced = !motionEnabled();
        const duration = reduced ? 320 : open ? 480 : 380;
        fold.animate([
          {height:height+'px', opacity, visibility:'visible'},
          {height:target+'px', opacity:open ? 1 : 0, visibility:'visible'}
        ], {duration, easing:'cubic-bezier(.33,.06,.22,1)'});
        const inner = fold.firstElementChild;
        const from = getComputedStyle(inner).transform;
        inner.getAnimations().forEach(animation => animation.cancel());
        if (!reduced) inner.animate([
          {transform:height ? from : 'translateY(-24px)'},
          {transform:open ? 'translateY(0)' : 'translateY(-24px)'}
        ], {duration, easing:'cubic-bezier(.25,.1,.25,1)'});
      };
      add.onclick = () => expand(add.getAttribute('aria-expanded') !== 'true');
      playlistToolbar.addEventListener('keydown', e => {
        if (e.key === 'Escape' && add.getAttribute('aria-expanded') === 'true') {
          e.stopPropagation();
          expand(false);
          add.focus();
        }
      });
      document.addEventListener('click', e => {
        if (playlistToolbar.isConnected && !add.contains(e.target)) expand(false);
      });
    }
    if (!playlistToolbar.isConnected) bar.before(playlistToolbar);
    const row = playlistToolbar.firstElementChild;
    row.querySelector('.playlist-add').setAttribute('aria-expanded','false');
    row.firstElementChild.append(bar);
    row.append(filter);
    const fold = playlistToolbar.lastElementChild;
    fold.getAnimations({subtree:true}).forEach(animation => animation.cancel());
    fold.inert = true;
    fold.firstElementChild.append(imports);
    $('playlistFilterInput').placeholder = 'Поиск в плейлисте';
    $('playlistFilterInput').setAttribute('aria-label', 'Поиск в плейлисте');
  }
  const characters = {mix:'Баланс',favorites:'Любимое',new:'Незнакомое',popular:'Популярное'};
  function radioChips() {
    const group = (name,label,values,selected) => '<div role="group" aria-label="'+label+'">' +
      Object.entries(values).map(([id,text]) => '<button type="button" data-do="'+name+'-'+id+
        '" aria-pressed="'+(selected===id)+'">'+text+'</button>').join('')+'</div>';
    return '<div class="radio-chips">' + group('character','Характер',characters,pref.character || 'mix') +
      group('vibe','Настроение',{personal:'Любое',energy:'Бодрое',calm:'Спокойное',sad:'Грустное',focus:'Фокус'},pref.mood || 'personal')+'</div>';
  }
  const station = $('tracksView');
  function nav() {
    updateKaraoke(false);
    if (S.nav === 'settings') selectTab(activeTab);
    else restoreDialog();
    $('btnHistory').hidden = S.nav !== 'search';
    const bar = $('studioBar');
    const active = S.nav==='wave' && !S.dailyMode;
    station.classList.toggle('radio-view',active);
    station.classList.toggle('radio-page',S.nav==='wave');
    // Release the shared toolbar before another view takes ownership.
    if (!active) window.waveScreen.mount(false);
    placePlaylistControls(bar);
    if (active) window.waveScreen.mount(true);
    bar.classList.toggle('history-menu', S.nav === 'history');
    if (S.nav === 'history') {
      bar.innerHTML = button('Слушали', 'listened', !S.historyQueries) +
        button('Запросы', 'queries', S.historyQueries);
      if (S.historyQueries ? S.recent.length : history.length) {
        const label = S.historyQueries ? 'Очистить запросы' : 'Очистить историю и статистику';
        bar.innerHTML += '<button type="button" class="history-clear" data-do="forget" aria-label="' + label + '">' + icon('trash') + '</button>';
      }
      return;
    }
    bar.innerHTML =
      S.nav === 'search'
        ? ''
        : S.nav === 'wave'
          ? (S.dailyMode ? dailyTrigger() + moodTrigger() : radioChips() + dailyTrigger())
          : button('Загрузки', 'downloads') +
            (currentPlaylist() ? '<button type="button" data-do="library">' + icon('dots') + '<span>Ещё</span></button>' : button('Ещё', 'library'));
  }
  function creditedArtists(track) {
    const author = String(track.author || '').trim();
    if (!author) return [];
    // Preserve unspaced name punctuation (AC/DC, RÜFÜS DU SOL, A$AP).
    // An ampersand alone is ambiguous: it may be part of a band's name.
    const credits = author
      .replace(/\s*\(\s*(?:feat(?:uring)?|ft)\.?\s+([^()]+)\)\s*$/iu, ', $1')
      .split(/\s+(?:feat(?:uring)?|ft)\.?\s+|\s*[,;]\s*|\s+(?:x|×|\/)\s+/iu)
      .map(value => value.trim()).filter(Boolean);
    const names = [...new Map(credits.map(name => [name.toLowerCase(), name])).values()];
    return names.length > 1 && names.length <= 3 ? names : [author];
  }
  function selectDiscoveryArtist(t, anchor, origin = anchor) {
    const names = creditedArtists(t);
    if (!names.length) return;
    if (names.length === 1) {
      ctxMenu.hidden = true;
      return artist(t, false, origin, names[0]);
    }
    pickTrackArtist(t, anchor, names, name => artist(t, false, origin, name));
  }
  function menu(parent, t, playerOnly = false) {
    if (t.author) {
      parent.append(trackMenuAction(playerOnly ? 'Перейти к артисту' : 'Артист', 'artist', () => selectDiscoveryArtist(t, ctxAnchor), true));
    }
    if (playerOnly) return;
    parent.append(trackMenuAction('Похожие', 'wave', () => {
      ctxMenu.hidden = true;
      artist(t, true, ctxAnchor);
    }, true));
  }
  function sorted(list) {
    if (!S.nav.startsWith('pl_') && S.nav !== 'liked') return list;
    return list.slice().sort((a,b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  function open(name) {
    switch (name) {
      case 'network':
      case 'about':
        show(name, '', '');
        break;
      case 'performance':
        show(name, 'Результаты поиска',
            choice('cache', 'Кэш поиска', {
              24: '24',
              8: '8',
              48: '48',
              0: 'Выкл.',
            }) +
            hint('Сколько последних результатов хранить для повторного поиска.') +
            group(button('Очистить кэш поиска', 'clearsearch')));
        break;
      case 'player':
        show(
          name,
          'Аудио и воспроизведение',
          choice('quality', 'Качество потока', {
              standard: 'Стандарт',
              low: 'Экономия',
              high: 'Максимум',
            }) +
            hint('Для потоков с несколькими вариантами. Оригиналы на устройстве остаются без изменений.') +
            choice('fade', 'Кроссфейд', {
              3: '3 с',
              1: '1 с',
              5: '5 с',
              8: '8 с',
              0: 'Выкл.',
            }) +
            choice('endless', 'Продолжать подбор', { off: 'Выкл.', on: 'Бесконечная очередь' }) +
            '<h3>Таймер сна</h3>' +
            hint(
              timerEnd
                ? 'Остановка в ' + new Date(timerEnd).toLocaleTimeString()
                : 'Громкость снижается в последние 10 секунд.',
            ) +
            group(
              ...[15, 30, 45, 60].map((n) => button(n + ' мин', 'sleep' + n, timerMinutes === n)),
              ...(timerEnd ? [button('Отменить', 'sleep0')] : []),
            ),
        );
        break;
      case 'design':
        show(
          name,
          'Вид плеера и фон',
          choice('art', 'Вид плеера', { vinyl: 'Винил', classic: 'Обложка', tape: 'Кассета' }) +
            range('glass', 'Плотность стекла', 0, 65, 8) +
            range('blur', 'Размытие', 0, 38, 26) +
            choice('pulse', 'Фон в такт музыке', { off: 'Выкл.', on: 'Вкл.' }) +
            (systemVolume ? choice('haptic', 'Тактильный отклик', { off: 'Выкл.', on: 'При касании' }) +
              group(button('Проверить отклик', 'testhaptic')) +
              hint('Нужны вибромотор и разрешённая системная тактильная обратная связь. Не все планшеты её поддерживают.') : '') +
            group(
              button('Свой фон', 'wallpaper'),
              button('Убрать фон', 'clearwall'),
              button('Сбросить стекло', 'resetglass'),
            ) + hint('Фото и GIF до 15 МБ, видео до 50 МБ. Видео повторяется без звука.'),
        );
        break;
      case 'mood':
        show(
          name,
          'Волна по настроению',
          moodOptions() +
            (blocked.size ? button('Снять исключения · ' + blocked.size, 'unblock') : ''),
        );
        break;
      case 'library': {
        const pl = currentPlaylist();
        show(
          name,
          pl?.name || (S.nav === 'playlists' ? 'Скачать медиатеку' : 'Медиатека'),
          (pl
            ? group(
                button('Обложка', 'plcover'),
                button('Убрать повторы', 'dedupe'),
                button('Поделиться', 'share'),
              )
            : '') +
            hint('Сохраните плейлисты и лайкнутые треки или перенесите их с ПК на телефон и обратно.') +
            group(button('Сохранить копию', 'export'), button('Восстановить из файла', 'restore')) +
            '<h3>Как перенести медиатеку</h3>' +
            '<ol class="library-transfer-steps">' +
              '<li>На первом устройстве нажмите «Сохранить копию».</li>' +
              '<li>Перешлите полученный файл на другое устройство.</li>' +
              '<li>Там откройте «Настройки → Медиатека», нажмите «Восстановить из файла» и выберите копию.</li>' +
            '</ol>' +
            hint('Списки объединятся. Скачанная музыка и настройки не переносятся.') +
            '<h3>Хранилище</h3>' +
            hint(
              'Музыка на устройстве · ' +
                (Array.from(savedFiles.values()).reduce((a, e) => a + e.size, 0) / 1048576).toFixed(1) +
                ' МБ',
            ) +
            group(
              ...(S.nav === 'settings' ? [] : [button('Очистить кэш', 'clearcache')]),
              ...(S.nav === 'settings' ? [button('Загрузки', 'downloads')] : []),
            ),
        );
        break;
      }
      case 'downloads':
        show(
          name,
          'Загрузки',
          group(
            ...(S.nav === 'liked' || currentPlaylist() ? [button('Скачать весь плейлист', 'batch')] : []),
            button('Отменить все', 'cancelall'),
          ) + '<div id="jobs"></div>',
        );
        renderJobs();
        break;
      case 'stats':
        stats();
        break;
      case 'history':
        switchNav('history');
        break;
    }
  }
  function style() {
    root.dataset.art = pref.art || 'vinyl';
    root.style.setProperty('--panel-alpha', (pref.glass ?? 8) / 100);
    root.style.setProperty('--panel-blur', (pref.blur ?? 26) + 'px');
    root.classList.toggle('custom-glass', pref.glass != null || pref.blur != null);
    root.classList.toggle('pulse', pref.pulse === 'on');

  }
  const isGlassRange = control => ['glass', 'blur'].includes(control.dataset?.pref);
  let glassFrame = 0;
  const glassParts = new WeakMap();
  function applyGlass() {
    root.classList.toggle('custom-glass', pref.glass != null || pref.blur != null);
    root.style.setProperty('--panel-alpha', (pref.glass ?? 8) / 100);
    root.style.setProperty('--panel-blur', (pref.blur ?? 26) + 'px');
  }
  function queueGlassApply() {
    if (glassFrame) return;
    glassFrame = requestAnimationFrame(() => {
      glassFrame = 0;
      applyGlass();
    });
  }
  section.addEventListener('keydown', e => {
    const control = e.target;
    if (!isGlassRange(control) || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!direction) return;
    e.preventDefault();
    const previous = control.value;
    // Keep a useful one-unit keyboard step while the pointer uses finer movement.
    control.stepUp(direction * 10);
    if (control.value === previous) return;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  });
  section.oninput = e => {
    const control = e.target;
    if (!isGlassRange(control)) return;
    const key = control.dataset.pref, value = control.valueAsNumber, max = Number(control.max);
    let parts = glassParts.get(control);
    if (!parts) {
      const row = control.closest('.glass-range');
      parts = { output: row.querySelector('output'), fill: row.querySelector('.glass-range-fill') };
      glassParts.set(control, parts);
    }
    parts.fill.style.transform = 'scaleX(' + rangeRatio(value, Number(control.min), max) + ')';
    const display = rangeValue(key, value, max) + '%';
    const spoken = rangeText(key, value, max);
    if (parts.output.textContent !== display) parts.output.textContent = display;
    if (control.getAttribute('aria-valuetext') !== spoken) control.setAttribute('aria-valuetext', spoken);
    pref[key] = control.value;
    // Apply the preview at most once per frame, even while the pointer is held.
    queueGlassApply();
  };
  section.addEventListener('change', e => {
    if (e.target.dataset.pref) save();
    if (isGlassRange(e.target)) queueGlassApply();
  });
  function updatePreference(key, value) {
    pref[key] = value;
    save();
    if (key === 'fade') store.setStr('opt-crossfade', String(!!Number(value)));
    if (key === 'endless' && pref.endless === 'on' && chkStop.checked) chkStop.click();
    if (key === 'cache' || key === 'quality') {
      fast.clear();
      resetStreamHints();
      if (key === 'quality') invoke('set_quality', { quality: pref.quality }).catch(() => {});
    }
    if (key === 'pulse') { startViz(); startPulse(); }
    if (['pulse','art'].includes(key)) style();
  }
  chkStop.addEventListener('change', () => {
    if (chkStop.checked) {
      pref.endless = 'off';
      save();
      if (inline() && view === 'player') open('player');
    }
  });
  pref.fade = store.str('opt-crossfade', 'true') !== 'false' ? Number(pref.fade) || 3 : 0;
  function sleep(minutes) {
    clearInterval(timerId);
    timerMinutes = minutes;
    timerEnd = minutes ? Date.now() + minutes * 60000 : 0;
    if (oldVolume != null) {
      audio.volume = oldVolume;
      oldVolume = null;
    }
    if (minutes)
      timerId = setInterval(() => {
        const left = timerEnd - Date.now();
        if (left <= 0) {
          pausePlayback();
          sleep(0);
          if ((panel.open || inline()) && view === 'player') open('player');
          return;
        }
        if (left < 10000 && !audio.paused) {
          oldVolume ??= audio.volume;
          audio.volume = (oldVolume * left) / 10000;
        }
      }, 500);
  }
  function updateKaraoke(active) {
    document.body.classList.toggle('karaoke', active);
    $('karaoke').setAttribute('aria-pressed', String(active));
    $('karaoke').textContent = active ? 'Свернуть' : 'Караоке';
    if (S.lyricsOpen) requestAnimationFrame(() => centerLyric());
  }
  $('karaoke').onclick = () => updateKaraoke(!document.body.classList.contains('karaoke'));
  async function tapHaptic() {
    try {
      if (isAndroid) {
        if (typeof window.AndroidMedia?.tapHaptic === 'function')
          return window.AndroidMedia.tapHaptic() !== false;
        return navigator.vibrate?.(22) === true;
      }
      if (isIOS) {
        if (/iPad/i.test(navigator.userAgent) || navigator.platform === 'MacIntel') return false;
        return (await invoke('ios_tap_haptic')) !== false;
      }
    } catch { /* Устройство или сборка не поддерживает функцию. */ }
    return false;
  }
  if (systemVolume) document.addEventListener('click', event => {
    const target = event.target.closest('button:not(:disabled), .track-item');
    if (pref.haptic === 'on' && event.isTrusted && event.detail > 0 && target &&
        target.dataset.do !== 'testhaptic' && (!event.pointerType || event.pointerType === 'touch')) tapHaptic();
  }, true);

  // Count actual listening time, excluding buffering, seeks and pauses.
  let stamp = 0,
    entry,
    dirty = false;
  function flush() {
    if (dirty) {
      dirty = !store.setJson('studio-history', history);
    }
  }
  function tick() {
    if (!stamp) return;
    const now = performance.now(),
      seconds = (now - stamp) / 1000;
    stamp = now;
    if (entry && seconds > 0) {
      entry.seconds += seconds;
      const before = entry.listened;
      entry.listened += seconds * (audio.playbackRate || 1);
      const meaningful = Math.min(30, Math.max(12,(entry.t.duration || 120)*.22));
      if ((before < meaningful && entry.listened >= meaningful) ||
          (before <= .8*entry.t.duration && entry.listened > .8*entry.t.duration)) radio.invalidate();
      dirty = true;
    }
  }
  function stopClock() {
    tick();
    stamp = 0;
    flush();
  }
  function onTrack() {

    stopClock();
    entry = null;
  }
  for (const name of ['waiting', 'seeking', 'pause', 'ended', 'emptied'])
    onAudio(name, stopClock);
  onAudio('ended', () => { entry = null; });
  onAudio('playing', () => {
    if (!S.track || audio.paused) return;
    if (!entry) {
      entry = { t: meta(S.track), at: Date.now(), seconds: 0, listened: 0 };
      if (Number.isFinite(audio.duration) && audio.duration>0) entry.t.duration = audio.duration;
      radio.play(S.track);
      history.push(entry);
      if (history.length > 3000) history.shift();
      dirty = true;
    }
    stamp = performance.now();
    extendQueue();
  });
  onAudio('timeupdate', () => {
    if (stamp && performance.now() - stamp >= 15000) {
      tick();
      flush();
    }
  });
  window.addEventListener('pagehide', stopClock);
  document.addEventListener('visibilitychange', () => {
    tick();
    flush();
  });
  function ranking(events, by) {
    const map = new Map();
    for (const e of events) {
      const key = by(e.t);
      if (!key) continue;
      const row = map.get(key) || { t: e.t, key, seconds: 0 };
      row.seconds += e.seconds;
      map.set(key, row);
    }
    return [...map.values()].sort((a, b) => b.seconds - a.seconds);
  }
  function stats(wrapped = false) {
    tick();
    const since = wrapped ? +new Date(new Date().getFullYear(), 0, 1) : Date.now() - period * 86400000;
    const events = history.filter((e) => e.at >= since);
    const artists = ranking(events, (t) => t.author),
      tracks = ranking(events, keyOf);
    const seconds = events.reduce((s, e) => s + e.seconds, 0);
    const time = seconds < 60 ? Math.floor(seconds) + ' сек' : Math.floor(seconds / 60).toLocaleString('ru-RU') + ' мин';
    const totals = artists.length + ' ' + plural(artists.length,'исполнитель','исполнителя','исполнителей') +
      ' · ' + tracks.length + ' ' + plural(tracks.length,'трек','трека','треков');
    show(
      'stats',
      wrapped ? 'INTERPLAY Wrapped' : 'Статистика',
      group(
        button('Неделя', 'p7', !wrapped && period === 7),
        button('Месяц', 'p30', !wrapped && period === 30),
        button('Год', 'p365', !wrapped && period === 365),
        button('Wrapped', 'wrapped', wrapped),
      ) +
        (wrapped
          ? '<canvas width="900" height="1200" role="img" aria-label="Итоги года · ' + time + ' · ' + totals + '"></canvas>' +
            button('Сохранить карточку', 'card')
          : '<div class="summary"><small>ПОСЛЕДНИЕ ' + period + ' ДН.</small><strong>' +
            time + '</strong>' + totals + '</div>') +
        '<h3>Исполнители</h3>' +
        artists
          .slice(0, 5)
          .map(
            (a, i) => '<p>' + (i + 1) + ' · ' + esc(a.key) + ' — ' + Math.round(a.seconds / 60) + ' мин</p>',
          )
          .join('') +
        '<h3>Любимые треки</h3>' +
        cards(tracks.slice(0, 10).map((e) => e.t)) +
        hint('По последним 3000 запускам на этом устройстве.') +
        button('История', 'history'),
    );
    if (wrapped) drawWrapped(section.querySelector('canvas'), time, totals, artists[0]?.key, tracks[0]?.t);
  }

  function drawWrapped(canvas, time, totals, artist, track) {
    const ctx = canvas.getContext('2d');
    const year = new Date().getFullYear();
    const bg = ctx.createLinearGradient(0, 0, 500, 1200);
    bg.addColorStop(0, '#19183e');
    bg.addColorStop(.58, '#121027');
    bg.addColorStop(1, '#080913');
    ctx.fillStyle = bg;
    ctx.fillRect(0,0,900,1200);
    const glow = ctx.createRadialGradient(690,310,40,690,310,590);
    glow.addColorStop(0,'#9855ff');
    glow.addColorStop(.53,'#5641dd88');
    glow.addColorStop(1,'#4432bb00');
    ctx.fillStyle = glow;
    ctx.fillRect(0,0,900,1200);
    // A tilted stack of iridescent grooves, drawn at export resolution.
    ctx.save();
    ctx.translate(665,338);
    ctx.rotate(-.63);
    const ink = ctx.createLinearGradient(-375,-160,300,160);
    ['#69ffe7','#7abfff','#aa83ff','#ff9adb','#ffc5ae'].forEach((c,i) => ink.addColorStop(i/4,c));
    ctx.strokeStyle = ink;
    for (let i=0;i<48;i++) {
      ctx.beginPath();
      ctx.ellipse(0, i*2-50, 365-i*5.7, 188-i*3.1, i*.013, 0, Math.PI*2);
      ctx.lineWidth = i%8 === 0 ? 5 : 2;
      ctx.stroke();
    }
    ctx.restore();
    function line(text,y,size,color='#fff',max=772,weight=750) {
      ctx.fillStyle = color;
      ctx.font = weight+' '+size+'px Arial, sans-serif';
      while (ctx.measureText(text).width > max && size > 40) {
        ctx.font = weight+' '+(--size)+'px Arial, sans-serif';
      }
      const chars = Array.from(text);
      if (ctx.measureText(text).width > max) {
        while (chars.length && ctx.measureText(chars.join('')+'…').width > max) chars.pop();
        text = chars.join('')+'…';
      }
      ctx.fillText(text,64,y);
    }
    line('I N T E R P L A Y',88,29,'#91f9ec');
    line('Wrapped',220,74);
    line(String(year),320,98);
    line(time,656,126);
    line(totals,715,35,'#c6c6e1',772,500);
    ctx.fillStyle = '#ffffff30';
    ctx.fillRect(64,775,772,2);
    line('ИСПОЛНИТЕЛЬ ГОДА',853,29,'#91f9ec');
    line(artist || '—',932,64);
    line('ТРЕК ГОДА',1021,29,'#c1a8ff');
    line(track?.title || '—',1090,56);
    line(track?.author || '',1144,32,'#c6c6e1',772,500);
  }
  function cards(list) {
    results = list;
    return list.length
      ? list
          .map(
            (t, i) =>
              '<button class="song" data-do="play' +
              i +
              '">' + icon('play') + '<span><b>' +
              esc(t.title) +
              '</b><small>' +
              esc(t.author) +
              '</small></span></button>',
          )
          .join('')
      : hint('Пока нет треков');
  }
  const skips = store.json('wave-skips', []);
  const radio = createRadioEngine({
    id:radioId, artist:waveArtistName, genres:waveGenres, history, skips,
    liked:()=>S.liked, library:()=>unique([...S.liked,...S.playlists.flatMap(p=>p.tracks)])
  });
  const recent = new Set();
  const skipped = new Set();
  function skipTrack(t) {
    radio.invalidate();
    skipped.add(keyOf(t));
    skips.push({key:keyOf(t), artist:t.author, at:Date.now()});
    if (skips.length>80) skips.shift();
    store.setJson('wave-skips',skips);
  }
  function wavePenalty(key) {
    return skipped.has(key) ? 9 : recent.has(key) ? 3 : 0;
  }
  function waveQueries(artists, moodOverride) {
    const now = Date.now(), dayMs = 86400000;
    const scores = new Map(), names = new Map();
    function add(name, weight) {
      const artist = (name || '').split(',')[0].trim();
      if (!artist) return;
      const key = artist.toLowerCase();
      names.set(key,artist);
      scores.set(key,(scores.get(key)||0)+weight);
    }
    recent.clear();
    skipped.clear();
    artists.forEach(a=>add(a,1));
    S.liked.forEach(t=>add(t.author,3));
    for (const e of history.slice(-120)) {
      if (e.seconds < 10) continue;
      const age = Math.max(0,now-e.at);
      add(e.t.author,Math.min(4,e.seconds/30)*Math.exp(-age/(14*dayMs)));
      if (age < 6*3600000) recent.add(keyOf(e.t));
    }
    for (const e of skips) {
      if (now-e.at > 7*dayMs) continue;
      add(e.artist,-.8);
      skipped.add(e.key);
    }
    const mood = moodOverride || pref.mood || 'personal';
    if (genres[mood]) return genres[mood];
    const pool = [...scores.keys()].filter(k=>scores.get(k)>0)
      .sort((a,b)=>scores.get(b)-scores.get(a)).map(k=>names.get(k));
    if (!pool.length) return skips.length ? ['русский поп','русский рэп','pop hits'] : null;
    if (pool.length>3)
      pool[2]=pool[2+Math.floor(Math.random()*(pool.length-2))];
    return pool.slice(0,3);
  }
  let pendingMix;
  function playableRecommendations(tracks) {
    return tracks.map(playableVersion).filter(t=>t && availableForWave(t) &&
      (savedFiles.has(keyOf(t)) || (waveFailures.get(keyOf(t)) || 0)<=Date.now()));
  }
  function mixTracks(tracks) {
    return filterQualityTracks(playableRecommendations(tracks),radioId);
  }
  function dailyEligible(track,plan) {
    return !!track && strictWaveCandidate(track,plan);
  }
  async function buildMix(today,plan) {
    if (!plan.artists.size) return [];
    const familiar=mixTracks(plan.seedTracks).filter(t=>dailyEligible(t,plan));
    let fresh=mixTracks(S.wave).filter(t=>strictWaveCandidate(t,plan) && !isWaveOwned(t) && !radio.heard(t));
    extendCatalogPeers(plan,S.wave);
    const queries=[...plan.queries,...plan.peerQueries,...plan.reserve].slice(0,12);
    for (let i=0;i<queries.length && fresh.length<18;i+=2) {
      const batches=await Promise.all(queries.slice(i,i+2).map(q=>strictCatalogFetch(null,q,{...plan,discover:true})));
      if (pendingMix?.date!==today || pendingMix?.scope!==plan.scope) return [];
      const peers=extendCatalogPeers(plan,batches.flat());
      queries.splice(i+2,0,...peers);
      fresh=mixTracks([...fresh,...batches.flat()]).filter(t=>strictWaveCandidate(t,plan) && !isWaveOwned(t) && !radio.heard(t));
    }
    const list=[], seen=new Set();
    const take=pool=>{
      pool.sort((a,b)=>list.slice(-5).filter(x=>waveArtistName(x.author)===waveArtistName(a.author)).length-
        list.slice(-5).filter(x=>waveArtistName(x.author)===waveArtistName(b.author)).length || PopularityScorer.score(b)-PopularityScorer.score(a));
      while(pool.length) { const t=pool.shift(), id=radioId(t); if(seen.has(id))continue; seen.add(id);list.push(t);return true; }
      return false;
    };
    while(list.length<25 && (fresh.length||familiar.length)) {
      const preferred=list.length%4===3 ? familiar : fresh;
      if(!take(preferred) && !take(preferred===fresh?familiar:fresh)) break;
    }
    if (pendingMix?.date===today && pendingMix.scope===plan.scope)
      store.setJson('studio-daily',{catalog:RecommendationPolicy.version,date:today,scope:plan.scope,list});
    return list;
  }
  async function mix() {
    if (!libraryLoaded) await libraryReady;
    if (!S.dailyMode) return;
    const today=day(), plan=wavePlan('personal'), saved=store.json('studio-daily',null);
    if(saved?.catalog===RecommendationPolicy.version && saved.date===today && saved.scope===plan.scope && Array.isArray(saved.list)) extendCatalogPeers(plan,saved.list);
    let list=saved?.catalog===RecommendationPolicy.version && saved.date===today && saved.scope===plan.scope && Array.isArray(saved.list)
      ? playableRecommendations(saved.list).filter(t=>dailyEligible(t,plan)) : [];
    if (!plan.artists.size) { S.daily=[];renderList();return; }
    if (musicOffline() && !await checkMusicRoute()) {
      // Saved-file identities alone do not prove an authorized recommendation source.
      list=[];
    } else if (list.length<18) {
      S.daily=[];setLoading('Собираем микс…');
      if (pendingMix?.date!==today || pendingMix?.scope!==plan.scope) pendingMix={date:today,scope:plan.scope,request:buildMix(today,plan)};
      const job=pendingMix;
      list=await job.request.catch(()=>[]);
      if (pendingMix!==job) return;
      pendingMix=null;
    }
    if (!S.dailyMode) return;
    S.daily=list.filter(t=>dailyEligible(t,plan));renderList();if (S.daily[0]) warmStream(S.daily[0]);
  }
  let extending = null;
  async function extendQueue() {
    if (
      extending === S.queue ||
      S.personalWaveQueue ||
      pref.endless !== 'on' ||
      chkStop.checked ||
      S.qi < S.queue.length - 3 ||
      musicOffline() ||
      !S.track
    )
      return;
    const queue = S.queue, seed = S.track, seen = new Set(queue.map(radioId));
    extending = queue;
    try {
      const names = [...new Set([...radioCredits(seed),...waveGenres(seed),
        ...(waveQueries([seed.author]) || []),...waveDiscoverySeeds])].slice(0,8);
      let fresh=[];
      for (let i=0;i<names.length && fresh.length<12;i+=2) {
        const batch=await Promise.all(names.slice(i,i+2).map(q=>radioFetch(null,q,()=>{})));
        if (S.queue!==queue || pref.endless!=='on' || chkStop.checked) return;
        fresh=mixTracks([...fresh,...batch.flat()]).filter(t=>!seen.has(radioId(t)) && !radio.heard(t));
        if (fresh.length && S.qi===queue.length-1) break;
      }
      if (fresh.length) {
        const authors=new Set(radioCredits(seed).map(discoveryText)), styles=waveGenres(seed);
        const score=t=>PopularityScorer.score(t)+
          (radioCredits(t).some(a=>authors.has(discoveryText(a))) ? 5 : 0)+
          (waveGenres(t).some(g=>styles.includes(g)) ? 3 : 0);
        fresh.sort((a,b)=>score(b)-score(a));
        S.queue=queue.concat(fresh.slice(0,12));
      }
    } finally {
      if (extending===queue) extending = null;
    }
  }
  const discover = $('discoveryView'), discoverList = $('discoveryTracks');
  let discovery = null;

  function closeDiscovery(restore = true) {
    if (!discovery) return false;
    const origin = discovery.anchor;
    discovery = null;
    if (restore) {
      showView(viewNameForNav(S.nav));
      if (origin?.isConnected && origin.getClientRects().length) origin.focus({ preventScroll: true });
    }
    return true;
  }
  function markDiscoveryTrack(likes = false) {
    if (!discovery || discover.hidden) return;
    const current = S.track ? keyOf(S.track) : '';
    const rows = discoverList.children;
    for (let i=0; i<rows.length; i++) {
      const node = rows[i], t = discovery.items[i];
      if (!t) continue;
      if (likes) node.querySelector('[data-act="like"]')?.classList.toggle('liked', isLiked(t));
      else {
        const active = current === keyOf(t);
        node.classList.toggle('active', active);
        node.classList.toggle('is-playing', active && !audio.paused);
      }
    }
  }
  function discoveryStatus(text) {
    $('discoveryStatus').textContent = text;
    $('discoveryStatus').hidden = !text;
  }
  function renderDiscovery(state, tracks, albums) {
    const previous = state.items;
    const sameRows = previous.length === tracks.length && discoverList.children.length === tracks.length &&
      tracks.every((track,i) => track === previous[i]);
    state.items = tracks;
    const title = state.similar ? 'Похожие треки' : 'Треки артиста';
    if (state.similar) {
      const tags = [...discoveryTags(state.track,true)].slice(0,2);
      $('discoveryTracksTitle').textContent = tags.length ? tags.join(' · ') : 'В подборке';
    } else $('discoveryTracksTitle').textContent = title;
    $('discoveryCount').textContent = tracks.length ? tracks.length + ' ' + plural(tracks.length, 'трек', 'трека', 'треков') : '';
    $('discoveryPlay').hidden = !tracks.length;
    const current = S.track ? keyOf(S.track) : '';
    if (!sameRows) {
      // The final catalogue response may update the list after its first
      // preview. Preserve the active keyboard target if its track survives.
      const focused = document.activeElement?.closest?.('.track-item');
      const focusedTrack = focused && discoverList.contains(focused) ? previous[Number(focused.dataset.idx)] : null;
      const focusedAction = focusedTrack ? document.activeElement?.dataset.act : null;
      discoverList.innerHTML = tracks.map((track, i) => rowHtml(track, i, current, state.similar)).join('');
      for (const row of discoverList.children) row.tabIndex = 0;
      if (focusedTrack) {
        const index = tracks.findIndex(track => keyOf(track) === keyOf(focusedTrack));
        const row = discoverList.children[index];
        const control = focusedAction && [...(row?.querySelectorAll('[data-act]') || [])].find(b => b.dataset.act === focusedAction);
        (control || row)?.focus({preventScroll:true});
      }
    } else {
      markDiscoveryTrack();
      markDiscoveryTrack(true);
    }
    const titles = Array.isArray(albums) ? [...new Set(albums.filter(a => typeof a === 'string' && a.trim()))] : [];
    $('discoveryAlbums').hidden = !titles.length || state.similar;
    if (!state.albumTitles || state.albumTitles.length !== titles.length ||
        titles.some((title,i) => title !== state.albumTitles[i])) {
      state.albumTitles = titles;
      $('discoveryAlbumList').replaceChildren(...titles.map((title) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'discovery-album';
        b.dataset.albumTitle = title;
        b.innerHTML = icon('disc') + '<span></span>' + icon('chev');
        b.querySelector('span').textContent = title;
        b.onclick = () => search(state.artistName + ' ' + title);
        return b;
      }));
    }
    discoveryStatus(tracks.length ? '' : musicOffline() ? 'Нет сети. Подключитесь, чтобы загрузить треки.' :
      state.similar ? 'Похожие треки пока не нашлись.' : 'Треки артиста пока не нашлись.');
    if (!sameRows) revealItems(Array.from(discoverList.children).slice(0, 9));
  }

  function discoveryText(value) {
    return queryKey(String(value || '').normalize('NFKC')).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  const uploadLabel = /\b(?:re[\s-]?upload(?:ed)?|prod(?:uced)?(?:\s+by)?|audio|official(?:\s+audio)?|lyrics?|visuali[sz]er|explicit|remaster(?:ed)?|original(?:\s+mix)?|sped\s+up|slowed|reverb|nightcore|edit|version)\b|перезалив|перезагрузка/iu;
  function discoveryTitle(track, creditNames) {
    const raw = String(track.title || '')
      .replace(/[\[(（]([^\])）]+)[\])）]/gu, (part, contents) => uploadLabel.test(contents) ? '' : part)
      .replace(/\s+(?:[-–—|]\s*)?(?:prod(?:uced)?\.?(?:\s+by)?\s+|re[\s-]?upload(?:ed)?\b|перезалив\b).*$/iu, '');
    const credits = new Set([...creditNames, ...creditedArtists(track).map(discoveryText)].filter(Boolean));
    const segments = raw.split(/\s+[-–—|]\s+|\s*:\s*/u);
    while (segments.length > 1 && (credits.has(discoveryText(segments[0])) || uploadLabel.test(segments[0]))) segments.shift();
    while (segments.length > 1 && (credits.has(discoveryText(segments.at(-1))) || uploadLabel.test(segments.at(-1)))) segments.pop();
    const title = discoveryText(segments.join(' '));
    return {title, segments:segments.map(discoveryText).filter(Boolean)};
  }
  function nearbyLength(a, b) {
    const x = Number(a.duration), y = Number(b.duration);
    return x > 0 && y > 0 && Math.abs(x - y) <= Math.min(7, Math.max(3, x * .025));
  }
  function sameDiscoveryTitle(a, aTitle, b, bTitle) {
    if (!aTitle.title || !bTitle.title) return false;
    if (aTitle.title === bTitle.title) return true;
    return nearbyLength(a, b) && [aTitle.title, ...aTitle.segments].some(part =>
      part.length >= 5 && [bTitle.title, ...bTitle.segments].includes(part));
  }
  function discoveryTags(track, broad = false) {
    const labels = /^(?:music|audio|unknown|song|track|new|new music|original|viral|soundcloud|other|misc|world|beats|instrumental)$/u;
    const wide = /^(?:hip hop|pop|electronic|rock|alternative)$/u;
    const names = new Set(creditedArtists(track).map(discoveryText));
    const title = discoveryText(track.title);
    return new Set([track.tags, track.genre, track.genres].flat()
      .flatMap(value => typeof value === 'string' ? value.split(/[,;]+/u) : [])
      .map(value => discoveryText(value).replace(/^(?:hip hop(?: and| n)? rap|rap)$/u, 'hip hop'))
      .filter(tag => tag.length >= 3 && tag.length <= 48 && !/^\d+$/u.test(tag) && !labels.test(tag) &&
        (broad || !wide.test(tag)) && !names.has(tag) && tag !== title));
  }
  function seedDiscoveryMatches(seed, item) {
    const authors = new Set(creditedArtists(seed).map(discoveryText).filter(Boolean));
    return creditedArtists(item).some(a => authors.has(discoveryText(a))) &&
      sameDiscoveryTitle(seed, discoveryTitle(seed, authors), item, discoveryTitle(item, authors)) &&
      (!(seed.duration && item.duration) || Math.abs(seed.duration - item.duration) <= 12);
  }
  function radioCredits(t) {
    const names=creditedArtists(t);
    const duo=t.title?.match(/^(.{1,75}?)\s+[-–—]\s+/u)?.[1]?.split(/\s+(?:&|x|×)\s+/iu);
    if (duo?.length===2 && duo.some(a=>discoveryText(a)===discoveryText(t.author))) names.push(...duo);
    const feat=t.title?.match(/(?:^|[\s([])(?:feat(?:uring)?|ft)\.?\s+([^()[\]]{1,55})/iu);
    if (feat) names.push(...feat[1].split(/\s*[,;&]\s*/u));
    return [...new Set(names.map(s=>s.trim()).filter(Boolean))];
  }
  function relatedDiscovery(t, list, local, plan) {
    const seedArtists=new Set(RecommendationPolicy.credits(t.author).map(discoveryText));
    const seedTitle=discoveryTitle(t,seedArtists);
    const pool=mixTracks([...list,...local]).filter(item=>strictWaveCandidate(item,plan));
    const chosen=[];
    const counts=new Map();
    const remainder=pool.slice();
    while(remainder.length) {
      remainder.sort((a,b)=>(counts.get(waveArtistName(a.author))||0)-(counts.get(waveArtistName(b.author))||0)||PopularityScorer.score(b)-PopularityScorer.score(a));
      const item=remainder.shift();
      const title=discoveryTitle(item,seedArtists);
      if(keyOf(item)===keyOf(t) || sameDiscoveryTitle(t,seedTitle,item,title) ||
        chosen.some(old=>sameDiscoveryTitle(old,discoveryTitle(old,seedArtists),item,title))) continue;
      chosen.push(item);const who=waveArtistName(item.author);counts.set(who,(counts.get(who)||0)+1);if(chosen.length>=48)break;
    }
    return chosen;
  }

  async function artist(t, similar, anchor = discovery?.anchor, name = t?.author) {
    if (!t || (!t.author && !similar) || (!t.title && !t.author)) return;
    if (S.lyricsOpen) toggleLyrics(false);
    document.dispatchEvent(new Event('interplay-close-player'));
    if (panel.open) panel.close();
    if (!discovery) pushBackLayer('discovery');
    const state = discovery = { track:t, similar, anchor, artistName:name, items:[] };

    discover.dataset.mode = similar ? 'similar' : 'artist';
    for (const b of discover.querySelectorAll('[data-discovery-mode]')) {
      b.setAttribute('aria-pressed', String((b.dataset.discoveryMode === 'similar') === similar));
      b.disabled = b.dataset.discoveryMode === 'artist' && !t.author;
    }
    $('discoveryKicker').innerHTML = icon(similar ? 'wave' : 'artist') + (similar ? 'Подборка' : 'Исполнитель');
    $('discoveryTitle').textContent = similar ? 'Похожие треки' : name;
    $('discoveryDetail').textContent = similar ? [t.title, t.author].filter(Boolean).join(' · ') : 'Треки и релизы';
    const art = $('discoveryArt');
    art.innerHTML = icon(similar ? 'wave' : 'artist');
    if (t.cover) {
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.onerror = () => img.remove();
      img.src = t.cover;
      art.append(img);
    }
    $('discoveryPlay').hidden = true;
    $('discoveryAlbums').hidden = true;
    $('discoveryCount').textContent = '';
    $('discoveryTracksTitle').textContent = similar ? 'Похожие треки' : 'Треки артиста';
    discoverList.innerHTML = '<li class="skel" aria-hidden="true"><i></i><i></i><div><i></i><i></i></div></li>'.repeat(3);
    discoverList.setAttribute('aria-busy', 'true');
    discoveryStatus(similar ? 'Подбираем треки…' : 'Ищем треки и альбомы…');
    showView('discovery');
    $('discoveryScroll').scrollTop = 0;
    $('discoveryTitle').focus({ preventScroll: true });
    animateUI(discover.querySelector('.discovery-hero'), [{opacity:.45, translate:'0 7px'}, {opacity:1, translate:'0 0'}], 240);

    const local = [...S.wave, ...S.liked, ...S.playlists.flatMap(pl => pl.tracks)];
    const chosenArtist = queryKey(name || '');
    const sameArtist = item => creditedArtists(item).some(credit => queryKey(credit) === chosenArtist);
    const exceptions=recommendationExceptions();
    const names=similar ? strictPlanArtists([t.author],exceptions) : [];
    const originalArtists=new Set(names.map(RecommendationPolicy.key));
    const recommendationPlan={artists:new Set(originalArtists),exceptions,excludeIds:new Set([radioId(t)])};
    const batches = new Map();
    const results = () => {
      const list = [...batches.values()].flat();
      return similar ? relatedDiscovery(t,list,local,recommendationPlan) :
        unique([...list, ...local]).filter(sameArtist);
    };
    const preview = () => {
      if (state !== discovery || state.items.length) return;
      const tracks = results();
      if (tracks.length) renderDiscovery(state, tracks, []);
    };
    const query = async value => {
      if (state !== discovery || !value || batches.has(value)) return;
      batches.set(value, []);
      const update = tracks => { if (state !== discovery) return; batches.set(value, tracks); preview(); };
      update(similar ? await strictCatalogFetch(null,value,recommendationPlan,update) :
        await catalogSearch(value,true,update,false).catch(()=>batches.get(value) || []));
    };
    let albums = [];
    preview();
    if (similar) {
      // Query only credited artists and require a verified catalog/stream identity.
      // Never promote searches based on generic title words or broad genre tags.
      await Promise.all(names.slice(0,3).map(query));
      if (state !== discovery) return;
      const neighbors=[...new Set([...batches.values()].flat().flatMap(item=>RecommendationPolicy.catalogPeers(item,originalArtists,exceptions)))].slice(0,2);
      for (const neighbor of neighbors) recommendationPlan.artists.add(RecommendationPolicy.key(neighbor));
      await Promise.all(neighbors.map(query));
    } else {
      [, albums] = await Promise.all([query(name), invoke('artist_albums', { artist: name }).catch(() => [])]);
    }
    if (state !== discovery) return;
    discoverList.setAttribute('aria-busy', 'false');
    const items = results();
    if (albums.length || !items.length || items.length !== state.items.length ||
        items.some((track, i) => keyOf(track) !== keyOf(state.items[i]))) renderDiscovery(state, items, albums);
  }
  $('discoveryBack').onclick = () => closeDiscovery();
  $('discoveryPlay').onclick = () => { if (discovery?.items.length) playFrom(discovery.items, 0, discovery.similar); };
  discover.querySelectorAll('[data-discovery-mode]').forEach(b => {
    b.onclick = () => {
      const similar = b.dataset.discoveryMode === 'similar';
      if (!discovery || discovery.similar === similar) return;
      if (similar) artist(discovery.track, true, discovery.anchor);
      else selectDiscoveryArtist(discovery.track, b, discovery.anchor);
    };
  });
  bindListTap($('discoveryAlbumList'), target => {
    const album = target.closest('.discovery-album');
    const state = discovery;
    if (!album || !state) return null;
    const query = state.artistName + ' ' + album.dataset.albumTitle;
    return () => { if (state === discovery) search(query); };
  });
  bindListTap(discoverList, target => {
    const row = target.closest('.track-item'), state = discovery;
    if (!row || !state || target.closest('[data-act]')) return null;
    const track = state.items[Number(row.dataset.idx)];
    if (!track) return null;
    return () => {
      if (state !== discovery) return;
      let index = state.items.indexOf(track);
      if (index < 0) index = state.items.findIndex(t => keyOf(t) === keyOf(track) && t.duration === track.duration);
      if (index >= 0) selectTrack(state.items, index, state.similar);
    };
  });
  discoverList.addEventListener('click', event => {
    const row = event.target.closest('.track-item');
    const index = Number(row?.dataset.idx);
    const track = discovery?.items[index];
    if (!track) return;
    const action = event.target.closest('[data-act]');
    if (action) {
      event.stopPropagation();
      if (action.dataset.act === 'like') toggleLike(track);
      else openTrackMenu(track, action);
      return;
    }
    selectTrack(discovery.items, index, discovery.similar);
  });
  discoverList.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !event.target.matches('.track-item')) return;
    event.preventDefault();
    event.target.click();
  });
  discoverList.addEventListener('error', event => {
    if (event.target.tagName === 'IMG' && event.target.parentElement) event.target.parentElement.innerHTML = icon('note');
  }, true);
  function search(q) {
    panel.close();
    switchNav('search');
    el.search.value = q;
    runSearch(q);
  }
  function suggest(q, list) {
    if (S.nav !== 'search' || q !== el.search.value.trim()) return;
    nav();
    if (q.length < 3) return;
    const en = "qwertyuiop[]asdfghjkl;'zxcvbnm,.",
      ru = 'йцукенгшщзхъфывапролджэячсмитьбю';
    const [from, to] = /[а-я]/i.test(q) ? [ru, en] : [en, ru];
    const typed = q.toLowerCase(),
      swap = [...typed].map((c) => to[from.indexOf(c)] || c).join('');
    const known = [
      ...S.recent,
      ...S.liked.flatMap((t) => [t.title, t.author]),
      ...history.slice(-80).flatMap((e) => [e.t.title, e.t.author]),
      ...list.flatMap((t) => [t.author, t.title]),
    ].filter(Boolean);
    const match =
      known.find((w) => w.toLowerCase() === swap) ||
      known.find((w) => typo(typed, w.toLowerCase())) ||
      (!list.length ? swap : '');
    if (!match || match.toLowerCase() === typed) return;
    const b = document.createElement('button');
    b.textContent = 'Возможно, ' + match + '?';
    b.onclick = () => search(match);
    $('studioBar').prepend(b);
  }
  function typo(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length)
      return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(a.length < b.length));
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
    );
  }
  const jobs = new Map();
  let running = 0,
    jobId = 0;
  function renderJobs() {
    const box = $('jobs');
    if (!box) return;
    const previous = new Map(Array.from(box.querySelectorAll('.job'), row => [row.id, row.dataset.state]));
    const all = [...jobs.values()],
      done = all.filter((j) => j.done).length;
    box.innerHTML =
      hint(
        all.length ? 'Обработано ' + done + ' из ' + all.length : 'Очередь пуста. Добавьте трек из меню «…».',
      ) +
      all
        .reverse()
        .map(
          (j) =>
            '<div class="job" id="job-' + j.id + '" data-state="' + (j.done ? 'done' : j.started ? 'running' : 'queued') + '"><span>' +
            esc(j.track.title) +
            '<small>' +
            esc(j.state) +
            '</small>' + (j.started && !j.done && !j.cancelled
              ? '<progress aria-label="Загрузка" max="100"' + (j.percent == null ? '' : ' value="' + j.percent + '"') + '></progress>' : '') + '</span>' +
            (!j.done && !j.locked ? button('Отменить', 'cancel' + j.id) : '') +
            '</div>',
        )
        .join('');
    revealItems(Array.from(box.querySelectorAll('.job')).filter(row => previous.get(row.id) !== row.dataset.state));
  }
  function enqueue(t) {
    if (t.localId || savedFiles.has(keyOf(t))) return;
    if (jobs.size >= 100)
      for (const [id, item] of jobs)
        if (item.done) {
          jobs.delete(id);
          break;
        }
    const prev = jobs.get(keyOf(t));
    if (prev && !prev.done) return prev.promise;
    const j = { id: ++jobId, track: t, state: 'В очереди' };
    j.promise = new Promise((resolve) => (j.finish = resolve));
    jobs.set(keyOf(t), j);
    pump();
    return j.promise;
  }
  function pump() {
    for (const j of jobs.values()) {
      if (running >= 2) break;
      if (j.done || j.started) continue;
      j.started = true;
      running++;
      j.state = 'Загрузка…';
      renderJobs();
      downloadTrack(j.track, j)
        .catch((e) => {
          j.error = String(e);
        })
        .finally(() => {
          running--;
          j.done = true;
          j.state = savedFiles.has(keyOf(j.track))
            ? 'Сохранено'
            : j.cancelled
              ? 'Отменено'
              : j.error || 'Ошибка загрузки';
          j.finish();
          pump();
          renderJobs();
        });
    }
  }
  function cancel(j) {
    if (j.locked || j.done) return;
    j.cancelled = true;
    j.state = 'Отменено';
    if (!j.started) {
      j.done = true;
      j.finish();
    }
    if (j.job) invoke('offline_cancel', { job: j.job }).catch(() => {});
  }
  function progress(j) {
    if (!window.__TAURI__.core.Channel) return;
    const ch = new window.__TAURI__.core.Channel();
    ch.onmessage = ([n, total]) => {
      if (!j || j.done || j.cancelled) return;
      j.received = n;
      j.state = total ? Math.round((n / total) * 100) + '%' : (n / 1048576).toFixed(1) + ' МБ';
      j.percent = total ? Math.max(0, Math.min(100, Math.round(n / total * 100))) : null;
      const row = $('job-' + j.id);
      const meter = row?.querySelector('progress');
      if (meter && j.percent != null) meter.value = j.percent;
      const label = row?.querySelector('small');
      if (label && label.textContent !== j.state) label.textContent = j.state;
    };
    return ch;
  }
  function selectFile(accept, callback) {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    const id = revision;
    i.onchange = async () => {
      if (i.files[0] && (panel.open || inline()) && id === revision)
        try {
          await callback(i.files[0]);
        } catch (e) {
          message(e.message || String(e));
        }
    };
    i.click();
  }
  // Keep the original animation outside the small preferences store.
  let wallUrl, wallVideo, wallKind, wallVersion = 0;
  let still = store.str('studio-wall', '');
  function wallStore(action, value) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('interplay-wallpaper', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('background');
      open.onerror = () => reject(Error('Хранилище фона недоступно'));
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('background', action === 'get' ? 'readonly' : 'readwrite');
        const table = tx.objectStore('background');
        const request = action === 'put' ? table.put(value, 'wall') : table[action]('wall');
        tx.oncomplete = () => { db.close(); resolve(request.result); };
        tx.onabort = () => { db.close(); reject(Error('Не удалось сохранить фон. Проверьте свободное место.')); };
      };
    });
  }
  function syncWallpaper() {
    const active = motionEnabled();
    const src = active && wallKind === 'gif' ? wallUrl : still;
    root.style.setProperty('--wall', src ? 'url("' + src + '")' : 'none');
    if (!wallVideo) return;
    if (active && !wallVideo.paused && !wallVideo.hidden) {
      root.style.setProperty('--wall', 'none');
      return;
    }
    if (!active) {
      wallVideo.pause();
      wallVideo.hidden = true;
    } else {
      wallVideo.play().catch(() => {});
    }
  }
  function applyWallpaper(record) {
    if (wallVideo) {
      wallVideo.pause();
      wallVideo.remove();
      wallVideo.removeAttribute('src');
      wallVideo.load();
      wallVideo = null;
    }
    if (wallUrl) URL.revokeObjectURL(wallUrl);
    wallKind = record?.kind;
    still = record?.still || '';
    const blob = record?.bytes ? new Blob([record.bytes], {type:record.mime}) : record?.blob;
    wallUrl = blob ? URL.createObjectURL(blob) : null;
    if (wallKind === 'video') {
      const video = document.createElement('video');
      video.muted = video.defaultMuted = video.loop = video.playsInline = true;
      video.className = 'wall-video';
      video.hidden = true;
      video.disablePictureInPicture = true;
      video.onplaying = () => {
        if (wallVideo !== video || !motionEnabled()) return;
        video.hidden = false;
        root.style.setProperty('--wall', 'none');
      };
      video.src = wallUrl;
      ambient.append(video);
      wallVideo = video;
    }
    syncWallpaper();
  }
  async function setWallpaper(file) {
    const video = file.type.startsWith('video/') || /[.](mp4|mov|webm|m4v)$/i.test(file.name);
    const gif = file.type === 'image/gif' || /[.]gif$/i.test(file.name);
    const limit = video ? 50 : 15;
    if (file.size > limit * 1048576) throw Error('Максимальный размер файла — ' + limit + ' МБ');
    const version = ++wallVersion;
    const url = URL.createObjectURL(file);
    const media = video ? document.createElement('video') : new Image();
    try {
      if (video) {
        media.muted = media.playsInline = true;
        media.preload = 'auto';
        await new Promise((resolve, reject) => {
          const fail = () => reject(Error('Не удалось открыть видео. Попробуйте MP4 с H.264.'));
          const timeout = setTimeout(fail, 15000);
          media.onloadeddata = () => { clearTimeout(timeout); resolve(); };
          media.onerror = () => { clearTimeout(timeout); fail(); };
          media.src = url;
        });
      } else {
        media.src = url;
        await media.decode();
      }
      const w = video ? media.videoWidth : media.naturalWidth;
      const h = video ? media.videoHeight : media.naturalHeight;
      const scale = Math.min(1, 1440 / Math.max(w,h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,w*scale);
      canvas.height = Math.max(1,h*scale);
      canvas.getContext('2d').drawImage(media,0,0,canvas.width,canvas.height);
      const record = {kind:video ? 'video' : gif ? 'gif' : 'photo',
        still:canvas.toDataURL('image/jpeg',0.82), blob:video || gif ? file.slice(0,file.size,gif ? 'image/gif' : file.type || 'video/mp4') : null};
      if (version !== wallVersion) return;
      try {
        await wallStore('put',record);
      } catch (error) {
        // Some WebKit stores cannot persist Blob values directly.
        if (!record.blob || version !== wallVersion) throw error;
        record.mime = record.blob.type;
        record.bytes = await record.blob.arrayBuffer();
        delete record.blob;
        if (version !== wallVersion) return;
        await wallStore('put',record);
      }
      if (version !== wallVersion) return;
      localStorage.removeItem('studio-wall');
      applyWallpaper(record);
      message('Фон сохранён');
    } finally {
      if (video) { media.onloadeddata = media.onerror = null; media.removeAttribute('src'); media.load(); }
      URL.revokeObjectURL(url);
    }
  }
  async function clearWallpaper() {
    const version = ++wallVersion;
    await wallStore('delete');
    if (version !== wallVersion) return;
    localStorage.removeItem('studio-wall');
    applyWallpaper(null);
    message('Фон убран');
  }
  async function image(file, pl) {
    if (file.size > 15 * 1048576) throw Error('Максимальный размер изображения — 15 МБ');
    const img = new Image(),
      url = URL.createObjectURL(file);
    img.src = url;
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(url);
    }
    const c = document.createElement('canvas'),
      s = Math.min(1, (pl ? 384 : 1440) / Math.max(img.width, img.height));
    c.width = Math.max(1, img.width * s);
    c.height = Math.max(1, img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL('image/jpeg', 0.76);
    if (pl) {
      const old = pl.cover;
      pl.cover = data;
      if (!savePlaylists()) {
        pl.cover = old;
        throw Error('Нет места для обложки');
      }
      if (currentPlaylist() === pl) switchNav(S.nav, true);
    }
    message('Изображение сохранено');
  }
  async function deliver(blob, name) {
    const file = new File([blob], name, { type: blob.type });
    const sharing = name === 'INTERPLAY-playlist.json' || isIOS;
    if (sharing && navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] });
    if (window.AndroidMedia?.saveStudioFile) {
      const data = await base64(blob);
      window.AndroidMedia.saveStudioFile(name, data);
      return;
    }
    if (isWindows && window.__TAURI__?.core?.invoke) {
      const path = await invoke('export_studio', { name, data: await base64(blob) });
      message('Сохранено в ' + path);
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  function base64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  function portableCover(value) {
    if (typeof value !== 'string') return null;
    if (/^data:image\/(?:jpeg|png|webp);base64,[\w+/=]+$/.test(value)) return value;
    if (value.length > 4096) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
      return /(^|\.)(sndcdn\.com|mzstatic\.com|scdn\.co|avatars(?:\.mds)?\.yandex\.(net|ru)|hitmotop\.com|statcore\.hitmcdn\.com|muzofond\.fm|mp3party\.net|userapi\.com|vkuseraudio\.net|vk-cdn\.net|audius\.co)$/i.test(url.hostname) ? url.href : null;
    } catch { return null; }
  }
  function backupTrack(t) {
    const cover = portableCover(t.cover);
    return cover ? {...meta(t), cover} : meta(t);
  }
  function mergePlaylistTracks(incoming, existing = []) {
    const tracks = unique([...incoming, ...existing.map(t => ({...t}))]);
    fillPlaylistCovers(tracks, [incoming, existing]);
    return tracks;
  }
  function backup(pl) {
    const data = {
      format: 'interplay-1',
      liked: pl ? [] : S.liked.map(backupTrack),
      playlists: (pl ? [pl] : S.playlists).map((p) => ({
        name: p.name,
        cover: portableCover(p.cover),
        tracks: p.tracks.map(backupTrack),
      })),
    };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    if (blob.size > 6 * 1048576) throw Error('Копия больше 6 МБ. Экспортируйте списки отдельно.');
    return deliver(blob, pl ? 'INTERPLAY-playlist.json' : 'INTERPLAY-library.json');
  }
  async function restore(file) {
    if (file.size > 6 * 1048576) throw Error('Файл больше 6 МБ');
    const data = JSON.parse(await file.text());
    if (data?.format !== 'interplay-1' || !Array.isArray(data.playlists) || !Array.isArray(data.liked))
      throw Error('Нужен файл INTERPLAY');
    function clean(t) {
      if (typeof t?.title !== 'string' || !t.title.trim() || typeof t.author !== 'string')
        throw Error('Некорректный трек');
      const track = {
        title: t.title.slice(0, 512),
        author: t.author.slice(0, 512),
        duration: Math.max(0, Math.round(Number(t.duration) || 0)),
        cover: portableCover(t.cover),
      };
      if (
        t.localId &&
        /^[a-f0-9]{64}\.(wav|mp3|m4a|flac|ogg|aac)$/.test(t.localId) &&
        savedFiles.has('file:' + t.localId)
      )
        track.localId = t.localId;
      return track;
    }
    const lists = S.playlists.map((p) => ({ ...p })),
      likes = mergePlaylistTracks(data.liked.map(clean), S.liked);
    for (const p of data.playlists) {
      if (typeof p.name !== 'string' || !p.name.trim() || !Array.isArray(p.tracks))
        throw Error('Некорректный список');
      const name = p.name.slice(0, 120),
        tracks = p.tracks.map(clean),
        old = lists.find((x) => x.name === name);
      if (old) {
        old.tracks = mergePlaylistTracks(tracks, old.tracks);
        old.cover ||= portableCover(p.cover);
      }
      else
        lists.push({
          id: Date.now() + '-' + lists.length,
          name,
          tracks: mergePlaylistTracks(tracks),
          cover: portableCover(p.cover),
        });
    }
    if (!store.setJson('glass-custom-playlists', lists)) throw Error('Недостаточно места');
    if (!store.setJson('glass-liked-tracks', likes)) {
      savePlaylists();
      throw Error('Недостаточно места');
    }
    S.playlists = lists;
    S.liked = likes;
    likedKeys.clear();
    likes.forEach((t) => likedKeys.add(keyOf(t)));
    updateBadge();
    syncLikeUI();
    switchNav('playlists');
    message('Медиатека восстановлена');
  }
  async function act(a, b) {
    const pl = currentPlaylist();
    if (/^play\d+$/.test(a)) {
      panel.close();
      selectTrack(results, +a.slice(4));
      return;
    }
    if (a.startsWith('sleep')) {
      sleep(+a.slice(5));
      open('player');
      return;
    }
    if (a.startsWith('character-') || a.startsWith('vibe-')) {
      const [kind,value] = a.split('-');
      const key = kind==='vibe' ? 'mood' : 'character';
      if (pref[key] === value) return;
      pref[key] = value;
      save();
      resetWave();
      const bar = $('studioBar'), offset = bar.scrollLeft;
      const left = b.closest('.radio-chips')?.scrollLeft || 0;
      nav();
      const chips = $('studioBar').querySelector('.radio-chips');
      bar.scrollLeft = offset;
      chips.scrollLeft = left;
      chips.querySelector('[data-do="'+a+'"]')?.focus({preventScroll:true});
      el.list.scrollTop = 0;
      void generateWave(true);
      return;
    }
    if (a.startsWith('mood-')) {
      pref.mood = a.slice(5);
      save();
      panel.close();
      resetWave();
      switchNav('wave');
      $('studioBar').querySelector('.wave-mood-trigger')?.focus({preventScroll: true});
      return;
    }
    if (/^p\d+$/.test(a)) {
      period = +a.slice(1);
      stats();
      return;
    }
    if (a.startsWith('cancel')) {
      for (const j of jobs.values()) if (a === 'cancelall' || a === 'cancel' + j.id) cancel(j);
      renderJobs();
      return;
    }
    switch (a) {
      case 'batch':
        if (!libraryLoaded || !await checkMusicRoute())
          return message('Дождитесь загрузки медиатеки и проверьте подключение.');
        for (const t of baseList()) enqueue(t);
        renderJobs();
        break;
      case 'unblock':
        blocked.clear();

        localStorage.removeItem('studio-blocked');
        open('mood');
        break;
      case 'wrapped':
        stats(true);
        break;
      case 'card':
        await deliver(
          await new Promise((resolve) => section.querySelector('canvas').toBlob(resolve)),
          'INTERPLAY-Wrapped.png',
        );
        break;
      case 'daily':
        switchNav('wave', false, !S.dailyMode);
        break;
      case 'listened':
      case 'queries':
        S.historyQueries = a === 'queries';
        el.list.scrollTop = 0;
        nav();
        renderList();
        break;
      case 'forget':
        if (!b.dataset.yes) {
          b.dataset.yes = 1;
          b.textContent = S.historyQueries ? 'Удалить запросы?' : 'Удалить историю и статистику?';
          b.setAttribute('aria-label', b.textContent);
          setTimeout(() => { if (b.isConnected && S.nav === 'history') nav(); }, 5000);
          return;
        }
        if (S.historyQueries) {
          S.recent = [];
          localStorage.removeItem('vx-recent');
          nav();
          renderList();
          break;
        }
        stopClock();
        history.length = 0;
        radio.clearHistory();
        localStorage.removeItem('wave-preview');
        skips.length = 0;
        localStorage.removeItem('wave-skips');
        recent.clear();
        skipped.clear();
        entry = null;
        localStorage.removeItem('studio-history');
        pendingMix = null;
        S.daily = [];
        localStorage.removeItem('studio-daily');
        nav();
        renderList();
        break;
      case 'plcover':
        selectFile('image/*', (f) => image(f, pl));
        break;
      case 'wallpaper':
        selectFile('image/*,video/*', setWallpaper);
        break;
      case 'clearwall':
        await clearWallpaper();
        break;
      case 'testhaptic':
        if (systemVolume && !(await tapHaptic())) message('Отклик недоступен. Проверьте системную вибрацию и поддержку устройства.');
        break;
      case 'resetglass':
        if (glassFrame) cancelAnimationFrame(glassFrame);
        glassFrame = 0;
        delete pref.glass;
        delete pref.blur;
        save();
        style();
        open('design');
        break;
      case 'clearsearch':
        searchCache.clear();
        message('Кэш поиска очищен');
        break;
      case 'clearcache':
        fast.clear();
        resetStreamHints();
        localStorage.removeItem('wave-preview');
        await Promise.all([invoke('clear_music_cache'), lyricCache.clear()]);
        message('Кэш очищен. Скачанная музыка сохранена.');
        break;
      case 'dedupe': {
        const before = pl.tracks;
        pl.tracks = unique(before);
        if (!savePlaylists()) {
          pl.tracks = before;
          throw Error('Не удалось сохранить');
        }
        renderList();
        message('Удалено повторов · ' + (before.length - pl.tracks.length));
        break;
      }
      case 'share':
        await backup(pl);
        break;
      case 'export':
        await backup();
        break;
      case 'restore':
        selectFile('.json,application/json', restore);
        break;
      default:
        open(a);
    }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-panel],[data-do]');
    if (!b) return;
    if (b.id === 'btnSleep' && S.nav === 'settings') {
      if (S.lyricsOpen) toggleLyrics(false);
      document.dispatchEvent(new Event('interplay-close-player'));
      selectTab('player');
      return;
    }
    if (inline() && tabs.some(t => t.dataset.settings === b.dataset.do)) {
      selectTab(b.dataset.do);
      return;
    }
    act(b.dataset.panel || b.dataset.do, b).catch((err) => {
      if (err.name !== 'AbortError') message(err.message || String(err));
    });
  });
  const fast = new Map();
  function clearStreamHints() {
    fast.clear();
    clearBuffer();
    preloadedToken = -1;
  }
  function warm(t) {
    if (S.waveQueue || S.strictRecommendationQueue || RecommendationPolicy.strict(t)) return;
    if (
      !t ||
      eco() ||
      appHidden ||
      musicOffline() ||
      navigator.connection?.saveData ||
      savedFiles.has(keyOf(t))
    )
      return;
    const urls = [t.stream_url, ...(t.alternatives || [])]
      .filter((u) => /^https:\/\//.test(u) && directStream({ stream_url: u }))
      .slice(0, 3);
    if (urls.length < 2) return;
    const version = routeVersion;
    invoke('fastest_stream', { urls })
      .then((url) => {
        if (routeVersion !== version || !urls.includes(url)) return;
        if (fast.size >= 16) fast.delete(fast.keys().next().value);
        fast.set(keyOf(t), { url, time: Date.now() });
      })
      .catch(() => {});
  }
  function preferred(t) {
    if (S.waveQueue || S.strictRecommendationQueue) return null;
    const hit = fast.get(keyOf(t));
    if (hit && Date.now() - hit.time < 120000) return hit.url;
    return directStream(t);
  }
  // Only warm a direct source near the end. Never start a second playback session.
  let buffer,
    preloadedToken = -1;
  function clearBuffer() {
    if (buffer) {
      buffer.removeAttribute('src');
      buffer.load();
      buffer = null;
    }
  }
  function prefetch() {
    if (
      preloadedToken === S.token ||
      audio.paused ||
      S.shuffle ||
      S.repeat !== 'off' ||
      eco() ||
      appHidden ||
      musicOffline() ||
      navigator.connection?.saveData ||
      pref.quality === 'low' ||
      S.queue.length < 2
    )
      return;
    const next = S.queue[nextIndex(true)];
    if (!next || S.waveQueue || S.strictRecommendationQueue || savedFiles.has(keyOf(next))) return;
    const url = preferred(next);
    if (!url || url.includes('.m3u8')) return;
    preloadedToken = S.token;
    clearBuffer();
    buffer = new Audio();
    buffer.preload = 'metadata';
    buffer.src = url;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearBuffer();
  });
  onAudio('playing', clearBuffer);
  function selectLevel(hls) {
    if (hls.levels.length < 2) return;
    if (pref.quality === 'low') hls.autoLevelCapping = 0;
    if (pref.quality === 'high') hls.startLevel = hls.levels.length - 1;
  }
  function hlsOptions() {
    if (pref.quality === 'low') return { startLevel: 0, capLevelToPlayerSize: true, maxBufferLength: 18 };
    if (pref.quality === 'high') return { startLevel: -1, abrEwmaDefaultEstimate: 5000000 };
    return {};
  }
  let pulseFrame = 0;
  const ambient = document.querySelector('.ambient');
  syncWallpaper();
  wallStore('get').then(record => {
    if (!wallVersion && record) applyWallpaper(record);
  }).catch(() => {});
  document.addEventListener('interplay-visibility', syncWallpaper);
  document.addEventListener('interplay-motion', syncWallpaper);
  let beatSource, bass, spectrum;
  let average = 0, previous = 0, peak = 0, lastHit = 0, lastTick = 0;
  function stopPulse() {
    cancelAnimationFrame(pulseFrame);
    pulseFrame = lastTick = lastHit = previous = average = peak = 0;
    if (beatSource) beatSource.disconnect(bass);
    beatSource = bass = spectrum = null;
    ambient?.style.removeProperty('--beat');
    el.stage.style.removeProperty('--beat');
    window.waveScreen.beat(0);
  }
  const pulseEnabled = () => pref.pulse === 'on' || (pref.pulse !== 'off' && window.waveScreen.visible());
  function pulse(now) {
    if (audio.paused || !motionEnabled() || !pulseEnabled()) return stopPulse();
    pulseFrame = requestAnimationFrame(pulse);
    const elapsed = now - lastTick;
    if (elapsed < (efficientRender || isIOS ? 48 : 31)) return;
    lastTick = now;
    peak *= Math.exp(-elapsed / 195);
    if (analyser && graphAudio === audio && audioCtx?.state === 'running') {
      if (beatSource !== analyser) {
        if (beatSource) beatSource.disconnect(bass);
        bass = audioCtx.createAnalyser();
        bass.fftSize = 2048;
        bass.smoothingTimeConstant = .24;
        bass.maxDecibels = -10;
        spectrum = new Uint8Array(Math.max(2, Math.ceil(175 * bass.fftSize / audioCtx.sampleRate)));
        analyser.connect(bass);
        beatSource = analyser;
      }
      bass.getByteFrequencyData(spectrum);
      let energy = 0;
      for (let i = 1; i < spectrum.length; i++) energy += spectrum[i] ** 2;
      energy = Math.sqrt(energy / (spectrum.length - 1)) / 255;
      const rise = energy - Math.max(previous * .85, average);
      if (energy > .14 && rise > .065 && now - lastHit > 185) {
        peak = Math.min(1, .32 + rise * 2.4);
        lastHit = now;
      }
      average += (energy - average) * (1 - Math.exp(-elapsed / 450));
      previous = energy;
      peak = Math.max(peak, energy * .24);
    } else {
      // Native cross-origin streams cannot expose samples safely. Keep a gentle ambient motion.
      peak = .16 + .12 * Math.sin(audio.currentTime * 3);
    }
    const value = peak.toFixed(2);
    if (window.waveScreen.visible() && !document.querySelector('.player.wave-expanded')) window.waveScreen.beat(peak);
    else {
      ambient.style.setProperty('--beat', value);
      el.stage.style.setProperty('--beat', value);
    }
  }
  function startPulse() {
    if (!motionEnabled() || audio.paused || !pulseEnabled()) return stopPulse();
    if (!pulseFrame && audio.readyState >= 2) pulseFrame = requestAnimationFrame(pulse);
  }
  document.addEventListener('wave-visibility', startPulse);
  onAudio('playing', startPulse);
  for (const event of ['pause','waiting','seeking','ended','emptied']) onAudio(event, stopPulse);
  document.addEventListener('interplay-visibility', startPulse);
  document.addEventListener('interplay-motion', startPulse);
  window.studio = {
    readSetup: () => ({
      quality: pref.quality || 'standard',
      fade: String(pref.fade),
      art: pref.art || 'vinyl',
      endless: pref.endless || 'off',
    }),
    applySetup(values) {
      for (const [key, value] of Object.entries(values)) updatePreference(key, value);
    },
    closeChoice,
    closeDiscovery, discoveryOpen: () => !!discovery, markDiscoveryTrack,
    prefetch,
    selectLevel,
    nav,
    sorted,
    menu,
    allowed, radio, banTrack, includeTrack, radioOptions:()=>({mood:pref.mood || 'personal', mode:pref.character || 'mix'}),
    onTrack,
    recentTracks, mix, waveQueries, skipTrack, wavePenalty,
    suggest,
    enqueue,
    progress,
    warm,
    preferred,
    hlsOptions,
    clearStreamHints,
    streamCacheBytes: () => new Blob(Array.from(fast, ([key, v]) => key + v.url)).size,
    fade: () => Number(pref.fade),
    cache: () => Number(pref.cache ?? 24),
  };
  if (pref.quality) invoke('set_quality', { quality: pref.quality }).catch(() => {});
  nav();
  style();
})();
