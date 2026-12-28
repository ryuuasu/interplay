'use strict';
(() => {
  const box = $('initialSetup');
  const storageKey = 'interplay-initial-setup';
  const selector = (key, title, options) =>
    '<fieldset class="setup-options"><legend>' + title + '</legend><div class="setup-options-grid">' +
    Object.entries(options).map(([value, name]) =>
      '<label class="setup-choice"><input type="radio" name="' + key + '" value="' +
      esc(value) + '"><span>' + esc(name) + '</span></label>').join('') + '</div></fieldset>';
  const toggle = (id, label, detail) =>
    '<label class="switch-row"><span>' + label + '<small>' + detail +
    '</small></span><input type="checkbox" id="setup-' + id + '"><i></i></label>';
  const playback = {
    quality: ['Качество звука', { standard: 'Стандартное', low: 'Экономное', high: 'Максимальное' }, 'standard'],
    fade: ['Плавный переход', { 0: 'Выкл.', 1: '1 сек', 3: '3 сек', 5: '5 сек', 8: '8 сек' }, '3'],
    art: ['Вид плеера', { vinyl: 'Винил', classic: 'Обложка', tape: 'Кассета' }, 'vinyl'],
  };
  const options = key => selector(key, ...playback[key]);
  const switches = {
    snow: ['chkSnow', 'Снег в приложении', 'Снежинки на фоне, если включены эффекты.'],
    eco: ['chkEcoMode', 'Режим производительности', 'Меньше анимаций, свечения и размытия.'],
    normalize: ['chkNormalize', 'Нормализация громкости', 'Сглаживает разницу между тихими и громкими треками.'],
    live: ['chkLiveSearch', 'Поиск по мере ввода', 'Показывает результаты, пока вы печатаете.'],
  };
  const setting = key => toggle(key, ...switches[key].slice(1));
  const pages = [
    ['Добро пожаловать в INTERPLAY', 'Настройте внешний вид, звук и медиатеку за три шага. Всё можно изменить позже в настройках.'],
    ['Оформление', 'Выберите тему и решите, сколько эффектов оставить.'],
    ['Плеер и звук', 'Настройте воспроизведение под себя. Качество влияет только на потоки с несколькими вариантами.'],
    ['Поиск и медиатека', 'Выберите, как искать музыку и показывать треки в списках.'],
  ];
  const themeTile = theme =>
    '<label class="setup-choice setup-theme-tile" data-palette="' + esc(theme.id) + '">' +
      '<input type="radio" name="theme" value="' + esc(theme.id) + '">' +
      '<span class="setup-theme-card"><span class="setup-theme-scene" aria-hidden="true">' +
      '<span class="setup-theme-window"><i class="setup-theme-dot"></i><i class="setup-theme-vinyl"></i>' +
      '<i class="setup-theme-cover"></i><span class="setup-theme-tracks"><i></i><i></i><i></i></span>' +
      '<i class="setup-theme-play">' + ic('play') + '</i></span>' +
      '<span class="setup-theme-tick">' + ic('check') + '</span></span>' +
      '<b>' + esc(theme.name) + '</b><small>' + esc(theme.desc) + '</small></span></label>';
  const themeOptions = () => '<fieldset class="setup-options setup-theme-options"><legend>Тема оформления</legend>' +
    '<p class="setup-current-theme" id="setupThemeCurrent" aria-live="polite"></p>' +
    '<div class="setup-themes">' + THEMES.slice(0,3).map(themeTile).join('') + '</div>' +
    '<button type="button" class="setup-theme-fold" id="setupMoreThemes" aria-controls="setupExtraThemes" aria-expanded="false">' +
    '<span>Другие темы</span><span class="setup-theme-count">' + (THEMES.length-3) + '</span><i aria-hidden="true"></i></button>' +
    '<div id="setupExtraThemes" class="setup-theme-extra" aria-hidden="true" inert><div class="setup-theme-extra-clip"><div class="setup-themes">' +
    THEMES.slice(3).map(themeTile).join('') + '</div></div></div>' +
    '<div class="theme-editor-slot" id="setupCustomThemeSlot" aria-hidden="true" inert>' +
    '<div class="theme-editor-clip"><div class="theme-editor" id="setupCustomTheme">' + customEditorMarkup() +
    '</div></div></div></fieldset>';

  function setExtraThemes(open) {
    const extra = $('setupExtraThemes'), button = $('setupMoreThemes');
    if (!extra || !button) return;
    extra.classList.toggle('is-open', open);
    extra.inert = !open;
    extra.setAttribute('aria-hidden', String(!open));
    button.setAttribute('aria-expanded', String(open));
  }
  box.addEventListener('click', event => {
    if (event.target.closest('#setupMoreThemes')) setExtraThemes($('setupMoreThemes').getAttribute('aria-expanded') !== 'true');
  });



  const overview = [
    ['photo', 'Оформление', 'Тема и вид плеера'],
    ['wave', 'Плеер и звук', 'Качество и переходы'],
    ['search', 'Поиск и медиатека', 'Поиск и порядок треков'],
  ].map(([icon, title, caption], i) =>
    '<div class="setup-overview-card"><div class="setup-overview-top"><svg class="ic" aria-hidden="true"><use href="#i-' +
    icon + '"/></svg><span>0' + (i + 1) + '</span></div><strong>' + title + '</strong><small>' + caption +
    '</small></div>').join('');

  const group = (title, inner) => '<section class="setup-card-group">' +
    '<h3 class="setup-group-title">' + title + '</h3>' + inner + '</section>';
  const contents = () => [
    '<div class="setup-overview">' + overview + '</div>',
    group('Персонализация', themeOptions()) + group('Плеер и эффекты', options('art') + setting('snow') + setting('eco')),
    group('Воспроизведение', options('quality') + options('fade')) +
      group('Комфорт прослушивания', setting('normalize') + toggle('endless', 'Продолжать подбор', 'Добавляет похожие треки, когда очередь заканчивается.')),
    group('Поиск и загрузки', setting('live') + '<p class="setup-tip"><b>Плейлисты и офлайн</b><br>Свои треки можно добавить из файлов, а публичные плейлисты импортировать по ссылке. Скачанная музыка доступна в разделе «Загрузки».</p>'),
  ];


  const body = box.querySelector('.setup-body');
  const next = $('setupNext'), back = $('setupBack'), skip = $('setupSkip');
  let step = 0;
  let previous, draftPalette;
  const refreshDraftTile = () => paintCustomThumbnail(box.querySelector('[data-palette="custom"]'), draftPalette);

  const preview = $('setupPreview');
  const host = $('setupPlayerHost');
  const player = document.querySelector('.workspace > .player');
  const canvas = $('snowCanvas');
  let snapshot, stepMotion, hintMotion, exitMotion;
  let closing = false, commit = false, changing = false;
  function motionAllowed() {
    return !document.hidden;
  }
  // Some mobile WebViews suspend animation clocks while the UI is transitioning.
  // Never keep a navigation button locked behind a stalled animation.finished.
  function settleSetupMotion(animation, deadline) {
    return new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        animation.cancel();
        finish();
      }, deadline);
      animation.finished.then(finish, finish);
    });
  }
  const reduceScrollMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let scrollFrame = 0, scrollTarget = 0, scrollPosition = 0, lastScrollFrame = 0;
  function stopSetupScroll() {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    lastScrollFrame = 0;
  }
  function tickSetupScroll(now) {
    if (!box.open || changing || closing || !motionAllowed() || eco() || (reduceScrollMotion.matches && !root.classList.contains('force-app-motion'))) {
      stopSetupScroll();
      return;
    }
    const dt = lastScrollFrame ? Math.min(42, now - lastScrollFrame) : 16;
    lastScrollFrame = now;
    scrollTarget = Math.min(scrollTarget, Math.max(0, body.scrollHeight - body.clientHeight));
    const remaining = scrollTarget - scrollPosition;
    if (Math.abs(remaining) < .75) {
      body.scrollTop = scrollTarget;
      stopSetupScroll();
      return;
    }
    scrollPosition += remaining * (1 - Math.exp(-dt / 52));
    body.scrollTop = scrollPosition;
    scrollFrame = requestAnimationFrame(tickSetupScroll);
  }
  body.addEventListener('wheel', event => {
    const {deltaMode, deltaX, deltaY} = event;
    // Touchpads usually send small or fractional pixel deltas; leave their momentum native.
    const notch = deltaMode !== 0 || (Math.abs(deltaY) >= 80 &&
      [40, 100, 120].some(unit => Math.abs(deltaY) % unit === 0));
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.shiftKey ||
        deltaX || !deltaY || !notch || changing || closing || eco() || (reduceScrollMotion.matches && !root.classList.contains('force-app-motion')) ||
        event.target.closest('input, textarea, select, [role="slider"], [contenteditable="true"]')) {
      stopSetupScroll();
      return;
    }
    const max = body.scrollHeight - body.clientHeight;
    if (max <= 0) { stopSetupScroll(); return; }
    const top = body.scrollTop;
    const px = deltaY * (deltaMode === 1 ? 36 : deltaMode === 2 ? body.clientHeight : 1);
    // Reversing the wheel discards queued movement in the old direction.
    const base = scrollFrame && Math.sign(scrollTarget - top) === Math.sign(px) ? scrollTarget : top;
    const nextTop = Math.max(0, Math.min(max, base + px));
    if (Math.abs(nextTop - top) < .75) { stopSetupScroll(); return; }
    event.preventDefault();
    scrollTarget = nextTop;
    if (!scrollFrame) {
      scrollPosition = top;
      scrollFrame = requestAnimationFrame(tickSetupScroll);
    }
  }, {passive: false});
  body.addEventListener('pointerdown', stopSetupScroll, {passive: true});
  body.addEventListener('touchstart', stopSetupScroll, {passive: true});
  body.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) stopSetupScroll();
  });
  box.addEventListener('close', stopSetupScroll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopSetupScroll(); });
  function restorePreview() {
    if (!snapshot) return;
    hintMotion?.cancel();
    delete host.dataset.demo;
    snapshot.playerParent.insertBefore(player, snapshot.playerNext);
    snapshot.canvasParent.insertBefore(canvas, snapshot.canvasNext);
    player.inert = snapshot.inert;
    root.dataset.theme = snapshot.theme;
    root.dataset.art = snapshot.art;
    for (const [key, value] of snapshot.colors) {
      if (value) root.style.setProperty(key, value);
      else root.style.removeProperty(key);
    }
    document.body.classList.toggle('eco-mode', snapshot.eco);
    window.previewSetupSnow?.(snapshot.snow, true);
    syncInterfaceMotion();
    snapshot = undefined;
  }
  function drawPreview() {
    preview.hidden = step === 0;
    if (step === 0) {
      restorePreview();
      return;
    }
    const mount = !snapshot;
    if (mount) {
      snapshot = {
        playerParent: player.parentNode, playerNext: player.nextSibling,
        canvasParent: canvas.parentNode, canvasNext: canvas.nextSibling,
        inert: player.inert, theme: root.dataset.theme, art: root.dataset.art,
        eco: eco(), snow: $('chkSnow').checked,
        colors: THEME_INLINE_VARS.map(key => [key, root.style.getPropertyValue(key)]),
      };
      player.inert = true;
      host.append(player);
      player.prepend(canvas);
    }
    host.dataset.demo = String(!S.track);
    const theme = picked('theme') || snapshot.theme;
    const art = picked('art') || snapshot.art;
    const themeInfo = THEMES.find(item => item.id === theme);
    const currentTheme = $('setupThemeCurrent');
    if (currentTheme && themeInfo) currentTheme.textContent = themeInfo.name + ' · ' + themeInfo.desc;
    const ecoMode = input('eco').checked;

    if (root.dataset.theme !== theme) {
      root.dataset.theme = theme;
      for (const [key, value] of snapshot.colors) {
        if (theme === 'dynamic' && snapshot.theme === 'dynamic' && value) root.style.setProperty(key, value);
        else root.style.removeProperty(key);
      }
      if (theme === 'dynamic' && snapshot.theme !== 'dynamic' && S.track) paintDynamicColors(S.track);
    }
    const editorOpen = theme === 'custom';
    const editorSlot = $('setupCustomThemeSlot');
    editorSlot.inert = !editorOpen;
    editorSlot.setAttribute('aria-hidden', String(!editorOpen));
    editorSlot.classList.toggle('is-open', editorOpen);
    if (theme === 'custom') paintCustomPalette(draftPalette);
    root.dataset.art = art;
    if (ecoMode !== eco()) {
      document.body.classList.toggle('eco-mode', ecoMode);
      syncInterfaceMotion();
    }
    if (mount || step === 1) window.previewSetupSnow?.(input('snow').checked, mount);
    if (!motionAllowed()) {
      stepMotion?.cancel();
      hintMotion?.cancel();
    }
    const hint = $('setupPreviewHint');
    const before = hint.textContent;
    if (step === 1) {
      hint.textContent = ecoMode ? 'Режим производительности: эффекты отключены.' :
        'Тема и эффекты меняются сразу, но пока не сохраняются.';
    } else if (step === 2) {
      const fade = Number(picked('fade') ?? 3);
      hint.textContent = 'Качество: ' + playback.quality[1][picked('quality')] +
        (fade ? ' · Переход: ' + fade + ' сек.' : ' · Без плавного перехода.') +
        (input('normalize').checked ? ' · Нормализация вкл.' : ' · Нормализация выкл.') +
        (input('endless').checked ? ' · Автоподбор вкл.' : ' · Автоподбор выкл.');
    } else {
      hint.textContent = 'Поиск ' + (input('live').checked ? 'по мере ввода' : 'по кнопке') +
        ' · Сначала новые треки.';
    }
    if (!mount && step > 1 && before !== hint.textContent && !changing && motionAllowed()) {
      hintMotion?.cancel();
      hintMotion = hint.animate(
        [{ opacity: .25, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 280, easing: 'ease-out' }
      );
    }
  }
  box.addEventListener('change', event => {
    if (event.target.closest('#setupPanels')) drawPreview();
  });

  function dismiss(save = false) {
    if (!box.open || closing) return;
    closing = true;
    stopSetupScroll();
    commit = save;
    stepMotion?.cancel();
    if (!motionAllowed()) { box.close(); return; }
    exitMotion = box.animate([{ opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(7px) scale(.99)' }],
    { duration: 240, easing: 'ease-in-out', fill: 'forwards' });
    const animation = exitMotion;
    settleSetupMotion(animation, 340).then(() => {
      if (box.open && closing && exitMotion === animation) box.close();
    });
  }

  function renderStep(index) {
    stopSetupScroll();
    step = index;
    box.classList.toggle('setup-welcome', step === 0);
    box.dataset.step = String(step);
    $('setupKicker').textContent = ['ТВОЯ МУЗЫКА · ТВОИ ПРАВИЛА', '01 / ВНЕШНИЙ ВИД', '02 / ВОСПРОИЗВЕДЕНИЕ', '03 / МЕДИАТЕКА'][step];
    box.querySelectorAll('[data-setup-step]').forEach(item => {
      const n = Number(item.dataset.setupStep);
      item.dataset.state = n === step ? 'active' : n < step ? 'done' : 'pending';
      if (n === step) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    });
    const [title, description] = pages[step];
    $('setupTitle').textContent = title;
    $('setupIntro').textContent = description;
    $('setupProgress').textContent = step ? 'Шаг ' + step + ' из 3' : '3 шага';
    Array.from($('setupPanels').children).forEach((panel, i) => { panel.hidden = i !== step; });
    back.hidden = step === 0;
    next.textContent = step === 0 ? 'Начать настройку' : step === 3 ? 'Сохранить и открыть' : 'Далее';
    body.scrollTop = 0;
    drawPreview();
  }

  async function show(index) {
    if (changing || closing) return;
    stopSetupScroll();
    if (!box.open || !motionAllowed()) {
      renderStep(index);
      if (box.open) $('setupTitle').focus({ preventScroll: true });
      return;
    }
    const direction = index < step ? -1 : 1;
    changing = true;
    box.classList.add('setup-changing');
    const travel = 18 * direction;
    const outgoing = body.animate([
      { opacity: 1, transform: 'translateX(0)' },
      { opacity: 0, transform: 'translateX(' + -travel + 'px)' },
    ], { duration: 160, easing: 'cubic-bezier(.5,0,.8,.45)', fill: 'forwards' });
    stepMotion = outgoing;
    try {
      await settleSetupMotion(outgoing, 240);
      if (!box.open || closing) return;
      renderStep(index);
      outgoing.cancel();
      $('setupTitle').focus({ preventScroll: true });
      if (!motionAllowed()) return;
      stepMotion = body.animate([
        { opacity: 0, transform: 'translateX(' + travel + 'px)' },
        { opacity: 1, transform: 'translateX(0)' },
      ], { duration: 330, easing: 'cubic-bezier(.22,.7,.25,1)' });
      await settleSetupMotion(stepMotion, 450);
    } finally {
      outgoing.cancel();
      box.classList.remove('setup-changing');
      changing = false;
    }
  }

  const input = id => $('setup-' + id);
  const picked = name => box.querySelector('input[name="' + name + '"]:checked')?.value;
  function write() {
    for (const [key, [id]] of Object.entries(switches)) {
      const target = $(id);
      if (target.checked !== input(key).checked) target.click();
    }
    const theme = picked('theme');
    if (theme === 'custom') saveCustomPalette(draftPalette);
    if (theme && (theme === 'custom' || theme !== S.theme)) applyTheme(theme);
    const changed = {};
    for (const key of Object.keys(playback)) {
      const value = picked(key);
      if (value != null && value !== previous[key]) changed[key] = value;
    }
    const endless = input('endless').checked ? 'on' : 'off';
    if (endless !== previous.endless) changed.endless = endless;
    window.studio?.applySetup(changed);
  }

  window.openInitialSetup = (repeat = false) => {
    if (box.open || (!repeat && store.str(storageKey, '') === 'done')) return;
    exitMotion?.cancel();
    closing = commit = changing = false;
    $('setupPanels').innerHTML = contents().map(html => '<section class="setup-step">' + html + '</section>').join('');
    draftPalette = readCustomPalette();
    connectCustomEditor($('setupCustomTheme'), values => {
      draftPalette = values;
      refreshDraftTile();
      if (root.dataset.theme === 'custom') paintCustomPalette(draftPalette);
    }, () => {});
    refreshDraftTile();
    for (const [key, [id]] of Object.entries(switches)) input(key).checked = $(id).checked;
    previous = window.studio?.readSetup() ?? {};
    input('endless').checked = previous.endless === 'on' && !chkStop.checked;
    for (const radio of box.querySelectorAll('input[type="radio"]')) {
      const [,,fallback] = playback[radio.name] ?? [];
      radio.checked = radio.value === (radio.name === 'theme' ? S.theme : previous[radio.name] ?? fallback);
    }
    setExtraThemes(THEMES.slice(3).some(theme => theme.id === picked('theme')));
    show(0);
    return new Promise(resolve => {
      box.addEventListener('close', () => {
        try {
          restorePreview();
          if (commit) write();
          store.setStr(storageKey, 'done');
        } finally { resolve(); }
      }, { once: true });
      box.showModal();
    });
  };
  $('reopenInitialSetup').onclick = () => window.openInitialSetup(true);
  back.onclick = () => { if (!closing) show(step - 1); };
  next.onclick = () => {
    if (closing) return;
    if (step < 3) return show(step + 1);
    dismiss(true);
  };
  skip.onclick = () => dismiss();
  window.closeInitialSetupStep = () => {
    if (!box.open) return false;
    if (closing) return true;
    if (step > 0) show(step - 1);
    else dismiss();
    return true;
  };
  box.addEventListener('cancel', event => {
    event.preventDefault();
    window.closeInitialSetupStep();
  });
})();

