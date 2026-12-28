'use strict';
/* ════════════════════════════════════════════════════════════
   INTERPLAY — логика интерфейса
   ════════════════════════════════════════════════════════════ */

const { invoke } = window.__TAURI__.core;
const isWindows = /Windows NT/i.test(navigator.userAgent);

/* ───────────── Утилиты ───────────── */
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS) root.classList.add('is-ios');
const isAndroid = Boolean(window.AndroidMedia) || /Android/i.test(navigator.userAgent);
const systemVolume = isAndroid || isIOS;
if (systemVolume) {
  // Keep one CSS viewport while still allowing single-finger scrolling and seeking.
  const viewport = document.querySelector('meta[name="viewport"]');
  viewport.content += ', minimum-scale=1, maximum-scale=1, user-scalable=no';
  if (isIOS) {
    // Let WebKit use the same playback category as the native audio session.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    const preventZoom = event => { if (event.cancelable) event.preventDefault(); };
    document.addEventListener('gesturestart', preventZoom, { passive: false, capture: true });
    document.addEventListener('gesturechange', preventZoom, { passive: false, capture: true });
    document.addEventListener('touchmove', event => {
      if (event.touches.length > 1) preventZoom(event);
    }, { passive: false, capture: true });
  }
}
if (isAndroid) {
  root.classList.add('is-android');
  window.__INTERPLAY_INSETS__ = (value) => {
    const sizes = value.split(',').map(Number);
    ['top', 'right', 'bottom', 'left'].forEach((side, i) => {
      if (Number.isFinite(sizes[i])) root.style.setProperty('--android-' + side, sizes[i] + 'px');
    });
  };
  if (window.AndroidMedia?.insets) window.__INTERPLAY_INSETS__(window.AndroidMedia.insets());
}
const isTouchDevice = /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 1 && window.matchMedia('(pointer: coarse)').matches);
if (isTouchDevice) root.classList.add('is-touch-device');
let appHidden = document.hidden;
root.classList.toggle('is-background', appHidden);
const eco = () => document.body.classList.contains('eco-mode');
// Lower the paint budget independently of the manual performance switch.
let efficientRender = isIOS || isAndroid || (isWindows && ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4));
root.classList.toggle('render-lite', efficientRender);
if (isWindows && !efficientRender && window.PerformanceObserver?.supportedEntryTypes?.includes('long-animation-frame')) {
  const slowFrames = [];
  const observer = new PerformanceObserver(list => {
    if (appHidden || eco() || performance.now() < 2500) return;
    for (const e of list.getEntries()) if (e.duration >= 65) slowFrames.push(e.startTime);
    const cutoff = performance.now() - 8000;
    while (slowFrames[0] < cutoff) slowFrames.shift();
    if (slowFrames.length < 3) return;
    efficientRender = true;
    root.classList.add('render-lite');
    observer.disconnect();
  });
  observer.observe({type:'long-animation-frame'});
}
const preferredReducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
// INTERPLAY has an explicit Windows animation preference independent of the
// OS client-area animation switch. Economy still disables costly motion.
root.classList.toggle('force-app-motion',isWindows);
const motionOff = () => eco() || (!isWindows && preferredReducedMotion.matches);
const motionEnabled = () => !appHidden && !motionOff();
function syncInterfaceMotion() {
  const off = motionOff();
  root.classList.toggle('motion-off', off);
  if (off) stopUiMotion();
  document.dispatchEvent(new Event('interplay-motion'));
}
const uiAnimations = new Map();
preferredReducedMotion.addEventListener?.('change',syncInterfaceMotion);
function stopUiMotion() { for (const a of uiAnimations.values()) a.cancel(); uiAnimations.clear(); }
function tryAnimate(node, frames, options) {
  try { return node.animate(frames, options); }
  catch { return null; } // Unsupported keyframes must never interrupt playback.
}
function animateUI(node, frames, duration = 220, delay = 0, easing = 'cubic-bezier(.22,1,.36,1)') {
  if (!motionEnabled() || !node?.animate) return;
  uiAnimations.get(node)?.cancel();
  const animation = tryAnimate(node, frames, { duration, delay, easing, fill: 'backwards' });
  if (!animation) return;
  uiAnimations.set(node, animation);
  animation.finished.catch(() => {}).then(() => {
    if (uiAnimations.get(node) === animation) uiAnimations.delete(node);
  });
}
function revealItems(items) {
  if (!motionEnabled()) return;
  let i = 0;
  const limit = efficientRender ? 5 : 8;
  for (const item of items) {
    if (i >= limit) break;
    animateUI(item,[{opacity:.58,translate:'0px 11px',scale:.985}, {opacity:1,translate:'0px 0px',scale:1}],
      efficientRender ? 220 : 300,i++ * (efficientRender ? 12 : 18));
  }
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ic = (name, cls = '') => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
const setIcon = (btn, name) => {
  const use = btn.querySelector('use');
  const href = '#i-' + name;
  if (use.getAttribute('href') === href) return;
  use.setAttribute('href', href);
  if (name !== 'spin') animateUI(use.ownerSVGElement, [{opacity:.45,scale:.72},{opacity:1,scale:1.10,offset:.60},{opacity:1,scale:1}], 250);
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
};
const savedFiles = new Map(), pendingFiles = new Set();
let libraryLoaded = false;
const localTracks = () => Array.from(savedFiles.values(), entry => entry.track);
const keyOf = (t) => t.localId ? 'file:' + t.localId : `${t.title}|${t.author}`.toLowerCase();

const store = {
  json(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  setJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  str(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  setStr(k, v) { try { localStorage.setItem(k, v); } catch { /* квота */ } },
};

function debounce(fn, ms) {
  let t = 0;
  const run = (...a) => {
    clearTimeout(t);
    t = setTimeout(() => { t = 0; fn(...a); }, ms);
  };
  run.cancel = () => { clearTimeout(t); t = 0; };
  return run;
}

function toast(text, icon = 'check', centered = false) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = ic(icon) + `<span>${esc(text)}</span>`;
  if (centered) $('centerToastHost').replaceChildren(el);
  else $('toastHost').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 2400);
}

/* ───────────── Окно и быстрая заставка ───────────── */
(async function initWindowControls() {
  if (!isWindows) return;
  const appWindow = window.__TAURI__.window.getCurrentWindow();
  root.classList.add('is-windows');
  document.querySelector('.traffic').hidden = false;
  $('btnMin').onclick = () => appWindow.minimize();
  $('btnMax').onclick = async () => {
    try {
      if (isPlayerFullscreen() || await appWindow.isFullscreen?.()) await togglePlayerFullscreen(false);
      else if (!fullscreenTask) await appWindow.toggleMaximize();
    } catch (error) { console.warn('Window size unavailable', error); }
  };
  $('btnClose').onclick = () => appWindow.close();
  const sync = async () => { try { root.classList.toggle('maximized', await appWindow.isMaximized()); } catch { /* нет прав */ } };
  try { await appWindow.onResized(debounce(sync, 80)); } catch { /* не критично */ }
  sync();
})();

(function splash() {
  const LOAD_MS = 850;
  const el = $('splashScreen'), status = $('splashStatusText');
  const steps = ['Готовим плеер…', 'Настраиваем звук…', 'Готово'];
  steps.forEach((text, i) => setTimeout(() => { status.textContent = text; }, (LOAD_MS / steps.length) * i));
  el.style.setProperty('--load', LOAD_MS + 'ms');

  setTimeout(() => {
    el.classList.add('hidden');
    const ready = () => window.dispatchEvent(new Event('interplay-ready'));
    const setup = () => Promise.resolve().then(() => window.openInitialSetup?.()).then(ready, ready);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup, { once: true });
    else setup();
  }, LOAD_MS);
})();

/* ───────────── Состояние ───────────── */
const SRC_LABEL = { itunes: 'iTunes', yandex: 'Яндекс', spotify: 'Spotify', vk: 'VK Музыка', list: 'Список', soundcloud: 'SoundCloud', audius: 'Audius', open: 'MP3' };

const DEFAULT_THEME = 'midnight-glass';
const S = {
  nav: 'search', theme: DEFAULT_THEME,
  search: [], wave: [], daily: [], dailyMode: false, liked: [], playlists: [], recent: [],
  rendered: [],
  queue: [], qi: -1,
  track: null,
  shuffle: false, repeat: 'off', played: new Set(), history: [],
  lyricsOpen: false, lyricsFor: null,
  token: 0, retry: 0, retrying: false, failedToken: -1, failStreak: 0,
  searchSeq: 0, query: '', searching: false, searchCompleted: false, searchProvider: 'all',
};

let audio = new Audio();
audio.preload = 'auto';
let graphAudio = null;
const audioListeners = [];

function bindAudio(element, name, handler) {
  element.addEventListener(name, event => {
    if (element === audio) handler(event);
  });
}

function onAudio(name, handler) {
  audioListeners.push([name, handler]);
  bindAudio(audio, name, handler);
}

function useNativeAudio() {
  if (audio !== graphAudio) return;
  // Disconnecting Web Audio does not restore native output on this element.
  clearTimeout(suspendTimer);
  const previous = audio;
  audio = new Audio();
  audio.preload = previous.preload;
  audio.volume = previous.volume;
  audio.muted = previous.muted;
  previous.pause();
  previous.removeAttribute('src');
  previous.load();
  for (const [name, handler] of audioListeners) bindAudio(audio, name, handler);
  audioCtx?.close().catch(() => {});
  audioCtx = graphAudio = eqSource = eqInPath = analyser = freqData = null;
  compressor = reverbNode = reverbDry = reverbWet = null;
  eqFilters = [];
  applyAudioFx();
}

const el = {
  stage: $('stage'), coverImg: $('coverImg'), coverPh: $('coverPlaceholder'), ambient: $('ambientImg'),
  title: $('trackTitle'), artist: $('trackArtist'), seek: $('seekBar'), cur: $('currentTime'), dur: $('duration'),
  play: $('btnPlay'), prev: $('btnPrev'), next: $('btnNext'), shuffle: $('btnShuffle'), repeat: $('btnRepeat'), repeatBadge: $('repeatBadge'),
  like: $('btnLike'),
  lyricsBtn: $('btnLyrics') || { classList: { toggle() {}, remove() {} } },
  eqBtn: $('btnEq') || { classList: { toggle() {} } },
  more: $('btnMore'),
  mute: $('btnMute'), vol: $('volumeBar'), volPct: $('volumePercent'),
  list: $('resultsList'), search: $('searchInput'), filter: $('playlistFilterInput'),
  views: { tracks: $('tracksView'), playlists: $('playlistsView'), lyrics: $('lyricsView'), discovery: $('discoveryView'), settings: $('settingsView') },
};

/* ───────────── Темы ───────────── */
const THEMES = [
  { id: 'midnight-glass', name: 'Тёмная', desc: 'Почти чёрный фон и серые акценты' },
  { id: 'frosted-alabaster', name: 'Белая', desc: 'Светлый фон и голубые акценты' },
  { id: 'dynamic', name: 'Динамическая', desc: 'Цвета подстраиваются под обложку трека' },
  { id: 'plum-nocturne', name: 'Фиолетовая', desc: 'Тёмный фон и сиреневые акценты' },
  { id: 'copper-hour', name: 'Жёлто-оранжевая', desc: 'Тёмный фон с жёлтым и оранжевым' },
  { id: 'forest-rain', name: 'Зелёная', desc: 'Тёмно-зелёный фон с мятным' },
  { id: 'abyssal-tide', name: 'Голубая', desc: 'Тёмный морской фон и светло-голубые акценты' },
  { id: 'ember-rose', name: 'Розовая', desc: 'Бордовый фон и розовые акценты' },
  { id: 'soft-mocha', name: 'Бежевая', desc: 'Светлый фон и коричневые акценты' },
  { id: 'blue-hour', name: 'Синяя', desc: 'Глубокий синий фон и яркие синие акценты' },
  { id: 'custom', name: 'Своя тема', desc: 'Соберите свою палитру' },
];


const DYN_VARS = ['--bg-rgb', '--bg2-rgb', '--surface-bg', '--surface-bg2', '--accent-rgb', '--accent2-rgb', '--on-accent'];

const CUSTOM_THEME_KEY = 'interplay-custom-theme';
const CUSTOM_THEME_DEFAULT = { backdrop: '#0b0e16', panel: '#171d2b', accent: '#819bf8', accent2: '#a388e9' };
const CUSTOM_THEME_LABELS = { backdrop: 'Фон', panel: 'Панели', accent: 'Основной акцент', accent2: 'Второй акцент' };
const paletteHex = /^[#][0-9a-f]{6}$/i;
const paletteRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

function cleanCustomPalette(values) {
  return Object.fromEntries(Object.entries(CUSTOM_THEME_DEFAULT).map(([key, fallback]) => [
    key, typeof values?.[key] === 'string' && paletteHex.test(values[key]) ? values[key].toLowerCase() : fallback,
  ]));
}
let customThemePalette = cleanCustomPalette(store.json(CUSTOM_THEME_KEY, {}));
const readCustomPalette = () => ({ ...customThemePalette });

function contrastingInk(hex) {
  const [r, g, b] = paletteRgb(hex).map(v => {
    const s = v / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b >= .179;
}

const CUSTOM_THEME_VARS = ['--ink-rgb', '--blob-a', '--blob-b', '--blob-c', '--panel-ink'];
const THEME_INLINE_VARS = [...DYN_VARS, ...CUSTOM_THEME_VARS];

function paintCustomPalette(values) {
  const { backdrop, panel, accent, accent2 } = values;
  const [bg, surface, first, second] = [backdrop, panel, accent, accent2].map(hex => paletteRgb(hex).join(' '));
  const colors = {
    '--bg-rgb': bg, '--bg2-rgb': surface, '--surface-bg': backdrop, '--surface-bg2': panel,
    '--accent-rgb': first, '--accent2-rgb': second,
    '--ink-rgb': contrastingInk(panel) ? '12 16 24' : '248 250 255',
    '--panel-ink': contrastingInk(backdrop) ? '12 16 24' : '248 250 255',
    '--on-accent': contrastingInk(accent) ? '#06080d' : '#ffffff',
    '--blob-a': first, '--blob-b': second, '--blob-c': surface,
  };
  Object.entries(colors).forEach(([key, value]) => root.style.setProperty(key, value));
  document.dispatchEvent(new Event('interplay-palette'));
}
function paintCustomThumbnail(tile, values) {
  if (!tile) return;
  const { backdrop, panel, accent, accent2 } = values;
  for (const [key, value] of Object.entries({
    '--tile-bg': panel, '--tile-chrome': backdrop, '--tile-line': accent + '7a', '--tile-a': accent, '--tile-b': accent2,
  })) tile.style.setProperty(key, value);
}
function saveCustomPalette(values) {
  customThemePalette = cleanCustomPalette(values);
  store.setJson(CUSTOM_THEME_KEY, customThemePalette);
  paintCustomThumbnail(themeGrid.querySelector('[data-theme-id="custom"]'), customThemePalette);
}

function customEditorMarkup() {
  const fields = Object.entries(CUSTOM_THEME_LABELS).map(([key, label]) =>
    '<label class="theme-color"><span>' + label + '</span><input type="color" data-theme-color="' +
    key + '" value="' + CUSTOM_THEME_DEFAULT[key] + '">' +
    '<output aria-hidden="true">' + CUSTOM_THEME_DEFAULT[key].toUpperCase() + '</output></label>'
  ).join('');
  return '<div class="theme-editor-head"><div><strong>Своя палитра</strong><small>Цвет текста подбирается автоматически.</small></div>' +
    '<button type="button" class="pill" data-theme-reset>Сбросить цвета</button></div>' +
    '<div class="theme-color-grid">' + fields + '</div>';
}

function connectCustomEditor(editor, onInput, onChange = onInput) {
  const fields = [...editor.querySelectorAll('[data-theme-color]')];
  let values = readCustomPalette();
  const sync = (next = readCustomPalette()) => {
    values = cleanCustomPalette(next);
    for (const field of fields) {
      field.value = values[field.dataset.themeColor];
      field.nextElementSibling.textContent = field.value.toUpperCase();
    }
  };
  editor.addEventListener('input', event => {
    if (!fields.includes(event.target)) return;
    const field = event.target;
    if (!paletteHex.test(field.value)) return;
    values[field.dataset.themeColor] = field.value;
    field.nextElementSibling.textContent = field.value.toUpperCase();
    onInput({ ...values });
  });
  editor.addEventListener('change', event => {
    if (fields.includes(event.target)) onChange({ ...values });
  });
  editor.querySelector('[data-theme-reset]').onclick = () => {
    sync(CUSTOM_THEME_DEFAULT);
    onInput({ ...values });
    onChange({ ...values });
  };
  sync();
  return sync;
}


$('themeGrid').innerHTML = THEMES.map((t) => `
  <button type="button" class="theme-card" aria-pressed="false" data-theme-id="${t.id}">
    <span class="theme-swatch" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="theme-copy">
      <span class="theme-name">${t.name}</span>
      <span class="theme-desc">${t.desc}</span>
    </span>
    <span class="theme-check" aria-hidden="true">${ic('check')}</span>
  </button>`).join('');

const themeGrid = $('themeGrid');
function bindSettingsFold(fold) {
  const summary = fold.querySelector('summary');
  const body = fold.querySelector('.theme-fold-body');
  let active;
  const targetOpen = () => fold.open && !fold.hasAttribute('data-fold-closing');
  const reset = (open = targetOpen()) => {
    active?.cancel();
    active = null;
    body.style.removeProperty('overflow');
    body.inert = false;
    fold.removeAttribute('data-fold-closing');
    fold.open = open;
  };
  fold.dataset.animatedFold = '';
  summary.addEventListener('click', event => {
    event.preventDefault();
    const open = !targetOpen();
    if (!motionEnabled() || !body.animate) return reset(open);
    const start = fold.open ? body.getBoundingClientRect().height : 0;
    const opacity = fold.open ? getComputedStyle(body).opacity : 0;
    active?.cancel();
    fold.open = true;
    fold.toggleAttribute('data-fold-closing', !open);
    body.inert = !open;
    body.style.overflow = 'clip';
    const end = open ? body.getBoundingClientRect().height : 0;
    if (Math.abs(end - start) < 1) return reset(open);
    const animation = tryAnimate(body,
      [{height: start + 'px', opacity}, {height: end + 'px', opacity: open ? 1 : .22}],
      {duration: open ? 310 : 255, easing: 'cubic-bezier(.25,.8,.25,1)', fill: 'both'});
    if (!animation) return reset(open);
    active = animation;
    animation.finished.then(() => {
      if (active === animation) reset(open);
    }, () => {});
  });
  document.addEventListener('interplay-motion', () => {
    if (active && !motionEnabled()) reset();
  });
  return {reset, targetOpen};
}
const settingsThemeFold = $('settingsThemeFold');
bindSettingsFold(settingsThemeFold);
settingsThemeFold.open = store.str('interplay-theme-list-open', 'true') === 'true';
settingsThemeFold.addEventListener('toggle', () => {
  store.setStr('interplay-theme-list-open', String(settingsThemeFold.open));
});
const customThemeEditor = $('customThemeEditor');
const customThemeSlot = $('customThemeSlot');
const settingsScroller = $('settingsPage');
let settingsScrollIdle;
let editorScrollPending = false;
let editorScrollTimer = 0;
const settingsReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
settingsScroller.addEventListener('scroll', () => {
  settingsScroller.classList.add('settings-scrolling');
  clearTimeout(settingsScrollIdle);
  settingsScrollIdle = setTimeout(() => settingsScroller.classList.remove('settings-scrolling'), 140);
}, { passive: true });

function showSettingsThemeEditor(open, reveal) {
  const wasOpen = customThemeSlot.classList.contains('is-open');
  customThemeSlot.inert = !open;
  customThemeSlot.setAttribute('aria-hidden', String(!open));
  customThemeSlot.classList.toggle('is-open', open);
  clearTimeout(editorScrollTimer);
  editorScrollPending = open && reveal && !wasOpen && motionEnabled();
  if (open && reveal && !editorScrollPending) {
    requestAnimationFrame(scrollToThemeEditor);
  } else if (editorScrollPending) {
    // A canceled/missing CSS transition must not leave the editor below the viewport.
    editorScrollTimer = setTimeout(finishThemeEditorReveal, 420);
  }
}
function scrollToThemeEditor() {
  if (S.nav !== 'settings' || !settingsThemeFold.open || !customThemeSlot.classList.contains('is-open')) return;
  const block = customThemeSlot.offsetHeight > settingsScroller.clientHeight - 16 ? 'start' : 'nearest';
  customThemeSlot.scrollIntoView({ block, behavior: motionEnabled() ? 'smooth' : 'instant' });
}
function finishThemeEditorReveal() {
  if (!editorScrollPending) return;
  clearTimeout(editorScrollTimer);
  editorScrollPending = false;
  scrollToThemeEditor();
}
customThemeSlot.addEventListener('transitionend', event => {
  if (event.target === customThemeSlot && event.propertyName === 'grid-template-rows') finishThemeEditorReveal();
});
settingsReducedMotion.addEventListener?.('change', () => {
  if (!motionEnabled()) finishThemeEditorReveal();
});
document.addEventListener('interplay-motion', () => {
  if (!motionEnabled()) finishThemeEditorReveal();
});
customThemeEditor.innerHTML = customEditorMarkup();
const syncSettingsPalette = connectCustomEditor(customThemeEditor, values => {
  paintCustomThumbnail(themeGrid.querySelector('[data-theme-id="custom"]'), values);
  if (root.dataset.theme === 'custom') paintCustomPalette(values);
}, saveCustomPalette);
paintCustomThumbnail(themeGrid.querySelector('[data-theme-id="custom"]'), customThemePalette);

let selectedTheme = null;
let themeFrame = 0;
let pendingTheme = null;

function applyTheme(id, revealEditor = false) {
  const candidate = id === 'arctic-pearl' ? 'frosted-alabaster' : id;
  const resolved = THEMES.some(theme => theme.id === candidate) ? candidate : DEFAULT_THEME;
  if (selectedTheme && S.theme === resolved && resolved !== 'custom') return;
  if (selectedTheme) {
    selectedTheme.classList.remove('selected');
    selectedTheme.setAttribute('aria-pressed', 'false');
  }
  THEME_INLINE_VARS.forEach(v => root.style.removeProperty(v));
  S.theme = resolved;
  root.dataset.theme = resolved;

  selectedTheme = themeGrid.querySelector(`[data-theme-id="${resolved}"]`);
  selectedTheme.classList.add('selected');
  selectedTheme.setAttribute('aria-pressed', 'true');
  $('settingsThemeCurrent').textContent = THEMES.find(theme => theme.id === resolved).name;
  showSettingsThemeEditor(resolved === 'custom', revealEditor);
  if (resolved === 'custom') {
    syncSettingsPalette();
    paintCustomPalette(customThemePalette);
  }
  if (resolved === 'dynamic' && S.track) paintDynamicColors(S.track);
  store.setStr('glass-theme', resolved);
  document.dispatchEvent(new Event('interplay-palette'));
}

themeGrid.addEventListener('click', e => {
  const card = e.target.closest('.theme-card');
  if (!card) return;
  pendingTheme = card.dataset.themeId;
  if (themeFrame) return;
  themeFrame = requestAnimationFrame(() => {
    themeFrame = 0;
    const next = pendingTheme;
    if (window.transitionInterplayTheme) window.transitionInterplayTheme(() => applyTheme(next, true), next !== S.theme);
    else applyTheme(next, true);
  });
});

const fontOptions = $('interfaceFontOptions');
const interfaceFonts = {
  manrope: 'Manrope', pixelify: 'Pixelify Sans', comfortaa: 'Comfortaa',
  'roboto-condensed': 'Roboto Condensed', oswald: 'Oswald', 'russo-one': 'Russo One',
};
function applyInterfaceFont(id) {
  const valid = Object.hasOwn(interfaceFonts, id) ? id : 'manrope';
  root.dataset.interfaceFont = valid;
  $('settingsFontCurrent').textContent = interfaceFonts[valid];
  for (const button of fontOptions.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.interfaceFont === valid));
  }
}
applyInterfaceFont(store.str('interplay-interface-font', 'manrope'));
fontOptions.addEventListener('click', event => {
  const button = event.target.closest('[data-interface-font]');
  if (!button) return;
  const id = button.dataset.interfaceFont;
  applyInterfaceFont(id);
  store.setStr('interplay-interface-font', id);
});

function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  let h = 0, s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, s, l];
}
function hsl2rgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
// Quantize the same thumbnail once, without another fetch or a per-frame pixel read.
function coverPalette(pixels) {
  const clusters = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    let c = clusters.get(key);
    if (!c) clusters.set(key, c = {sum:[0,0,0], n:0});
    c.sum[0] += r; c.sum[1] += g; c.sum[2] += b; c.n++;
  }
  const candidates = Array.from(clusters.values(), ({sum, n}) => {
    const rgb = sum.map(channel => Math.round(channel / n));
    const [, saturation, light] = rgb2hsl(...rgb);
    return {rgb, weight: Math.sqrt(n) * (.22 + saturation) * (1 - Math.abs(2 * light - 1))};
  }).sort((a,b) => b.weight - a.weight);
  const palette = [];
  for (const {rgb} of candidates) {
    if (palette.some(c => Math.hypot(c[0]-rgb[0], c[1]-rgb[1], c[2]-rgb[2]) < 72)) continue;
    palette.push(rgb);
    if (palette.length === 3) break;
  }
  return palette.length > 1 ? palette : palette[0] || null;
}
// Hue density, not a random title hash or the average of conflicting colors.
function dominantCoverColor(pixels) {
  const count=36, histogram=new Float64Array(count);
  let total=0, sumR=0, sumG=0, sumB=0, chroma=0;
  for(let i=0;i<pixels.length;i+=4) {
    const alpha=pixels[i+3]/255;
    if(alpha<.5)continue;
    const r=pixels[i], g=pixels[i+1], b=pixels[i+2];
    total+=alpha;sumR+=r*alpha;sumG+=g*alpha;sumB+=b*alpha;
    const [h,s,l]=rgb2hsl(r,g,b);
    if(s<.14||l<.06||l>.96)continue;
    const weight=alpha*s*(.35+.65*(1-Math.abs(2*l-1)));
    histogram[Math.floor(h/10)%count]+=weight;chroma+=weight;
  }
  if(!total)return null;
  if(chroma<total*.055){
    const gray=Math.round((sumR*.299+sumG*.587+sumB*.114)/total);
    return [gray,gray,gray];
  }
  let best=0, score=-1;
  for(let i=0;i<count;i++){
    const mass=histogram[i]+.85*(histogram[(i+1)%count]+histogram[(i+count-1)%count])+
      .5*(histogram[(i+2)%count]+histogram[(i+count-2)%count]);
    if(mass>score){best=i;score=mass}
  }
  const center=best*10+5;
  let r=0,g=0,b=0,w=0;
  for(let i=0;i<pixels.length;i+=4){
    const alpha=pixels[i+3]/255;
    if(alpha<.5)continue;
    const [h,s,l]=rgb2hsl(pixels[i],pixels[i+1],pixels[i+2]);
    const d=Math.abs(((h-center+540)%360)-180);
    if(d>35||s<.14||l<.06||l>.96)continue;
    const weight=alpha*s*(.35+.65*(1-Math.abs(2*l-1)));
    r+=pixels[i]*weight;g+=pixels[i+1]*weight;b+=pixels[i+2]*weight;w+=weight;
  }
  return w?[Math.round(r/w),Math.round(g/w),Math.round(b/w)]:null;
}
function sampleImagePixels(url, deadline=1800) {
  return new Promise(resolve=>{
    const img=new Image();
    img.crossOrigin='anonymous';img.decoding='async';
    let done=false;
    const finish=value=>{
      if(done)return; done=true;clearTimeout(timer);
      img.onload=img.onerror=null;resolve(value);
    };
    const timer=setTimeout(()=>finish(null),deadline);
    img.onload=()=>{
      try {
        const c=document.createElement('canvas');c.width=c.height=24;
        const ctx=c.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(img,0,0,24,24);
        const pixels=ctx.getImageData(0,0,24,24).data;
        const average=dominantCoverColor(pixels);
        finish(average?{average,palette:coverPalette(pixels)}:null);
      } catch {finish(null)}
    };
    img.onerror=()=>finish(null);img.src=url;
  });
}
async function sampleCoverColor(url, allowNative=false) {
  const direct=await sampleImagePixels(url);
  if(direct||!allowNative||musicOffline())return direct;
  // Only the native, bounded artwork command can fetch this HTTPS resource.
  try{
    const parsed=new URL(url,location.href);
    if(parsed.protocol!=='https:')return null;
    const data=await invoke('cover_image_data',{url:parsed.href});
    if(typeof data==='string'&&data.length<=3e6&&/^data:image\/(?:jpeg|png|webp|gif|avif);base64,/i.test(data))
      return await sampleImagePixels(data);
  }catch{}
  return null;
}
const coverColors=new Map();
function cachedCoverColor(url, allowNative=root.dataset.theme==='dynamic') {
  if(!url)return null;
  const key=(allowNative?'native:':'web:')+url;
  if(!coverColors.has(key)){
    if(coverColors.size>=48)coverColors.delete(coverColors.keys().next().value);
    const color=sampleCoverColor(url,allowNative);
    coverColors.set(key,color);
    color.then(value=>{
      if(!value&&coverColors.get(key)===color)coverColors.delete(key);
    });
  }
  return coverColors.get(key);
}
let currentArtworkURL='', paletteTrack=null, dynamicPaletteRevision=0;
function dynamicPalette(rgb) {
  let [h,s]=rgb?rgb2hsl(...rgb):[0,0,0];
  const neutral=s<.075;
  s=neutral?0:clamp(s,.24,.82);
  const accent=neutral?[213,213,213]:hsl2rgb(h,s,.68);
  const accent2=neutral?[160,160,160]:hsl2rgb(h+12,s*.92,.66);
  const bg=neutral?[8,8,8]:hsl2rgb(h,Math.min(s,.58)*.76,.08);
  const bg2=neutral?[22,22,22]:hsl2rgb(h+7,Math.min(s,.66)*.79,.17);
  const lum=accent.map(c=>{const x=c/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4})
    .reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
  root.style.setProperty('--accent-rgb',accent.join(' '));
  root.style.setProperty('--accent2-rgb',accent2.join(' '));
  root.style.setProperty('--bg-rgb',bg.join(' '));
  root.style.setProperty('--bg2-rgb',bg2.join(' '));
  root.style.setProperty('--surface-bg','rgb('+bg.join(' ')+')');
  root.style.setProperty('--surface-bg2','rgb('+bg2.join(' ')+')');
  root.style.setProperty('--on-accent',lum>.179?'#080808':'#ffffff');
  document.dispatchEvent(new Event('interplay-palette'));
}
async function paintDynamicColors(track, artworkURL=currentArtworkURL||track?.cover) {
  if(root.dataset.theme!=='dynamic'||!track||S.track!==track)return;
  const revision=++dynamicPaletteRevision;
  if(paletteTrack!==track||!root.style.getPropertyValue('--accent-rgb')){
    paletteTrack=track;dynamicPalette(null);
  }
  let sampled=await cachedCoverColor(artworkURL,true);
  if(revision!==dynamicPaletteRevision||root.dataset.theme!=='dynamic'||S.track!==track)return;
  if(!sampled&&track.cover&&track.cover!==artworkURL){
    sampled=await cachedCoverColor(track.cover,true);
    if(revision!==dynamicPaletteRevision||root.dataset.theme!=='dynamic'||S.track!==track)return;
  }
  dynamicPalette(sampled?.average||null);
}

/* ───────────── Данные: лайки, плейлисты, настройки ───────────── */
S.liked = store.json('glass-liked-tracks', []);
S.playlists = store.json('glass-custom-playlists', []);
S.recent = store.json('vx-recent', []);
if (!Array.isArray(S.liked)) S.liked = [];
if (!Array.isArray(S.playlists)) S.playlists = [];
if (!Array.isArray(S.recent)) S.recent = [];

const likedKeys = new Set(S.liked.map(keyOf));
const isLiked = (t) => !!t && likedKeys.has(keyOf(t));
const findPlaylist = (id) => S.playlists.find((p) => String(p.id) === String(id));
const playlistCover = (pl) => pl?.cover || pl?.tracks.find((t) => t.cover)?.cover || null;

// Match recordings, not playlist positions. Keep the existing artwork on each copy.
function fillPlaylistCovers(tracks, sources = [S.liked, ...S.playlists.map(p => p.tracks), S.search]) {
  const missing = new Map();
  for (const t of tracks) {
    if (t.cover) continue;
    const key = keyOf(t);
    if (!missing.has(key)) missing.set(key, []);
    missing.get(key).push(t);
  }
  if (!missing.size) return false;
  let changed = false;
  function apply(t) {
    if (!t?.cover) return;
    for (const target of missing.get(keyOf(t)) || []) {
      if (target.cover || (target.duration && t.duration && Math.abs(target.duration-t.duration)>2)) continue;
      target.cover = t.cover;
      changed = true;
    }
  }
  for (const key of missing.keys()) apply(savedFiles.get(key)?.track);
  for (const list of sources) for (const t of list) apply(t);
  return changed;
}

const persistArtwork = debounce(() => {
  store.setJson('glass-custom-playlists', S.playlists);
  store.setJson('glass-liked-tracks', S.liked);
}, 500);
const artworkRows = new Set(), artworkAttempts = new WeakMap();
let activeArtworkLookups = 0;
const missingArtwork = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (isIntersecting) artworkRows.add(target);
    else artworkRows.delete(target);
  }
  loadPlaylistArtwork();
}, {root:el.list});

function loadPlaylistArtwork() {
  while (activeArtworkLookups < 2 && artworkRows.size) {
    const row = artworkRows.values().next().value;
    artworkRows.delete(row);
    missingArtwork.unobserve(row);
    if (!playlistView() || row.parentElement !== el.list || musicOffline()) continue;
    const t = S.rendered[+row.dataset.idx];
    if (!t?.author || !t.title || t.localId || (artworkAttempts.get(t) || 0) > Date.now()) continue;
    artworkAttempts.set(t, Date.now()+300000);
    const old = t.cover;
    activeArtworkLookups++;
    invoke('playlist_artwork',{artist:t.author,title:t.title,duration:Math.round(t.duration || 0)})
      .then(url => {
        if (!url || url === old || t.cover !== old) return;
        const img = new Image();
        img.alt = '';
        img.onload = () => {
          if (t.cover !== old) return;
          t.cover = url;
          persistArtwork();
          for (const item of mountedTrackRows.get(keyOf(t)) || []) {
            if (S.rendered[+item.dataset.idx] === t) item.querySelector('.t-cover')?.replaceChildren(img.cloneNode());
          }
          if (S.track === t) paintCover(url);
        };
        img.src = url;
      }).catch(() => {}).finally(() => { activeArtworkLookups--; loadPlaylistArtwork(); });
  }
}
el.list.addEventListener('error', event => {
  if (playlistView() && event.target.matches?.('.t-cover img')) {
    const row = event.target.closest('.track-item');
    if (row) missingArtwork.observe(row);
  }
}, true);

function updateBadge() {
  $('totalPlaylistsBadge').textContent = String(2 + S.playlists.length);
  waveLibraryChanged();
}
function saveLiked() {
  store.setJson('glass-liked-tracks', S.liked);
  waveLibraryChanged();
}
function savePlaylists() { const saved = store.setJson('glass-custom-playlists', S.playlists); updateBadge(); return saved; }

function toggleLike(track) {
  if (!track) return;
  const k = keyOf(track), i = S.liked.findIndex((x) => keyOf(x) === k);
  if (i >= 0) {
    S.liked.splice(i, 1);
    likedKeys.delete(k);
  } else {
    if (window.studio?.allowed(track)===false) window.studio.includeTrack(track);
    S.liked.unshift({...track,addedAt:Date.now()});
    likedKeys.add(k);
  }
  saveLiked();
  if (S.track && k === keyOf(S.track)) syncAndroidNotification(!audio.paused);
  syncLikeUI(k);
  toast(i >= 0 ? 'Убрано из лайкнутых' : 'Добавлено в лайкнутые', 'heart');
}

function togglePlaylistTrack(plId, track) {
  const pl = findPlaylist(plId);
  if (!pl || !track) return false;
  const k = keyOf(track), i = pl.tracks.findIndex((x) => keyOf(x) === k);
  if (i >= 0) pl.tracks.splice(i, 1); else pl.tracks.unshift({...track,addedAt:Date.now()});
  savePlaylists();
  toast(i >= 0 ? `Убрано из «${pl.name}»` : `Добавлено в «${pl.name}»`, i >= 0 ? 'trash' : 'check');
  if (S.nav === 'pl_' + pl.id) renderList();
  return true;
}

function pushRecent(q) {
  S.recent = [q, ...S.recent.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  store.setJson('vx-recent', S.recent);
}

/* Настройки */
const chkStop = $('chkStopAtEnd'), chkEco = $('chkEcoMode'), chkLive = $('chkLiveSearch');
const chkNormalize = $('chkNormalize');
chkStop.checked = store.str('opt-stop-end', 'true') !== 'false';
chkLive.checked = store.str('opt-live-search', 'true') !== 'false';
chkEco.checked = store.str('opt-eco-mode', 'false') === 'true';
if (chkNormalize) chkNormalize.checked = store.str('opt-normalize', 'true') !== 'false';

document.body.classList.toggle('eco-mode', chkEco.checked);
syncInterfaceMotion();
chkStop.onchange = () => store.setStr('opt-stop-end', String(chkStop.checked));
chkLive.onchange = () => store.setStr('opt-live-search', String(chkLive.checked));
chkEco.onchange = () => {
  store.setStr('opt-eco-mode', String(chkEco.checked));
  document.body.classList.toggle('eco-mode', chkEco.checked);
  syncInterfaceMotion();
};
if (chkNormalize) chkNormalize.onchange = () => {
  store.setStr('opt-normalize', String(chkNormalize.checked));
  updateCompressorState();
};

/* Сворачиваемое меню */
const sidebar = $('sidebar');
sidebar.classList.toggle('collapsed', store.str('glass-sidebar-collapsed', 'false') === 'true');
// Let the saved initial state paint before enabling transitions; user toggles
// then use the browser's native layout animation for the whole flex row.
requestAnimationFrame(() => requestAnimationFrame(() => sidebar.classList.add('motion-ready')));
$('btnToggleSidebar').onclick = () => {
  sidebar.classList.toggle('collapsed');
  store.setStr('glass-sidebar-collapsed', String(sidebar.classList.contains('collapsed')));
};

/* ───────────── Список треков ───────────── */
function baseList() {
  if (S.nav === 'history') return S.historyQueries ? [] : window.studio.recentTracks();
  if (S.nav === 'search') return S.search;
  if (S.nav === 'wave') return S.dailyMode ? S.daily : S.wave;
  if (S.nav === 'liked') return S.liked;
  if (S.nav === 'offline') return localTracks();
  if (S.nav.startsWith('pl_')) return findPlaylist(S.nav.slice(3))?.tracks ?? [];
  return [];
}
function visibleList() {
  const list = window.studio?.sorted(baseList()) ?? baseList();
  const f = el.filter.value.trim().toLowerCase();
  if (!f || S.nav === 'search' || S.nav === 'wave') return list;
  const words = queryKey(f).split(' ');
  return list.filter(t => { const label = searchLabel(t); return words.every(w => label.includes(w)); });
}

function rowHtml(t, i, curKey, recommendationContext = S.nav === 'wave') {
  const key = keyOf(t);
  const active = curKey && key === curKey;
  const cover = t.cover ? `<img src="${esc(t.cover)}" loading="lazy" decoding="async" alt="">` : ic('note');
  const recommendationLabel = recommendationContext ? RecommendationPolicy.sourceLabel(t) : '';
  const offline = !recommendationLabel && savedFiles.has(key) ? '<span class="file-mark" role="img" aria-label="Доступно офлайн">' + ic('check') + '</span>'
    : pendingFiles.has(key) ? '<span class="file-mark pending" aria-label="Скачивание">' + ic('download') + '</span>' : '';
  const selectedLabel = S.nav === 'search' && S.searchProvider !== 'all' && searchSourceMatches(t, S.searchProvider)
    ? searchSourceLabel(S.searchProvider) : '';
  const metadataLabel = !t.stream_url && S.nav === 'search'
    ? (t.source === 'spotify' ? 'Spotify (каталог)' : t.source === 'yandex' ? 'Яндекс Музыка (каталог)' : '') : '';
  const label = recommendationLabel || selectedLabel || metadataLabel || (Object.hasOwn(SRC_LABEL, t.source) ? SRC_LABEL[t.source] :
    t.localId ? 'Из файлов' : savedFiles.has(key) ? 'Скачано' : '');
  const sourceHint = recommendationLabel ? ' title="Каталог · фактический источник аудио"' : metadataLabel ? ' title="Метаданные каталога; аудио подбирается из доступных источников"' : '';
  const wideChip = label ? '<span class="src-chip src-chip-wide"'+sourceHint+'>' + esc(label) + '</span>' : '';
  const compactChip = label ? '<span class="src-chip src-chip-compact"'+sourceHint+'>' + esc(label) + '</span>' : '';
  return `<li class="track-item${active ? ' active' : ''}${active && !audio.paused ? ' is-playing' : ''}" data-idx="${i}">
    <div class="t-num"><span class="n">${i + 1}</span><i class="eqbars"><b></b><b></b><b></b></i></div>
    <div class="t-cover track-play" role="button" tabindex="0" aria-label="Открыть трек «${esc(t.title)}»">${cover}</div>
    <div class="t-meta"><span class="item-title">${esc(t.title)}</span><span class="item-author">${offline}${esc(t.author)}</span>${compactChip}</div>
    ${wideChip}
    <span class="t-dur">${t.duration ? fmt(t.duration) : ''}</span>
    <div class="track-actions">
      <button type="button" class="mini-btn${likedKeys.has(key) ? ' liked' : ''}" data-act="like" aria-label="В лайкнутые">${ic('heart')}</button>
      <button type="button" class="mini-btn" data-act="playlist" aria-label="Добавить в плейлист">${ic('plus')}</button>
      <button type="button" class="mini-btn" data-act="more" aria-label="Действия с треком">${ic('dots')}</button>
    </div></li>`;
}

function emptyHtml() {
  const filtering = el.filter.value.trim() && S.nav !== 'search';
  if (filtering) return emptyBlock('search', 'Нет совпадений', 'Попробуйте другой запрос.');
  switch (S.nav) {
    case 'search':
      if (S.query && S.searching) return emptyBlock('search', 'Ищем треки…', 'Проверяем доступные музыкальные каталоги.');
      if (S.query && S.searchCompleted && S.searchProvider !== 'all') return emptyBlock('search', 'Ничего не нашлось',
        'Не найдены треки в источнике «' + esc(searchSourceLabel(S.searchProvider)) + '».',
        '<button type="button" id="btnSearchAllSources" class="search-source search-all-fallback">Искать во всех источниках</button>');
      if (S.query && S.searchCompleted) return emptyBlock('search', 'Ничего не нашлось', 'Попробуйте изменить запрос.');
      if (S.query) return emptyBlock('search', 'Готово к поиску', 'Нажмите «Найти», чтобы выполнить поиск.');
      return emptyBlock('note', 'Что послушаем?', 'Введите название трека или исполнителя.');
    case 'history':
      if (!S.historyQueries) return emptyBlock('clock', 'Пока нет прослушиваний', 'Здесь появятся треки, которые вы включали.');
      return S.recent.length
        ? '<li class="history-queries">' + S.recent.map(q => '<span class="recent-chip"><button type="button" class="chip" data-q="' + esc(q) + '">' +
          ic('clock') + '<span>' + esc(q) + '</span></button><button type="button" data-remove-query="' + esc(q) +
          '" aria-label="Удалить запрос «' + esc(q) + '»">' + ic('x') + '</button></span>').join('') + '</li>'
        : emptyBlock('search', 'Пока нет запросов', 'Здесь появятся ваши последние поисковые запросы.');
    case 'offline': return emptyBlock('download', 'Музыка без интернета', 'Нажмите «Скачать трек» в плеере или добавьте аудиофайлы в свой плейлист.');
    case 'liked': return emptyBlock('heart', 'Здесь пока пусто', 'Нажмите на сердце рядом с треком, чтобы он появился здесь.');
    case 'wave': return S.dailyMode
      ? emptyBlock('shuffle', 'Микс пока пуст', musicOffline() ? 'Нет скачанных треков. Подключитесь к сети и откройте микс снова.' : !wavePlan('personal').artists.size ? 'Поставьте лайки любимым трекам или послушайте их.' : 'Не нашли проверенных треков по вашему вкусу. Попробуйте позже.')
      : musicOffline()
        ? emptyBlock('wave', 'Для новой волны нужна сеть', 'Скачанные треки доступны в разделе «На устройстве».')
        : emptyBlock('wave', 'Новых треков пока нет', 'Нажмите «Обновить волну», чтобы подобрать другие треки.');
    default: return emptyBlock('note', 'Плейлист пуст', 'Нажмите «Из файлов» или добавьте трек через меню «⋯».');
  }
}
const emptyBlock = (icon, title, text, extra = '') =>
  `<li class="empty">${ic(icon)}<h3>${title}</h3><p>${text}</p>${extra ? `<div class="chips">${extra}</div>` : ''}</li>`;

function setLoading(text = '') {
  S.rendered = [];
  resetRowIndex();
  $('btnPlayList').hidden = true;
  el.list.innerHTML = '<li class="skel"><i></i><i></i><div><i></i><i></i></div></li>'.repeat(7);
  $('viewSub').textContent = text;
}

let renderedNav, lastCatalogRows = [];
// Index only mounted rows. Play/pause and a single like no longer walk
// the entire playlist (including thousands of off-screen tracks).
const mountedTrackRows = new Map();
let activeTrackRows = [];
function resetRowIndex() {
  missingArtwork.disconnect();
  artworkRows.clear();
  mountedTrackRows.clear();
  activeTrackRows = [];
}
function indexTrackRows(list) {
  resetRowIndex();
  const rows = el.list.children;
  for (let i=0; i<list.length && i<rows.length; i++) {
    const row=rows[i];
    if (!row.classList.contains('track-item')) continue;
    const key=keyOf(list[i]);
    let matches=mountedTrackRows.get(key);
    if (!matches) mountedTrackRows.set(key, matches=[]);
    matches.push(row);
    if (playlistView() && !list[i].cover && !list[i].localId) missingArtwork.observe(row);
    if (row.classList.contains('active')) activeTrackRows.push(row);
  }
}
function paintActiveRows(curKey) {
  const next=mountedTrackRows.get(curKey) || [];
  for (const row of activeTrackRows) {
    if (!next.includes(row)) row.classList.remove('active','is-playing');
  }
  for (const row of next) {
    if (row.parentElement !== el.list) continue;
    row.classList.add('active');
    row.classList.toggle('is-playing', !audio.paused);
  }
  activeTrackRows=next;
}
function renderList(catalogUpdate = false) {
  const list = visibleList();
  if (playlistView() && fillPlaylistCovers(list)) persistArtwork();
  const sameList = renderedNav === S.nav && el.list.firstElementChild?.classList.contains('track-item');
  const existing = motionEnabled() && sameList ? new Set(S.rendered.slice(0, 32).map(keyOf)) : null;
  renderedNav = S.nav;
  S.rendered = list;
  syncWaveButton();
  if (S.nav === 'wave' && !S.dailyMode && window.waveScreen) {
    el.list.replaceChildren();
    resetRowIndex();
    lastCatalogRows = [];
    return;
  }
  $('btnPlayList').hidden = !list.length || (S.nav === 'wave' && !S.dailyMode);
  $('btnClearFilter').hidden = !el.filter.value;
  const curKey = S.track ? keyOf(S.track) : '';
  // Preserve already displayed covers while a catalogue supplies additional tracks.
  if (!list.length) el.list.innerHTML = emptyHtml();
  else if (catalogUpdate === true && sameList && (S.nav === 'wave' || S.nav === 'search')) {
    const rows = el.list.children;
    while (rows.length > list.length) el.list.lastElementChild.remove();
    const count = rows.length;
    for (let i = 0; i < count; i++) {
      const t = list[i], old = lastCatalogRows[i];
      if (!old || old.title !== t.title || old.author !== t.author || old.localId !== t.localId ||
          old.cover !== t.cover || old.duration !== t.duration || old.source !== t.source) {
        rows[i].outerHTML = rowHtml(t, i, curKey);
      }
    }
    if (count < list.length) el.list.insertAdjacentHTML('beforeend', list.slice(count).map((t, i) => rowHtml(t, count+i, curKey)).join(''));
  } else el.list.innerHTML = list.map((t, i) => rowHtml(t, i, curKey)).join('');
  indexTrackRows(list);
  paintActiveRows(curKey);
  lastCatalogRows = (S.nav === 'wave' || S.nav === 'search') ? list.slice() : [];
  if (motionEnabled()) revealItems(Array.from({length: Math.min(12, el.list.children.length)}, (_, i) => el.list.children[i]).filter((_, i) =>
    existing ? list[i] && !existing.has(keyOf(list[i])) : true));
  const n = list.length;
  const sub = $('viewSub');
  sub.textContent = n ? `${n} ${plural(n, 'трек', 'трека', 'треков')}` : '';
  if (n && sub.dataset.reason) {
    const reason = document.createElement('span');
    reason.textContent = sub.dataset.reason;
    sub.prepend(reason,' • ');
  }
}
const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return m > 10 && m < 15 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c; };

function isCurrentWave() {
  return S.personalWaveQueue && S.track && S.wave.some(t => keyOf(t) === keyOf(S.track));
}
function syncWaveButton() {
  window.waveScreen?.sync();
}
function markActive() {
  syncWaveButton();
  window.studio?.markDiscoveryTrack();
  paintActiveRows(S.track ? keyOf(S.track) : '');
}

function syncLikeUI(changedKey) {
  window.waveScreen?.sync();
  el.like.classList.toggle('liked', isLiked(S.track));
  window.studio?.markDiscoveryTrack(true);
  if (S.nav === 'liked') { renderList(); return; }
  if (S.nav === 'playlists') renderPlaylistsGrid();
  const updateRows = (key, rows) => {
    const liked=likedKeys.has(key);
    for (const row of rows) {
      if (row.parentElement === el.list) row.querySelector('[data-act="like"]')?.classList.toggle('liked', liked);
    }
  };
  if (changedKey !== undefined) updateRows(changedKey, mountedTrackRows.get(changedKey) || []);
  else for (const [key, rows] of mountedTrackRows) updateRows(key, rows);
}

// Mobile WebViews can delay/drop the compatibility click when a catalogue
// or artwork replaces the touched child. Capture on the stable list/card
// container and activate only a single short touch/pen release. Scrolling,
// other controls, mouse clicks and keyboard activation remain native.
let listTapClick = null;
document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || !e.sourceCapabilities?.firesTouchEvents) listTapClick = null;
}, true);
document.addEventListener('click', e => {
  const tap = listTapClick;
  if (!tap || !e.detail || performance.now() > tap.until ||
      Math.hypot(e.clientX-tap.x, e.clientY-tap.y) > 24) return;
  listTapClick = null;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
function bindListTap(container, pick) {
  let tap = null;
  document.addEventListener('pointerdown', e => {
    if (tap && e.pointerId !== tap.id && e.pointerType === 'touch') tap = null;
  }, true);
  container.addEventListener('pointerdown', e => {
    tap = null;
    if (!e.isPrimary || e.button !== 0 || !['touch','pen'].includes(e.pointerType)) return;
    const run = pick(e.target);
    if (!run) return;
    try { container.setPointerCapture(e.pointerId); } catch { return; }
    tap = {id:e.pointerId,x:e.clientX,y:e.clientY,run,moved:false};
  });
  container.addEventListener('pointermove', e => {
    if (tap?.id === e.pointerId && Math.hypot(e.clientX-tap.x,e.clientY-tap.y) > 14) tap.moved = true;
  });
  const cancel = e => { if (tap?.id === e.pointerId) tap = null; };
  container.addEventListener('pointercancel', cancel);
  container.addEventListener('lostpointercapture', cancel);
  container.addEventListener('pointerup', e => {
    if (tap?.id !== e.pointerId) return;
    const current = tap;
    tap = null;
    if (current.moved || Math.hypot(e.clientX-current.x,e.clientY-current.y)>14) return;
    const box = container.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) return;
    listTapClick = {x:e.clientX,y:e.clientY,until:performance.now()+500};
    current.run();
  });
}

bindListTap(el.list, target => {
  const row = target.closest('.track-item');
  if (!row || target.closest('[data-act]')) return null;
  const track = S.rendered[+row.dataset.idx], nav = S.nav;
  if (!track) return null;
  return () => {
    if (S.nav !== nav) return;
    let index = S.rendered.indexOf(track);
    if (index < 0) index = S.rendered.findIndex(t => keyOf(t) === keyOf(track) && t.duration === track.duration);
    if (index >= 0) selectTrack(S.rendered, index);
  };
});

el.list.addEventListener('click', (e) => {
  if (e.target.closest('#btnSearchAllSources')) { selectSearchProvider('all'); return; }
  const remove = e.target.closest('[data-remove-query]');
  if (remove) {
    S.recent = S.recent.filter(q => q !== remove.dataset.removeQuery);
    store.setJson('vx-recent', S.recent);
    remove.closest('.recent-chip').remove();
    if (!S.recent.length) { window.studio.nav(); renderList(); }
    return;
  }
  const chip = e.target.closest('[data-q]');
  if (chip) { if (S.nav === 'history') switchNav('search', true); el.search.value = chip.dataset.q; runSearch(chip.dataset.q); return; }
  const li = e.target.closest('.track-item');
  if (!li) return;
  const track = S.rendered[+li.dataset.idx];
  if (!track) return;
  const act = e.target.closest('[data-act]');
  if (act) {
    e.stopPropagation();
    if (act.dataset.act === 'like') toggleLike(track);
    else openTrackMenu(track, act);
    return;
  }
  selectTrack(S.rendered, +li.dataset.idx);
});
el.list.addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG') e.target.parentElement.innerHTML = ic('note');
}, true);

/* Сетка плейлистов */
const pinStorage = 'interplay-pinned-playlists';
let playlistCardMarkup = new Map();
function playlistPins() {
  const ids = store.json(pinStorage, []);
  return new Set(Array.isArray(ids) ? ids : []);
}
function renderPlaylistsGrid(entering = false) {
  const grid = $('playlistsGrid');
  const oldCards = new Map(Array.from(grid.children, card => [card.dataset.navTo, card]));
  const existing = new Set(oldCards.keys());
  const pins = playlistPins();
  const cards = new Map();
  function add(id, name, count, cover) {
    const pinned = pins.has(id);
    const action = pinned ? 'Открепить' : 'Закрепить';
    cards.set(id, `<div class="pl-card${id === 'offline' ? ' files-card' : ''}" data-nav-to="${esc(id)}">
      <div class="pl-art">${cover}${count ? `<button type="button" class="pl-play" aria-label="Слушать «${esc(name)}»">${ic('play')}</button>` : ''}</div>
      <button type="button" class="pl-title" aria-label="${esc(name)}">${esc(name)}</button>
      <span class="pl-sub">${count} ${plural(count, 'трек', 'трека', 'треков')}</span>
      <button type="button" class="pl-pin" aria-pressed="${pinned}"
        aria-label="${action} «${esc(name)}»">${ic('pin')}</button></div>`);
  }
  add('liked', 'Лайкнутые', S.liked.length, `<div class="pl-cover liked">${ic('heart')}</div>`);
  for (const pl of S.playlists) {
    const cover = playlistCover(pl);
    add('pl_' + pl.id, pl.name, pl.tracks.length, cover
      ? `<img class="pl-cover" loading="lazy" src="${esc(cover)}" alt="">`
      : `<div class="pl-cover">${ic('note')}</div>`);
  }
  add('offline', 'На устройстве', savedFiles.size, `<span class="pl-cover file-cover">${ic('download')}</span>`);
  const order = new Set([...pins, ...cards.keys()]);
  // Preserve unchanged cards, including their loaded covers and keyboard focus.
  for (const [id,node] of oldCards) if (!cards.has(id)) node.remove();
  for (const [id,markup] of cards) {
    const old=oldCards.get(id);
    if (old && playlistCardMarkup.get(id)===markup) continue;
    const template=document.createElement('template');
    template.innerHTML=markup;
    const node=template.content.firstElementChild;
    if (old) old.replaceWith(node); else grid.append(node);
    oldCards.set(id,node);
  }
  let position=grid.firstElementChild;
  for (const id of order) {
    const card=oldCards.get(id);
    if (!card || !cards.has(id)) continue;
    if (card!==position) grid.insertBefore(card,position);
    position=card.nextElementSibling;
  }
  playlistCardMarkup=cards;
  if (!grid.closest('[hidden]')) revealItems(Array.from(grid.children).filter(card => entering || !existing.has(card.dataset.navTo)));
}
function openPlaylistCard(id, play = false) {
  switchNav(id);
  if (play && S.rendered.length) $('btnPlayList').click();
}
bindListTap($('playlistsGrid'), target => {
  const card = target.closest('[data-nav-to]');
  if (!card || target.closest('.pl-pin')) return null;
  const id = card.dataset.navTo, play = !!target.closest('.pl-play');
  return () => {
    if (S.nav !== 'playlists' || (id.startsWith('pl_') && !findPlaylist(id.slice(3)))) return;
    openPlaylistCard(id, play);
  };
});
$('playlistsGrid').addEventListener('click', (e) => {
  const card = e.target.closest('[data-nav-to]');
  if (!card) return;
  const id = card.dataset.navTo;
  if (!e.target.closest('.pl-pin')) return openPlaylistCard(id, !!e.target.closest('.pl-play'));
  const pins = playlistPins();
  const pin = !pins.delete(id);
  if (pin) pins.add(id);
  if (!store.setJson(pinStorage, [...pins])) return toast('Не удалось сохранить закрепления', 'x');
  renderPlaylistsGrid();
  const moved = Array.from($('playlistsGrid').children).find(item => item.dataset.navTo === id);
  moved.querySelector('.pl-pin').focus({preventScroll:true});
  moved.scrollIntoView({block:'nearest', behavior:motionEnabled() ? 'smooth' : 'instant'});
});

/* ───────────── Меню трека ───────────── */
const ctxMenu = $('trackContextMenu'), ctxItems = $('contextMenuItems');
let ctxTrack = null, ctxMode = 'actions', ctxFromPlayer = false, ctxAnchor = null, ctxRect = null;
let ctxArtists = [], ctxSelectArtist = null;

function positionTrackMenu() {
  if (!ctxAnchor || ctxMenu.hidden) return;
  const r = ctxAnchor.isConnected && ctxAnchor.getClientRects().length ? (ctxRect = ctxAnchor.getBoundingClientRect()) : ctxRect;
  if (!r) return;
  const w = ctxMenu.offsetWidth;
  const h = ctxMenu.offsetHeight;
  let top = r.bottom + 8;
  if (top + h > innerHeight - 12) top = Math.max(12, r.top - h - 8);
  ctxMenu.style.left = `clamp(calc(12px + var(--inset-left)), ${r.right - w}px, calc(100vw - ${w + 12}px - var(--inset-right)))`;
  ctxMenu.style.top = `clamp(calc(12px + var(--inset-top)), ${top}px, calc(100vh - ${h + 12}px - var(--inset-bottom)))`;
}
window.addEventListener('resize', positionTrackMenu);

function renderTrackMenu() {
  if (!ctxTrack) return;
  const heading = $('contextMenuHeading');
  heading.hidden = ctxMode === 'actions';
  ctxItems.toggleAttribute('data-player-actions', ctxFromPlayer);
  $('contextMenuTitle').textContent = ctxMode === 'artists' ? 'Выберите артиста' : 'В плейлист';
  ctxItems.replaceChildren();
  if (ctxMode === 'actions') {
    ctxItems.append(trackMenuAction(ctxFromPlayer ? 'Добавить в плейлист' : 'В плейлист', 'plus', () => showTrackMenuPage('playlists'), true));
    if (ctxFromPlayer) {
      const download = $('btnDownload');
      const action = trackMenuAction(download.getAttribute('aria-label') || 'Скачать трек', 'download', () => {
        ctxMenu.hidden = true;
        download.click();
      });
      action.disabled = download.disabled;
      const selected = S.track && keyOf(ctxTrack) === keyOf(S.track);
      const sleep = trackMenuAction('Таймер сна', 'clock', () => {
        ctxMenu.hidden = true;
        $('btnSleep').click();
      });
      sleep.disabled = !S.track;
      ctxItems.append(selected ? action : fileAction(ctxTrack), sleep);
      window.studio?.menu(ctxItems, ctxTrack, true);
    } else {
      window.studio?.menu(ctxItems, ctxTrack);
      ctxItems.append(fileAction(ctxTrack));
    }
  } else if (ctxMode === 'artists') {
    for (const artist of ctxArtists) ctxItems.append(trackMenuAction(artist, 'artist', () => ctxSelectArtist(artist)));
  } else {
    ctxItems.append(trackMenuAction('Новый плейлист', 'plus', () => {
      ctxMenu.hidden = true;
      showCreatePlaylist(ctxTrack);
    }));
    const k = keyOf(ctxTrack);
    const entries = [
      { name: 'Лайкнутые', glyph: 'heart', liked: true, contains: isLiked(ctxTrack), run: () => toggleLike(ctxTrack) },
      ...S.playlists.map(pl => ({
        name: pl.name, glyph: 'note', cover: playlistCover(pl), contains: pl.tracks.some(t => keyOf(t) === k),
        run: () => togglePlaylistTrack(pl.id, ctxTrack),
      })),
    ];
    for (const entry of entries) {
      const row = trackMenuAction(entry.name, entry.glyph, () => {
        entry.run();
        entry.contains = !entry.contains;
        mark();
      });
      const thumb = row.querySelector('.menu-thumb');
      if (entry.liked) thumb.classList.add('liked');
      if (entry.cover) {
        const image = new Image();
        image.className = 'menu-thumb';
        image.alt = '';
        image.src = entry.cover;
        thumb.replaceWith(image);
      }
      const mark = () => {
        row.classList.toggle('remove', entry.contains);
        row.setAttribute('aria-pressed', String(entry.contains));
        row.lastElementChild.textContent = entry.contains ? '−' : '+';
      };
      row.insertAdjacentHTML('beforeend', '<span class="menu-act" aria-hidden="true"></span>');
      mark();
      ctxItems.append(row);
    }
  }
  ctxItems.scrollTop = 0;
  positionTrackMenu();
}

function trackMenuAction(label, glyph, run, next = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-item track-menu-action';
  button.innerHTML = '<span class="menu-thumb" aria-hidden="true">' + ic(glyph) + '</span><span class="menu-name"></span>' +
    (next ? '<span class="menu-next" aria-hidden="true">' + ic('chev') + '</span>' : '');
  button.querySelector('.menu-name').textContent = label;
  button.title = label;
  button.onclick = e => { e.stopPropagation(); run(); };
  return button;
}

function showTrackMenuPage(mode, focus = true) {
  ctxMode = mode;
  renderTrackMenu();
  if (focus) ctxItems.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
  animateUI(ctxItems, [{opacity:.65, translate:'4px 0'}, {opacity:1, translate:'0 0'}], 160);
}

function openTrackMenu(track, anchor, fromPlayer = false) {
  ctxTrack = track; ctxFromPlayer = fromPlayer; ctxAnchor = anchor;
  ctxRect = anchor.getBoundingClientRect();
  ctxMenu.hidden = false;
  showTrackMenuPage(anchor.dataset.act === 'playlist' ? 'playlists' : 'actions', false);
}

function pickTrackArtist(track, anchor, artists, onSelect) {
  const alreadyOpen = !ctxMenu.hidden;
  if (!alreadyOpen) openTrackMenu(track, anchor);
  ctxArtists = artists;
  ctxSelectArtist = name => {
    ctxMenu.hidden = true;
    onSelect(name);
  };
  ctxMenu.dataset.artistStandalone = alreadyOpen ? '' : 'true';
  showTrackMenuPage('artists');
}

$('contextMenuBack').onclick = () => {
  if (ctxMode === 'artists' && ctxMenu.dataset.artistStandalone) {
    ctxMenu.hidden = true;
    ctxAnchor?.focus({preventScroll:true});
  } else showTrackMenuPage('actions');
};
ctxMenu.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  if (ctxMode === 'actions') {
    ctxMenu.hidden = true;
    ctxAnchor?.focus({preventScroll:true});
  } else $('contextMenuBack').click();
});
ctxMenu.addEventListener('click', (e) => e.stopPropagation());
window.addEventListener('click', () => { ctxMenu.hidden = true; });
el.more.onclick = (e) => { e.stopPropagation(); if (S.track) openTrackMenu(S.track, el.more, true); };

/* ───────────── Навигация «Назад» (Android / мобильные) ───────────── */
try {
  history.replaceState({ ipxBase: true }, '');
  history.pushState({ ipxRoot: true }, '');
} catch { /* ignore */ }

function pushBackLayer(name) {
  try { history.pushState({ ipxLayer: name }, ''); } catch { /* ignore */ }
}

function handleBackStep() {
  if (window.closeInitialSetupStep?.()) return true;
  if ($('deviceTracksDialog')?.open) { $('deviceTracksDialog').close(); return true; }
  if (S.nav === 'settings' && window.studio?.closeChoice()) return true;
  if ($('studio')?.open) {
    if (!window.studio?.closeChoice()) $('studio').close();
    return true;
  }
  if (lyricsOnly) { toggleLyricsOnly(false); return true; }
  if (inlineLyricsActive) { toggleInlineLyrics(false); return true; }
  if (document.body.classList.contains('karaoke')) { $('karaoke').click(); return true; }
  if ($('releaseDialog')?.open) {
    $('releaseDialog').close();
    return true;
  }
  if (ctxMenu && !ctxMenu.hidden) {
    ctxMenu.hidden = true;
    return true;
  }
  const openModals = [...document.querySelectorAll('.modal:not([hidden])')];
  if (openModals.length) {
    openModals.forEach((m) => { m.hidden = true; });
    return true;
  }
  const mobPlayer = document.querySelector('.player.mob-expanded:not(.mob-exit)');
  if (mobPlayer) {
    document.dispatchEvent(new Event('interplay-close-player'));
    return true;
  }
  if (window.waveScreen?.close()) return true;
  if (S.lyricsOpen) {
    S.lyricsOpen = false;
    el.lyricsBtn.classList.remove('active');
    showView(window.studio?.discoveryOpen() ? 'discovery' : viewNameForNav(S.nav));
    return true;
  }
  if (window.studio?.closeDiscovery()) return true;
  if (S.nav === 'history') { switchNav(S.historyOrigin, true); return true; }
  if (S.dailyMode) { switchNav('wave', true); return true; }
  if (S.nav === 'liked' || S.nav === 'offline' || S.nav.startsWith('pl_')) {
    switchNav('playlists', true);
    return true;
  }
  if (S.nav !== 'search') {
    switchNav('search', true);
    return true;
  }
  return false;
}

window.addEventListener('popstate', () => {
  try { history.pushState({ ipxRoot: true }, ''); } catch { /* ignore */ }
  handleBackStep();
});

/* ───────────── Мост с Android (кнопка Назад и плеер в уведомлениях) ───────────── */
let androidLastSync = 0;
function syncAndroidNotification(playing) {
  if (!window.AndroidMedia || !S.track) return;
  try {
    androidLastSync = performance.now();
    window.AndroidMedia.updateMedia(
      String(S.track.title || ''),
      String(S.track.author || ''),
      String(S.track.cover || '').startsWith('https://') ? S.track.cover : '',
      Boolean(playing),
      Math.round((Number.isFinite(audio.duration) ? audio.duration : S.track.duration || 0) * 1000),
      Math.round((audio.currentTime || 0) * 1000),
      audio.playbackRate,
      isLiked(S.track)
    );
  } catch { /* ignore */ }
}

window.__INTERPLAY_MEDIA_ACTION__ = function (action, positionMs) {
  if (action === 'like' || action === 'unlike') {
    if (S.track && isLiked(S.track) !== (action === 'like')) toggleLike(S.track);
    return;
  }
  if (action === 'seek' && Number.isFinite(positionMs) && Number.isFinite(audio.duration)) {
    audio.currentTime = clamp(positionMs / 1000, 0, audio.duration);
    return;
  }
  if (action === 'play') resumePlayback();
  else if (action === 'pause') pausePlayback();
  else if (action === 'toggle') el.play.click();
  else if (action === 'next') isIOS ? playNext(false) : el.next.click();
  else if (action === 'prev') isIOS ? playPrev(true) : el.prev.click();
};

window.__INTERPLAY_ANDROID_BACK__ = function () {
  return handleBackStep() ? 'handled' : 'minimize';
};

/* ───────────── Модальные окна ───────────── */
const openModal = (m) => {
  if (m && m.hidden) pushBackLayer('modal:' + (m.id || 'modal'));
  m.hidden = false;
};
const closeModal = (m) => { m.hidden = true; };
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('mousedown', (e) => { if (e.target === m) closeModal(m); }));

/* Новый плейлист */
const mCreate = $('modalCreatePlaylist'), nameInput = $('newPlaylistNameInput');
let pendingCover = null, pendingPlaylistTrack = null;
function showCreatePlaylist(track = null) {
  pendingPlaylistTrack = track;
  pendingCover = null; nameInput.value = ''; $('createErrorText').textContent = '';
  $('newPlaylistPreview').hidden = true; $('coverUploadText').hidden = false;
  openModal(mCreate); nameInput.focus();
}
$('btnNewPlaylist').onclick = () => showCreatePlaylist();
$('btnCancelCreate').onclick = () => closeModal(mCreate);
nameInput.oninput = () => { nameInput.classList.remove('shake'); $('createErrorText').textContent = ''; };
nameInput.onkeydown = (e) => { if (e.key === 'Enter') $('btnConfirmCreate').click(); };
$('newPlaylistCoverInput').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file), img = new Image();
  img.onload = () => {
    const size = 256, c = document.createElement('canvas');
    c.width = c.height = size;
    const side = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
    pendingCover = c.toDataURL('image/jpeg', 0.84);
    $('newPlaylistPreview').src = pendingCover;
    $('newPlaylistPreview').hidden = false; $('coverUploadText').hidden = true;
    URL.revokeObjectURL(url);
  };
  img.src = url;
};
$('btnConfirmCreate').onclick = () => {
  const name = nameInput.value.trim();
  if (!name) {
    $('createErrorText').textContent = 'Введите название плейлиста';
    nameInput.classList.remove('shake'); void nameInput.offsetWidth; nameInput.classList.add('shake'); nameInput.focus();
    return;
  }
  const pl = { id: Date.now().toString(), name, cover: pendingCover, tracks: pendingPlaylistTrack ? [{...pendingPlaylistTrack, addedAt:Date.now()}] : [] };
  pendingPlaylistTrack = null;
  S.playlists.unshift(pl);
  savePlaylists();
  closeModal(mCreate);
  switchNav('pl_' + pl.id);
};

/* Импорт */
function vkClipboardRows(html) {
  // Keep clipboard markup inert. Only text from track fields reaches the form.
  if (!html || html.length > 8000000 || !/audio_row|audio_item|AudioRow|MusicTrackRow|data-audio/.test(html)) return [];
  const fragment = document.createElement('template');
  fragment.innerHTML = html;
  const rows = fragment.content.querySelectorAll('.audio_row, .audio_item, [data-audio], [class*="AudioRow__root"], [data-testid="MusicTrackRow"]');
  const lines = [];
  for (const row of rows) {
    const field = selector => row.querySelector(selector)?.textContent.trim().replace(/\s+/g, ' ');
    const artist = field('.audio_row__performers, .audio_item__artist, [class*="AudioRow__artist"], [data-testid="MusicTrackRow_Authors"]');
    const title = field('.audio_row__title_inner, .audio_item__title, [class*="AudioRow__title"], [data-testid="MusicTrackRow_Title"], .audio_row__title');
    if (artist && title) lines.push(artist + ' — ' + title);
  }
  return lines.length === rows.length ? lines : [];
}

function vkTextRows(input) {
  const fields = input.split(/[\r\n\t]+/).map(x => x.trim()).filter(Boolean);
  const isTime = value => /^\d{1,3}:[0-5]\d$/.test(value);
  const timeFirst = isTime(fields[0]);
  const groups = [];
  let group = [];
  for (const field of fields) {
    if (timeFirst && isTime(field) && group.length) { groups.push(group); group = []; }
    group.push(field);
    if (!timeFirst && isTime(field)) { groups.push(group); group = []; }
  }
  if (group.length) groups.push(group);
  const lines = [];
  for (const pair of groups) {
    const time = timeFirst ? pair.shift() : pair.pop();
    if (!isTime(time)) throw new Error('В списке VK не хватает длительности трека.');
    if (pair.length === 3 && /^\d+\.?$/.test(pair[0])) pair.shift();
    if (pair.length !== 2) throw new Error('Выделите только треки VK с названием, исполнителем и длительностью.');
    const [minutes, seconds] = time.split(':').map(Number);
    lines.push({author:pair[1], title:pair[0], duration:minutes * 60 + seconds});
  }
  return lines;
}

function pastedPlaylist(input) {
  const timed = /(?:^|[\r\n\t])\s*\d{1,3}:[0-5]\d\s*(?:$|[\r\n\t])/.test(input);
  const rows = timed ? vkTextRows(input) : input.split(/\r?\n/);
  const tracks = rows.map(line => timed ? line : line.trim()).filter(Boolean).map((line, i) => {
    if (timed) return {...line, source:'vk', stream_url:'', fallback_query:line.author + ' ' + line.title};
    const pair = line.match(/^(.+?)\s+—\s+(.+)$/) || line.match(/^(.+?)\s+[–-]\s+(.+)$/);
    if (!pair) throw new Error('Проверьте строку ' + (i + 1) + '. Нужен формат «Исполнитель — Название».');
    const [, author, title] = pair;
    return { title, author, source: 'list', stream_url: '', fallback_query: author + ' ' + title, duration: 0 };
  });
  return { album_title: 'Импортированный плейлист', tracks };
}
// The embed snippet is parsed as text only. Never run pasted JavaScript.
function vkImportLink(input) {
  const match = input.match(/VK\.Widgets\.Playlist\(\s*["'][^"']+["']\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*["']([\w-]*)["']/);
  const link = input.match(/(?:^|[\s(<\[])(?:https?:\/\/)?((?:(?:m|www|music)\.)?vk\.(?:ru|com|cc)\/[^\s<>"')\]]+)/i);
  if (match && !(link && /playlist/i.test(link[1]))) return 'https://vk.ru/music/playlist/' + match[1] + '_' + match[2] + (match[3] ? '_' + match[3] : '');
  return link ? 'https://' + link[1] : '';
}

function vkSnapshot(raw) {
  if (!raw || raw.length > 8000000) return null;
  let result;
  try { result = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(result?.tracks)) return null;
  const tracks = result.tracks.flatMap(t => {
    const title = String(t?.title || '').trim().slice(0,512);
    const author = String(t?.author || '').trim().slice(0,512);
    if (!title) return [];
    const cover = /^https:\/\/[\w.-]+\//.test(t.cover) ? t.cover : null;
    return [{title,author:author || 'Неизвестный исполнитель',cover,duration:Math.max(0,Math.round(Number(t.duration)||0)),source:'vk',
      fallback_query:[author,title].filter(Boolean).join(' '),stream_url:'',alternatives:[]}];
  });
  if (!tracks.length) return null;
  const expected = Number.isSafeInteger(result.expected) && result.expected > 0 ? result.expected : null;
  return {album_title:String(result.album_title || 'VK Музыка').slice(0,180),tracks,cover:tracks[0]?.cover,
    expected, complete:result.complete === true && expected !== null && tracks.length >= expected};
}

async function importVk(link, revision) {
  const url = await invoke('vk_link', {input:link});
  const active = () => revision === importRevision && !mImport.hidden;
  if (!active()) return;
  importStatus.textContent = 'Читаем треки с открытой страницы VK…';
  const publicPage = () => invoke('import_album', {url}).catch(() => null);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let best, fallback;
  const progress = (count, expected) => {
    if (active()) importStatus.textContent = expected ? 'Загружено: ' + count + ' из ' + expected + ' треков…' : 'Загружено треков: ' + count + '…';
  };
  if (window.AndroidMedia?.startVkImport) {
    const bridge = window.AndroidMedia;
    vkBridgeRevision = revision;
    bridge.startVkImport(url);
    let last = '';
    const started = Date.now();
    let latest = started;
    try {
      while (active() && Date.now() - latest < 25000) {
        await wait(450);
        if (!active()) return;
        const raw = bridge.vkResult();
        if (raw && raw !== last) {
          last = raw;
          const scan = vkSnapshot(raw);
          if (scan && best && scan.tracks.length === best.tracks.length) {
            fillPlaylistCovers(best.tracks, [scan.tracks]);
            fillPlaylistCovers(scan.tracks, [best.tracks]);
          }
          if (scan?.complete && scan.tracks.length >= (best?.tracks.length || 0)) return scan;
          if (scan && (scan.tracks.length > (best?.tracks.length || 0) ||
            (scan.expected && !best?.expected && scan.tracks.length === best?.tracks.length))) {
            if (scan.tracks.length > (best?.tracks.length || 0)) latest = Date.now();
            best = scan;
            progress(scan.tracks.length, scan.expected);
          }
        }
        if (!fallback && Date.now() - started > 6000) fallback = publicPage();
      }
    } finally { if (vkBridgeRevision === revision) bridge.endVkImport(); }
  } else if (!isIOS && !isAndroid) {
    let unlisten;
    desktopVkRevision = revision;
    try {
      unlisten = await window.__TAURI__.event?.listen('vk-import-progress', ({payload}) => {
        if (payload.revision === revision) progress(payload.count, payload.expected);
      }).catch(() => undefined);
      if (!active()) return;
      best = vkSnapshot(await invoke('read_vk_playlist', {url, revision}).catch(() => ''));
    } finally {
      if (desktopVkRevision === revision) desktopVkRevision = null;
      unlisten?.();
    }
    if (best?.complete) return best;
  }
  if (!active()) return;
  const alt = await Promise.race([fallback || publicPage(), wait(best ? 3500 : 14000).then(() => null)]);
  if (!active()) return;
  if (best && alt?.tracks?.length) {
    fillPlaylistCovers(best.tracks, [alt.tracks]);
    fillPlaylistCovers(alt.tracks, [best.tracks]);
  }
  if (alt?.tracks?.length > (best?.tracks.length || 0)) {
    return {...alt, expected:best?.expected, complete:!!best?.expected && alt.tracks.length >= best.expected};
  }
  if (best) return best;
  throw new Error('VK не показал треки без входа. Скопируйте ссылку через «Поделиться» и проверьте, открывается ли она без входа. Если список закрыт, вставьте скопированные треки.');
}

let importRevision = 0, vkBridgeRevision = 0, desktopVkRevision = null;
const mImport = $('modalImportAlbum'), importStatus = $('importStatusText');
new MutationObserver(() => {
  if (mImport.hidden && desktopVkRevision !== null) invoke('cancel_vk_read', {revision:desktopVkRevision}).catch(() => {});
}).observe(mImport, {attributes:true, attributeFilter:['hidden']});
$('importUrlInput').addEventListener('paste', event => {
  const rows = vkClipboardRows(event.clipboardData?.getData('text/html'));
  if (!rows.length) return;
  event.preventDefault();
  event.target.value = rows.join('\n');
  importStatus.textContent = 'Распознано треков из VK — ' + rows.length;
});
$('btnOpenImport').onclick = () => {
  importRevision++;
  $('btnConfirmImport').disabled = false;
  $('importUrlInput').value = ''; $('importCustomNameInput').value = ''; importStatus.textContent = '';
  openModal(mImport); $('importUrlInput').focus();
};
$('btnCancelImport').onclick = () => closeModal(mImport);
$('importUrlInput').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('btnConfirmImport').click(); } };
$('btnConfirmImport').onclick = async () => {
  const url = $('importUrlInput').value.trim();
  if (!url) return;
  const btn = $('btnConfirmImport');
  const revision = ++importRevision;
  btn.disabled = true;
  importStatus.innerHTML = `${ic('spin', 'spin')} Загружаем треки…`;
  try {
    const vk = vkImportLink(url);
    const res = vk ? await importVk(vk, revision) : !/https?:\/\//i.test(url) && (/\s+[–—-]\s+/.test(url) || /[\r\n\t]/.test(url))
      ? pastedPlaylist(url) : await invoke('import_album', { url });
    if (revision !== importRevision || mImport.hidden) return;
    if (!res?.tracks?.length) throw new Error('В списке нет доступных треков.');
    const pl = { id: Date.now().toString(), name: $('importCustomNameInput').value.trim() || res.album_title, cover: res.cover || null, tracks: res.tracks || [] };
    fillPlaylistCovers(pl.tracks);
    S.playlists.unshift(pl);
    if (!savePlaylists()) {
      S.playlists.shift();
      updateBadge();
      throw new Error('Недостаточно места для сохранения плейлиста.');
    }
    closeModal(mImport);
    switchNav('pl_' + pl.id);
    if (vk && !res.complete) {
      toast(res.expected ? 'VK показал ' + pl.tracks.length + ' из ' + res.expected + ' треков' : 'Сохранено доступных треков из VK: ' + pl.tracks.length + '. Полноту списка VK не подтвердил.');
      return;
    }
    toast(`Импортировано: ${pl.tracks.length} ${plural(pl.tracks.length, 'трек', 'трека', 'треков')}`);
  } catch (err) {
    if (revision === importRevision) importStatus.textContent = err instanceof Error ? err.message : String(err);
  } finally { if (revision === importRevision) btn.disabled = false; }
};

/* ───────────── Навигация ───────────── */
let displayedView;
function showView(name) {
  if (name !== 'lyrics') stopLyricsLoop();
  const next = name + ':' + S.nav;
  const previous = displayedView;
  const changed = previous !== next;
  if (changed && document.querySelector('.player.dock-expanded')) {
    document.dispatchEvent(new CustomEvent('interplay-close-player', {detail:{immediate:true,restoreFocus:false}}));
  }
  displayedView = next;
  for (const [k, v] of Object.entries(el.views)) v.hidden = k !== name;
  if (changed) {
    const view = el.views[name];
    // Move the actual new route as one layer, instead of just its heading.
    // The persistent dock never moves and navigation does not wait for motion.
    if (view && previous) {
      const sectionChanged=previous.split(':')[0]!==name;
      const from=sectionChanged?'24px 12px':'0px 22px';
      animateUI(view,[{opacity:.14,translate:from,scale:.985},
        {opacity:.85,translate:'0px 3px',scale:.998,offset:.60},
        {opacity:1,translate:'0px 0px',scale:1}],efficientRender?470:540,0,'cubic-bezier(.24,.62,.22,1)');
    }
  }
}

const viewNameForNav = (nav) => (nav === 'settings' ? 'settings' : nav === 'playlists' ? 'playlists' : 'tracks');

function switchNav(nav, fromPop = false, daily = false) {
  window.studio?.closeDiscovery(false);
  if (nav === 'history' && S.nav !== 'history') {
    S.historyOrigin = S.nav === 'settings' ? 'settings' : 'search';
    S.historyQueries = !window.studio.recentTracks().length;
    if (!fromPop) pushBackLayer('history');
  }
  if (daily && !fromPop) pushBackLayer('daily');
  if (S.dailyMode !== daily || nav !== S.nav) el.list.scrollTop = 0;
  S.dailyMode = daily;
  if (!fromPop && (nav === 'liked' || nav === 'offline' || nav.startsWith('pl_'))) pushBackLayer('nav:' + nav);
  if (nav !== 'search') { liveSearch.cancel(); warmSearch.cancel(); }
  const entering = S.nav !== nav || el.views.playlists.hidden;
  S.nav = nav;
  window.studio?.nav();
  el.filter.value = '';
  S.lyricsOpen = false;
  el.lyricsBtn.classList.remove('active');

  const group = nav === 'history' ? S.historyOrigin : nav === 'liked' || nav === 'offline' || nav.startsWith('pl_') ? 'playlists' : nav;
  document.querySelectorAll('.side-btn[data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === group));
  showView(viewNameForNav(nav));
  if (nav === 'settings') return;
  if (nav === 'playlists') { renderPlaylistsGrid(entering); return; }

  const pl = nav.startsWith('pl_') ? findPlaylist(nav.slice(3)) : null;
  const isCollection = nav === 'liked' || nav === 'offline' || !!pl;
  if (entering && isCollection) {
    $('tracksView').scrollTop = 0;
    el.list.scrollTop = 0;
  }
  $('deviceTrackActions').hidden = !pl && nav !== 'offline';
  $('btnAudioFiles').hidden = !pl;
  $('btnPlaylistTracks').hidden = !pl;
  $('btnDeviceTracks').hidden = !pl && nav !== 'offline';
  $('btnDeviceTracks').querySelector('span').textContent = pl ? 'С устройства' : 'Выбрать треки';
  $('viewTitle').textContent = nav === 'history' ? 'История' : nav === 'search' ? 'Поиск' : nav === 'wave' ? (daily ? 'Микс дня' : 'Моя волна') : nav === 'offline' ? 'На устройстве' : nav === 'liked' ? 'Лайкнутые' : pl ? pl.name : 'Плейлист';
  $('searchBarBox').hidden = nav !== 'search';
  $('searchSources').hidden = nav !== 'search';
  $('playlistFilterBox').hidden = !isCollection;
  $('btnBackToPlaylists').hidden = !isCollection && !daily && nav !== 'history';
  $('btnBackToPlaylists').setAttribute('aria-label', nav === 'history' ? 'Назад' : daily ? 'К моей волне' : 'К плейлистам');
  $('btnDeletePlaylist').hidden = !pl;
  $('btnRefreshWave').hidden = nav !== 'wave' || daily;
  const cover = pl ? playlistCover(pl) : null;
  $('playlistHeaderCover').hidden = !cover;
  if (cover) $('playlistHeaderCover').src = cover;

  if (daily) { window.studio.mix(); return; }
  if (nav === 'wave') { generateWave(false); return; }
  renderList();
  if (isCollection) planPlaylistWarm(S.rendered[0]);
  if (nav === 'search' && !isTouchDevice && window.innerWidth > 820) el.search.focus({ preventScroll: true });
}
document.querySelectorAll('.side-btn[data-nav]').forEach((b) => { b.onclick = () => switchNav(b.dataset.nav); });
$('btnBackToPlaylists').onclick = () => switchNav(S.nav === 'history' ? S.historyOrigin : S.dailyMode ? 'wave' : 'playlists');
$('btnPlayList').onclick = () => playFrom(S.rendered, 0, false, false);
$('btnClearFilter').onclick = () => {
  el.filter.value = '';
  renderList();
  el.filter.focus({preventScroll:true});
};
el.filter.addEventListener('keydown', e => {
  if (e.key === 'Escape' && el.filter.value) {
    e.stopPropagation();
    $('btnClearFilter').click();
  }
});
el.filter.oninput = () => { renderList(); planPlaylistWarm(S.rendered[0]); };

const DA_URL = 'https://www.donationalerts' + '.com/r/vxxyhod';
const SBP_URL = 'https://c2c.cbrpay' + '.ru/BS1I001P3JJGMJSG95MPLB8KOVT08E82';

function openExternalLink(url) {
  let safeUrl;
  try {
    safeUrl = new URL(url);
    if (!['https:', 'http:'].includes(safeUrl.protocol)) throw new Error('Unsupported URL protocol');
  } catch (err) {
    console.error('Rejected external URL', err);
    toast('Некорректная ссылка', 'x');
    return;
  }
  const openWith = /Windows/i.test(navigator.userAgent) ? 'msedge' : undefined;
  invoke('plugin:opener|open_url', { url: safeUrl.href, with: openWith }).catch((err) => {
    console.error(err);
    toast('Не удалось открыть браузер. Скопируйте ссылку и откройте её вручную.', 'x');
  });
}

function copyLinkWithToast(url) {
  navigator.clipboard?.writeText(url).then(() => toast('Ссылка скопирована', 'check')).catch(() => {});
}

window.__INTERPLAY_DONATE__ = {
  open: () => {
    openModal($('modalDonate'));
    const box = $('sbpQrBox');
    if (box && !box.dataset.ready) {
      invoke('make_qr_svg', { data: SBP_URL })
        .then((svg) => {
          box.innerHTML = svg;
          box.dataset.ready = '1';
        })
        .catch(() => {});
    }
  },
  close: () => closeModal($('modalDonate')),
};

$('btnDonate').onclick = () => window.__INTERPLAY_DONATE__.open();
if ($('btnCloseDonate')) $('btnCloseDonate').onclick = () => window.__INTERPLAY_DONATE__.close();
if ($('btnOpenDA')) $('btnOpenDA').onclick = () => openExternalLink(DA_URL);
if ($('btnCopyDA')) $('btnCopyDA').onclick = () => copyLinkWithToast(DA_URL);
if ($('btnOpenSBP')) $('btnOpenSBP').onclick = () => openExternalLink(SBP_URL);
if ($('btnCopySBP')) $('btnCopySBP').onclick = () => copyLinkWithToast(SBP_URL);

let deleteArmed = 0;
$('btnDeletePlaylist').onclick = () => {
  if (!S.nav.startsWith('pl_')) return;
  if (!deleteArmed) {
    deleteArmed = setTimeout(() => { deleteArmed = 0; }, 3000);
    toast('Нажмите ещё раз, чтобы удалить плейлист', 'trash');
    return;
  }
  clearTimeout(deleteArmed); deleteArmed = 0;
  const id = S.nav.slice(3);
  const pins = playlistPins();
  if (pins.delete(S.nav)) store.setJson(pinStorage, [...pins]);
  S.playlists = S.playlists.filter((p) => String(p.id) !== id);
  savePlaylists();
  switchNav('playlists');
};

/* ───────────── Поиск ───────────── */
const searchCache = new Map();
const searchSources = new Map([['all', 'Все источники']]);
const searchSourceStrip = $('searchSources');
// All icons are local sprite references: no external image loads or provider HTML.
const searchSourceIcons = new Map([
  ['all','grid'], ['spotify','wave'], ['yandex','note'], ['zvuk','vol-hi'],
  ['soundcloud','wave'], ['audius','play'], ['itunes','disc'],
  ['hitmotop','download'], ['muzofond','note'], ['mp3party','disc']
]);
function searchSourceLabel(id) { return searchSources.get(id) || id; }
function compactSearchSourceLabel(id, label) {
  return id === 'all' ? 'Все' : label.replace(/\s*\(каталог\)\s*$/iu, '').trim();
}
function updateSearchSourceEdges() {
  const max = Math.max(0, searchSourceStrip.scrollWidth - searchSourceStrip.clientWidth);
  const position = Math.max(0, Math.min(max, searchSourceStrip.scrollLeft));
  searchSourceStrip.toggleAttribute('data-fade-left', position > 2);
  searchSourceStrip.toggleAttribute('data-fade-right', max - position > 2);
}
let sourceWheelTarget = 0, sourceWheelTime = -Infinity, sourceWheelDirection = 0;
searchSourceStrip.addEventListener('scroll', updateSearchSourceEdges, {passive:true});
searchSourceStrip.addEventListener('pointerdown', () => { sourceWheelTime = -Infinity; }, {passive:true});
searchSourceStrip.addEventListener('wheel', e => {
  // Native horizontal gestures and zoom remain untouched. Map the ordinary
  // vertical wheel to this row only while there is somewhere to scroll.
  if (e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  const max = Math.max(0, searchSourceStrip.scrollWidth - searchSourceStrip.clientWidth);
  if (max <= 1) return;
  const amount = e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? searchSourceStrip.clientWidth : 1);
  const direction = Math.sign(amount), now = performance.now();
  const continuous = direction === sourceWheelDirection && now - sourceWheelTime < 220;
  const from = continuous ? sourceWheelTarget : searchSourceStrip.scrollLeft;
  const target = Math.max(0, Math.min(max, from + amount));
  if (Math.abs(target - searchSourceStrip.scrollLeft) < 1) return;
  e.preventDefault();
  sourceWheelTarget = target; sourceWheelTime = now; sourceWheelDirection = direction;
  const animate = motionEnabled();
  searchSourceStrip.scrollTo({left:target, behavior:animate ? 'smooth' : 'auto'});
}, {passive:false});
if (typeof ResizeObserver === 'function') new ResizeObserver(updateSearchSourceEdges).observe(searchSourceStrip);
window.addEventListener('resize', updateSearchSourceEdges, {passive:true});
requestAnimationFrame(updateSearchSourceEdges);
function searchSourceMatches(track, id) {
  if (id === 'all') return true;
  if (!track || track.localId) return false;
  return (track.provider || track.source) === id;
}
function selectSearchProvider(id) {
  if (S.nav !== 'search' || !searchSources.has(id) || id === S.searchProvider) return;
  S.searchProvider = id;
  for (const button of $('searchSources').querySelectorAll('[data-search-source]')) {
    button.setAttribute('aria-pressed', String(button.dataset.searchSource === id));
  }
  liveSearch.cancel();
  warmSearch.cancel();
  ++S.searchSeq;
  S.searching = S.searchCompleted = false;
  S.search = [];
  window.studio?.nav();
  el.list.scrollTop = 0;
  if (el.search.value.trim()) {
    // Drop previous-provider rows before starting a new native request.
    setLoading('Ищем…');
    void runSearch(el.search.value);
  } else { S.query = ''; renderList(); }
}
$('searchSources').addEventListener('click', e => {
  const button = e.target.closest('[data-search-source]');
  if (button) selectSearchProvider(button.dataset.searchSource);
});
// The native adapter list is the source of truth. Older binaries keep the all-catalogue search.
void invoke('search_sources').then(items => {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || typeof item.label !== 'string' || searchSources.has(item.id)) continue;
    searchSources.set(item.id, item.label);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-source';
    button.dataset.searchSource = item.id;
    button.setAttribute('aria-pressed', 'false');
    const glyph = searchSourceIcons.get(item.id) || 'note';
    button.innerHTML = ic(glyph);
    button.firstElementChild.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = compactSearchSourceLabel(item.id, item.label);
    button.append(text);
    // Keep the full catalogue designation for assistive tech and tooltips,
    // and in result labels. Only the compact source chips lose the suffix.
    button.setAttribute('aria-label', item.label);
    button.title = ['spotify','yandex','itunes'].includes(item.id)
      ? item.label + ': метаданные каталога; аудио подбирается из доступных источников' : item.label;
    searchSourceStrip.append(button);
  }
  requestAnimationFrame(updateSearchSourceEdges);
}).catch(() => {});
let resultsFrame = 0, pressingRow = false;
function paintCatalog() {
  if (resultsFrame || pressingRow) return;
  resultsFrame = requestAnimationFrame(() => {
    resultsFrame = 0;
    if (pressingRow || (S.nav !== 'wave' && S.nav !== 'search')) return;
    if (S.nav === 'search' && !S.search.length && !S.searchCompleted) return;
    if (S.nav === 'wave' && !baseList().length && !S.rendered.length) return;
    renderList(true);
  });
}
// Only resolve a likely selection, never the entire playlist.
function playlistView() {
  return S.nav === 'liked' || S.nav.startsWith('pl_');
}
function warmPlaylistTrack(track) {
  if (!track || !playlistView() || !libraryLoaded || pendingStreams.size >= 2 ||
      (S.track && keyOf(S.track) === keyOf(track))) return;
  warmStream(track);
}
const planPlaylistWarm = debounce(track => {
  if (track && S.rendered.includes(track)) warmPlaylistTrack(track);
}, 180);
el.list.addEventListener('pointerover', e => {
  if (!playlistView() || e.pointerType !== 'mouse') return;
  const row = e.target.closest('.track-item');
  if (row && !row.contains(e.relatedTarget)) planPlaylistWarm(S.rendered[+row.dataset.idx]);
});
el.list.addEventListener('pointerleave', () => planPlaylistWarm.cancel());
// A provider may finish between pointerdown and click. Keep the tapped row mounted.
el.list.addEventListener('pointerdown', e => {
  if (!e.isPrimary || !e.target.closest('.track-item')) return;
  pressingRow = true;
  if (playlistView() && e.button === 0 && !e.target.closest('button')) {
    planPlaylistWarm.cancel();
    warmPlaylistTrack(S.rendered[+e.target.closest('.track-item').dataset.idx]);
  }
});
function releaseRow(e) {
  if (!pressingRow || e.isPrimary === false) return;
  pressingRow = false;
  if ((S.nav === 'wave' && baseList() !== S.rendered) || (S.nav === 'search' && S.search !== S.rendered)) paintCatalog();
}
window.addEventListener('pointerup', releaseRow, true);
window.addEventListener('pointercancel', releaseRow, true);
window.addEventListener('blur', releaseRow);
const queryKey = q => q.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
function searchCacheKey(q, provider = 'all') {
  return (provider === 'all' ? '' : '\0source:' + provider + ':') + queryKey(q);
}
function cachedSearch(q, provider = 'all') {
  const entry = searchCache.get(searchCacheKey(q, provider));
  return entry && Date.now() - entry.time < 120000 ? entry.tracks : null;
}

async function catalogSearch(q, wave, publish, recommendations=wave, provider='all') {
  if (wave) provider = 'all';
  const query = (recommendations ? '\0radio:' : wave ? '\0artist:' : '') + q;
  const cacheKey = searchCacheKey(query, provider);
  const version = routeVersion;
  const cached = cachedSearch(query, provider);
  if (cached) return cached;
  const progress = new window.__TAURI__.core.Channel();
  const prepare = rows => recommendations ? filterQualityTracks(rows,radioId)
    .map(t=>t.source==='open' ? {...t,verifiedWave:true} : t) : provider === 'all' ? rows
      : rows.filter(t => searchSourceMatches(t, provider));
  let finished = false;
  progress.onmessage = tracks => {
    if (!finished && tracks.length) publish(prepare(tracks));
  };
  try {
    const tracks = prepare(await invoke('search_tracks', {
      query: q, wave, recommendations, progress, ...(provider === 'all' ? {} : {provider})
    }));
    const limit=window.studio?.cache()??24;
    if (tracks.length && limit && version === routeVersion) {
      searchCache.set(cacheKey, { tracks, time: Date.now() });
      if (searchCache.size > limit) searchCache.delete(searchCache.keys().next().value);
    }
    return tracks;
  } finally { finished = true; }
}

// Keep offline matches when remote results arrive. Cache normalized labels, not track copies.
const searchLabels = new WeakMap();
function searchLabel(t) {
  const cached = searchLabels.get(t);
  if (cached && cached.title === t.title && cached.author === t.author) return cached.value;
  const value = queryKey([t.title,t.author].join(' '));
  searchLabels.set(t,{title:t.title,author:t.author,value});
  return value;
}
function mergeMatches(local, remote) {
  if (!local.length) return remote;
  const rows = new Map(local.map(t=>[keyOf(t),t]));
  for (const t of remote) rows.set(keyOf(t),t);
  return [...rows.values()];
}
function localMatches(q, provider = S.searchProvider) {
  const terms = queryKey(q).split(' ');
  const offline = musicOffline();
  const matches = [];
  for (const {track} of savedFiles.values()) {
    const label = searchLabel(track);
    if (searchSourceMatches(track, provider) && terms.every(w=>label.includes(w))) matches.push(track);
  }
  if (offline) return matches;
  const exact = cachedSearch(q, provider);
  if (exact) return mergeMatches(matches,exact);
  // A scoped lookup may not import unrelated tracks from the previous provider.
  if (provider !== 'all') return matches;
  const found = new Map();
  for (const list of [S.search, S.liked, S.wave, S.daily]) {
    for (const t of list) {
      const label = searchLabel(t);
      if (terms.every(w=>label.includes(w))) found.set(keyOf(t),t);
      if (found.size >= 20) break;
    }
    if (found.size >= 20) break;
  }
  return mergeMatches(matches,[...found.values()]);
}

const warmSearch = debounce((seq,t)=>{
  if (S.nav==='search' && S.searchSeq===seq && t===S.search[0] && pendingStreams.size < 2 &&
      (t.stream_url?.startsWith('sc_api:') || (S.manualSearch && (!t.stream_url || isAudiusRoute(t.stream_url)))) &&
      (!S.track || keyOf(S.track)!==keyOf(t))) warmStream(t);
},300);

function fallbackUnavailableSource(provider, err) {
  if (provider === 'all' || !/(^|: )SOURCE_UNAVAILABLE$/.test(String(err))) return false;
  toast(searchSourceLabel(provider) + ' временно недоступен. Ищем во всех доступных источниках.', 'search');
  selectSearchProvider('all');
  return true;
}

async function runSearch(raw, automatic = false) {
  const q = raw.trim();
  liveSearch.cancel();
  if (S.nav !== 'search') return;
  $('btnClearSearch').hidden = !el.search.value;
  if (S.searching && q === S.query) {
    if (!automatic) S.manualSearch = true;
    return;
  }
  S.manualSearch = !automatic;
  const seq = ++S.searchSeq;
  const provider = S.searchProvider;
  const current = () => seq === S.searchSeq && provider === S.searchProvider && q === el.search.value.trim();
  S.search = q ? localMatches(q, provider) : [];
  S.query = q;
  S.searchCompleted = false;
  S.searching = Boolean(q);
  if (!q) { S.searching = false; renderList(); return; }
  if (musicOffline() && S.search.length) renderList();
  if (musicOffline() && ((automatic && !routeCheck && Date.now() < nextSearchProbe) || !await checkMusicRoute())) {
    if (!current()) return;
    S.searching = false;
    S.searchCompleted = true;
    renderList();
    $('viewSub').textContent = 'На устройстве · ' + S.search.length;
    return;
  }
  if (!current()) return;
  if (S.search.length) paintCatalog();
  else if (!el.list.firstElementChild?.classList.contains('skel')) setLoading('Ищем…');
  const local = S.search.filter(t=>savedFiles.has(keyOf(t)));
  const publish = tracks => {
    if (!current()) return;
    if (tracks.length || (S.searchCompleted && provider !== 'all')) {
      S.search = mergeMatches(local.filter(t=>savedFiles.has(keyOf(t))),tracks);
      if (S.search[0]) warmSearch(seq,S.search[0]);
    }
    if (S.nav === 'search') paintCatalog();
  };
  try {
    const tracks = await catalogSearch(q, false, publish, false, provider);
    if (!current()) return;
    S.searching = false;
    S.searchCompleted = true;
    publish(tracks);
    if (tracks.length) pushRecent(q);
    window.studio?.suggest(q,tracks);
  } catch (err) {
    if (!current()) return;
    S.searching = false;
    if (S.nav !== 'search') return;
    if (fallbackUnavailableSource(provider, err)) return;
    if (S.search.length) { paintCatalog(); return; }
    window.studio?.suggest(q,[]);
    if (!S.manualSearch || provider !== 'all') { S.searchCompleted = true; renderList(); return; }
    resetRowIndex();
    el.list.innerHTML = emptyBlock('search', 'Не удалось выполнить поиск', esc(String(err)));
    $('viewSub').textContent = '';
  }
}
const liveSearch = debounce(q => runSearch(q, true), 140);

el.search.addEventListener('input', e => {
  const q = el.search.value.trim();
  if(S.nav==='search')window.studio?.nav();
  $('btnClearSearch').hidden = !el.search.value;
  if (q && q === S.query && !e.isComposing) {
    if (chkLive.checked && !S.searching && !S.searchCompleted && q.length >= 2) runSearch(q, true);
    return;
  }
  liveSearch.cancel();
  ++S.searchSeq;
  S.query = q;
  S.search = q.length >= 2 && chkLive.checked ? localMatches(q) : [];
  S.searching = false;
  S.searchCompleted = false;
  if (q.length >= 2 && chkLive.checked && !S.search.length) {
    if (!el.list.firstElementChild?.classList.contains('skel')) setLoading('Ищем…');
  } else if (S.search.length) paintCatalog();
  else renderList();
  if (!q || e.isComposing) return;
  if (q.length < 2) {
    $('viewSub').textContent = 'Введите ещё один символ для поиска.';
  } else if (!chkLive.checked) {
    $('viewSub').textContent = 'Нажмите «Найти», чтобы выполнить поиск.';
  } else if (cachedSearch(q, S.searchProvider) || /\s$/.test(el.search.value)) {
    runSearch(q, true);
  } else {
    if (!S.search.length) $('viewSub').textContent = 'Ищем…';
    liveSearch(q);
  }
});
el.search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); liveSearch.cancel(); runSearch(el.search.value); }
  else if (e.key === 'Escape') el.search.blur();
});
$('btnSearch').onclick = () => { liveSearch.cancel(); runSearch(el.search.value); };
$('btnClearSearch').addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') e.preventDefault(); // Keep the search field focused while clearing.
});
$('btnClearSearch').onclick = (e) => {
  e.preventDefault();
  liveSearch.cancel();
  ++S.searchSeq;
  el.search.value = '';
  $('btnClearSearch').hidden = true;
  S.query = '';
  S.search = [];
  S.searching = false;
  S.searchCompleted = false;
  renderList();
  $('viewSub').textContent = '';
  if (!isTouchDevice && window.innerWidth > 820) el.search.focus({ preventScroll: true });
};

/* Моя волна */
$('btnRefreshWave').onclick = () => generateWave(true);
el.list.addEventListener('scroll', () => {
  if (S.nav !== 'wave' || S.dailyMode || !S.wave.length || appHidden || !el.list.clientHeight) return;
  if (el.list.scrollHeight - el.list.clientHeight - el.list.scrollTop < 300) void requestMoreWave();
}, { passive: true });

/* ───────────── Плеер ───────────── */
function setBusy(on) {
  el.play.classList.toggle('busy', on);
  if (on) setIcon(el.play, 'spin');
  else setIcon(el.play, audio.paused ? 'play' : 'pause');
}
const setSub = (text) => {
  if (el.artist.textContent === text) return;
  el.artist.textContent = text;
  animateUI(el.artist, [{opacity: .42}, {opacity: 1}], 240);
};

function largeCover(src) {
  if (!src || !/^(?:https?:)?\/\//i.test(src)) return src;
  try {
    const url = new URL(src, 'https://localhost/');
    const host = url.hostname, path = url.pathname;
    if (/(^|\.)sndcdn\.com$/.test(host))
      url.pathname = path.replace(/-(?:large|badge|small|tiny|t\d+x\d+)(?=\.[^.]+$)/, '-t500x500');
    else if (/(^|\.)mzstatic\.com$/.test(host))
      url.pathname = path.replace(/\/\d+x\d+bb(?=\.)/, '/1000x1000bb');
    else if (/^avatars\.yandex\.(net|ru)$/.test(host))
      url.pathname = path.replace(/\/\d+x\d+$/, '/orig');
    else if (/(^|\.)scdn\.co$/.test(host))
      url.pathname = path.replace(/\/ab67616d0000(?:1e02|4851)/,'/ab67616d0000b273');
    return url.href;
  } catch { return src; }
}
let coverRevision = 0,coverFallbackTimer=0;
function paintCover(url) {
  const revision = ++coverRevision;
  clearTimeout(coverFallbackTimer);
  currentArtworkURL='';
  el.coverImg.onload = el.coverImg.onerror = null;
  if (!url) el.coverImg.removeAttribute('src');
  if (!url) {
    el.coverImg.classList.remove('loaded');
    el.coverImg.hidden = true; el.coverPh.hidden = false;
    el.stage.style.removeProperty('--cover-url');
    el.ambient.classList.remove('on');
    return;
  }
  const candidates = [...new Set([largeCover(url), url])];
  const track = S.track;
  if (track) {
    const key = keyOf(track);
    for (const list of [S.search, S.wave, S.daily]) {
      const match = list.find(t => t.cover && keyOf(t) === key && t.cover !== url &&
        (!t.duration || !track.duration || Math.abs(t.duration - track.duration) <= 2));
      if (match) {
        const alternative = largeCover(match.cover);
        if (!candidates.includes(alternative)) candidates.push(alternative);
      }
    }
  }
  let best = 0;
  const showPlaceholder=()=>{
    if(revision!==coverRevision||best)return;
    el.coverImg.classList.remove('loaded');
    el.coverImg.hidden=true;el.coverPh.hidden=false;
  };
  if(!el.coverImg.hidden&&motionEnabled())coverFallbackTimer=setTimeout(showPlaceholder,420);
  else showPlaceholder();
  function loadNext() {
    const src = candidates.shift();
    if (!src) {clearTimeout(coverFallbackTimer);showPlaceholder();return;}
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (revision !== coverRevision) return;
      const size = Math.min(image.naturalWidth, image.naturalHeight);
      if (size > best) {
        best = size;
        clearTimeout(coverFallbackTimer);
        el.coverImg.src = src;
        currentArtworkURL=src;
        if(track)void paintDynamicColors(track,src);
        el.coverImg.hidden = false;
        el.coverPh.hidden = true;
        el.coverImg.classList.add('loaded');
        animateUI(el.coverImg,[{opacity:.35,scale:1.045},{opacity:1,scale:1}],360);
      }
      if (best < 360 && !musicOffline()) loadNext();
    };
    image.onerror = () => { if (revision === coverRevision) loadNext(); };
    image.src = src;
  }
  loadNext();
  el.stage.style.setProperty('--cover-url', `url(${JSON.stringify(url)})`);
  if (isIOS) return; // Keep the theme gradient without a second full-screen blurred cover.
  el.ambient.onload = () => el.ambient.classList.add('on');
  el.ambient.onerror = () => el.ambient.classList.remove('on');
  el.ambient.src = url;
}

function paintTitle(text) {
  const changed = el.title.textContent !== text;
  el.title.textContent = text;
  if (changed) animateUI(el.title.parentElement, [{opacity: .52, translate: '0px 4px'}, {opacity: 1, translate: '0px 0px'}], 245);
  requestAnimationFrame(updateTitleScroll);
}
function updateTitleScroll() {
  const box = el.title.parentElement;
  const dx = box.clientWidth - el.title.scrollWidth;
  box.classList.toggle('marquee', dx < -4);
  box.style.setProperty('--dx', `${dx}px`);
}
if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(updateTitleScroll)).observe(el.title.parentElement);

let artworkRequest = null, artworkTimer = 0;
let nativeArtwork = null, nativeNowPlayingStarted = false, nowPlayingOrder = 0;
let iosLastSync = 0;
function updateMediaSession(track) {
  nativeArtwork = null;
  nativeNowPlayingStarted = false;
  clearTimeout(artworkTimer);
  if (artworkRequest) {
    artworkRequest.onload = artworkRequest.onerror = null;
    artworkRequest = null;
  }
  const publish = artwork => {
    if (S.track !== track || !navigator.mediaSession || !window.MediaMetadata) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title, artist: track.author, artwork
      });
    } catch { /* Metadata must never interrupt audio playback. */ }
  };
  const src = track.cover || (isIOS ? 'interplay.png' : '');
  publish(src ? [{ src }] : []);
  if (!isIOS || !src) return;

  // Give WebKit a self-contained, correctly sized image for expanded Now Playing.
  // Leave the original URL in place if the CDN disallows canvas access.
  const image = new Image();
  artworkRequest = image;
  image.crossOrigin = 'anonymous';
  image.decoding = 'async';
  image.onload = () => {
    if (artworkRequest !== image || S.track !== track) return;
    artworkRequest = null;
    artworkTimer = setTimeout(() => {
      if (S.track !== track) return;
      try {
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      if (!side) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 384;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2,
        side, side, 0, 0, 384, 384);
      const jpeg = canvas.toDataURL('image/jpeg', 0.82);
      if (jpeg.startsWith('data:image/jpeg')) {
        publish([{ src: jpeg, sizes: '384x384', type: 'image/jpeg' }, { src }]);
        if (jpeg.length < 540000) {
          nativeArtwork = { track, data: jpeg.slice(jpeg.indexOf(',') + 1) };
          if (nativeNowPlayingStarted) reportPlayback(!audio.paused);
        }
      }
      } catch { /* The original metadata is still available. */ }
    }, 1400);
  };
  image.onerror = () => {
    if (artworkRequest !== image || S.track !== track) return;
    image.onerror = null;
    image.src = 'interplay.png';
  };
  image.src = src;
}

function reportPlayback(playing, activate = false) {
  if (!isIOS) return;
  const t = S.track;
  if (!t || (!playing && !nativeNowPlayingStarted)) return;
  if (activate) installMediaSessionControls();
  const duration = Number.isFinite(audio.duration) ? audio.duration : Number(t.duration) || 0;
  const position = Math.max(0, audio.currentTime || 0);
  const rate = audio.playbackRate || 1;
  try {
    if (navigator.mediaSession) {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      if (duration > 0) navigator.mediaSession.setPositionState?.({duration, position:Math.min(position,duration), playbackRate:rate});
      else navigator.mediaSession.setPositionState?.();
    }
  } catch {}
  iosLastSync = performance.now();
  nativeNowPlayingStarted = true;
  nowPlayingOrder = Math.max(nowPlayingOrder + 1, Date.now() * 1000);
  const artwork = nativeArtwork?.track === t ? nativeArtwork : null;
  invoke('ios_now_playing', { state: {
    key: keyOf(t).slice(0, 1150), title: String(t.title || '').slice(0, 512), artist: String(t.author || '').slice(0, 512),
    playing, activate: playing && activate, order: nowPlayingOrder, rate, position, duration,
    pausedByUser: !playing && pausedByUser && !audio.ended,
    queueCount: S.queue.length, queueIndex: S.qi,
    ...(artwork && !artwork.sent ? { artwork: artwork.data } : {}),
  } }).then(() => { if (artwork) artwork.sent = true; }).catch(() => {});
}

if (isIOS) window.__TAURI__.event?.listen('ios-media-action', ({payload}) => {
  window.__INTERPLAY_MEDIA_ACTION__(payload.action, payload.positionMs);
}).catch(() => {});

function installMediaSessionControls() {
  if (!navigator.mediaSession) return;
  const handlers = {
    ...(isIOS ? {seekbackward:null, seekforward:null} : {}),
    play: resumePlayback,
    pause: pausePlayback,
    seekto: d => { if (d.seekTime != null) audio.currentTime = d.seekTime; },
    previoustrack: () => window.__INTERPLAY_MEDIA_ACTION__('prev'),
    nexttrack: () => window.__INTERPLAY_MEDIA_ACTION__('next'),
  };
  // Set track commands after removing interval commands. Reapply on source
  // changes/actual playback because WebKit can recreate its media session.
  for (const [action, handler] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* Optional in WebKit. */ }
  }
}
installMediaSessionControls();

function selectTrack(list, idx, strictRecommendation = false) {
  const track = list[idx];
  if (!track) return;
  const strict = strictRecommendation || list === S.wave || list === S.daily;
  // Reopening the player must not interrupt playback, but selecting the same
  // song from strict recommendations must never keep a manual MP3 stream.
  if (S.track && keyOf(track) === keyOf(S.track) && S.failedToken !== S.token &&
      (!track.duration || !S.track.duration || Math.abs(track.duration-S.track.duration)<=5) &&
      strict === isStrictRecommendation(S.track)) {
    // A restored card has no audio source and only a one-item queue. Selecting
    // it must start the selected playlist, not simply open an idle player.
    if (audio.paused && (pausedByUser || !el.play.classList.contains('busy'))) {
      if (restartOnResume || (!audio.currentSrc && !audio.getAttribute('src'))) {
        playFrom(list, idx, strictRecommendation);
        return;
      }
      resumePlayback();
    }
    document.dispatchEvent(new Event('interplay-open-player'));
    return;
  }
  playFrom(list, idx, strictRecommendation);
}

function playFrom(list, idx, strictRecommendation = false, explicitSelection = true) {
  if (idx < 0 || idx >= list.length) return;
  S.personalWaveQueue = list === S.wave;
  S.waveQueue = S.personalWaveQueue || list === S.daily;
  S.strictRecommendationQueue = S.waveQueue || strictRecommendation;
  S.manualSelection = explicitSelection && !S.strictRecommendationQueue;
  S.queue = list === S.wave ? list : list.slice();
  S.qi = idx;
  startTrack(S.queue[S.qi], true);
}

async function startTrack(track, record, secondAttempt = false, position = 0) {
  cancelReconnect();
  S.resumeAt = position;
  warmSearch.cancel();
  planPlaylistWarm.cancel();
  // Strict recommendation playback has its own source provenance. A matching
  // manual search/cache entry must not replace the catalog recording.
  const strict = !!(S.strictRecommendationQueue || S.waveQueue);
  if (strict) {
    track = {...track, recommendationPlayback:true};
  } else {
    if (isStrictRecommendation(track)) track = {...track, recommendationPlayback:false};
    track = playbackVersion(track);
    // A manual metadata row may have reused a known catalog match, but it is
    // still ordinary manual playback, not a radio selection.
    if (isStrictRecommendation(track)) track = {...track, recommendationPlayback:false};
  }
  if (fadeRaf) {
    cancelAnimationFrame(fadeRaf);
    fadeRaf = 0;
    if (!isIOS) audio.volume = clamp(Number(el.vol.value), 0, 1);
  }
  S.secondAttempt = secondAttempt;
  S.startTime = performance.now();
  S.alternative = S.deferredAudio = null;
  pausedByUser = restartOnResume = false;
  const token = ++S.token;
  S.track = track; S.retry = 0; S.retrying = false; S.failedToken = -1; S.activeUrl = '';
  failedStreams.clear();
  clearTimeout(stallTimer);
  // Radio never uses the offline library. For normal online selections, overlap
  // the exact resolver with the initial library listing while retaining saved-file precedence.
  const early = !libraryLoaded && !strict && !track.localId && !musicOffline() &&
    !isCatalogMp3(track.stream_url) && !directStream(track) ? prepareStream(track).catch(()=>null) : null;
  if (!libraryLoaded && !strict) await libraryReady;
  if (token !== S.token || pausedByUser) return;
  window.studio?.onTrack(track);
  const local = strict ? null : savedFiles.get(keyOf(track));
  const known = strict ? null : workingStreams.get(workingTrackKey(track)) || readPublicStream(track);
  const warmed = !strict && isAudiusRoute(track.stream_url) ? cachedResolved(manualResolveKey(track)) : '';
  const direct = strict ? '' : local?.url || (known && Date.now() - known.time < (known.ttl||300000) ? known.url :
    warmed || (isCatalogMp3(track.stream_url) ? track.stream_url : window.studio?.preferred(track) ?? directStream(track)));
  const pending = direct || track.localId || musicOffline() ? null : early
    ? early.then(url=>url || resolveForPlayback(track,token)) : resolveForPlayback(track, token);
  showLocalStatus();
  const key = keyOf(track);
  if (S.shuffle && record) {
    if (S.history[S.history.length - 1] !== key) S.history.push(key);
    S.played.add(key);
  }

  paintTitle(track.title);
  setSub(track.author || 'Подключаем поток…');
  requestAnimationFrame(() => {
    if (token !== S.token) return;
    paintCover(track.cover);
    paintDynamicColors(track);
  });
  updateMediaSession(track);
  el.like.classList.toggle('liked', isLiked(track));
  S.lyricsFor = null;
  if (S.lyricsOpen) showLyricsLoading(track);
  markActive();

  if (window.hlsInstance) { window.hlsInstance.destroy(); window.hlsInstance = null; }
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  el.seek.value = 0; el.seek.style.setProperty('--val', '0%');
  el.cur.textContent = '0:00'; el.dur.textContent = track.duration ? fmt(track.duration) : '0:00';
  setBusy(true);

  try {
    if (!local && !track.localId && musicOffline()) {
      const connected = await checkMusicRoute();
      if (token !== S.token || pausedByUser) return;
      if (!connected) { failTrack(token); return; }
    }
    if (track.localId && !local) throw new Error('Файл недоступен');
    const url = direct || await (pending || resolveForPlayback(track, token));
    if (token !== S.token || pausedByUser) return;
    await launchStream(url, token);
    if (token === S.token) { if (!strict) rememberPublicStream(track, url); preloadNext(); }
  } catch (err) {
    if (token !== S.token) return;
    if (pausedByUser || S.retrying || audioIsPlaying()) return;
    if (err.name === 'NotAllowedError') {
      if (isIOS) setSub('Нажмите ▶, чтобы начать воспроизведение');
      setBusy(false);
      return;
    }
    await retryTrackWithFallback(token, track);
  }
}

let activeLocalBlob = null;

function isCatalogMp3(url) {
  return typeof url === 'string' && url.startsWith('https://rus.hitmotop.com/') && url.split('?')[0].endsWith('.mp3');
}

async function playUrl(url) {
  const token = S.token;
  let hls;
  window.hlsInstance?.destroy();
  window.hlsInstance = null;
  try {
    let src = url;
    const attempt = S.streamAttempt;
    if (isCatalogMp3(url)) {
      // iPhone can start progressive MP3 without awaiting a full IPC download.
      // Keep Android and Windows on their proven validated Blob route: Android's
      // WebView can stall on this direct host before the native fallback even begins.
      if (isIOS) {
        let directTimer;
        try {
          audio.src = url;
          await Promise.race([audio.play(), new Promise((_, reject) => {
            directTimer = setTimeout(() => reject(new Error('MP3 startup timeout')), 2600);
          })]);
          if (token !== S.token || attempt !== S.streamAttempt || pausedByUser) throw new DOMException('Track changed','AbortError');
          if (activeLocalBlob) { URL.revokeObjectURL(activeLocalBlob); activeLocalBlob = null; }
          return;
        } catch (error) {
          if (token !== S.token || attempt !== S.streamAttempt || pausedByUser || error.name === 'NotAllowedError') throw error;
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } finally { clearTimeout(directTimer); }
      }
      // The native reader validates complete MP3s when direct playback is unavailable.
      const prewarmed = takeWarmMp3(url);
      let request = attempt?.resume || prewarmed || invoke('player_mp3', {url});
      if (attempt) attempt.download = request;
      let bytes;
      try { bytes = await request; }
      catch (error) {
        // A failed speculative download is never a failed user selection.
        if (request!==prewarmed || token!==S.token || attempt!==S.streamAttempt || pausedByUser) throw error;
        request=invoke('player_mp3',{url});
        if (attempt) attempt.download=request;
        bytes=await request;
      }
      if (token !== S.token || attempt !== S.streamAttempt || pausedByUser) throw new DOMException('Track changed','AbortError');
      url = new Blob([bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)], {type:'audio/mpeg'});
    }

    if (url instanceof Blob) {
      if (activeLocalBlob) URL.revokeObjectURL(activeLocalBlob);
      activeLocalBlob = URL.createObjectURL(url);
      src = activeLocalBlob;
    } else if (activeLocalBlob) {
      URL.revokeObjectURL(activeLocalBlob);
      activeLocalBlob = null;
    }

    const hlsSource = typeof src === 'string' && src.includes('.m3u8');
    const prefersNativeHls = isIOS && hlsSource && !!audio.canPlayType('application/vnd.apple.mpegurl');
    const isHls = hlsSource && !prefersNativeHls && window.Hls && Hls.isSupported();
    if (!isHls && typeof src === 'string' && !src.startsWith('blob:')) useNativeAudio();
    if (isHls) {
      // Keep several segments ready before Android throttles background timers.
      hls = new Hls({ enableWorker: false, maxBufferLength: window.AndroidMedia ? 90 : 30, ...window.studio?.hlsOptions(),
        startPosition: attempt?.position || -1, backBufferLength: 15 });
      window.hlsInstance = hls;
      await new Promise((resolve, reject) => {
        let started = false;
        hls.once(Hls.Events.DESTROYING, () => reject(new Error('Поток остановлен')));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal || token !== S.token) return;
          if (!started) reject(new Error(data.details));
          else if (window.hlsInstance === hls) retryTrackWithFallback(token, S.track);
        });
        hls.once(Hls.Events.MANIFEST_PARSED, () => {
          window.studio?.selectLevel(hls);
          if (token !== S.token || pausedByUser) { reject(new DOMException('Paused', 'AbortError')); return; }
          audio.play().then(() => { started = true; resolve(); }, reject);
        });
        hls.attachMedia(audio);
        hls.loadSource(src);
      });
    } else {
      audio.src = src;
      await audio.play();
    }
  } catch (err) {
    if (hls && window.hlsInstance === hls) {
      window.hlsInstance = null;
      hls.destroy();
    }
    throw err;
  }
}

// Keep only known working replacements in memory. Signed URLs may expire or change network.
const workingStreams = new Map();
// Persist only confirmed, public, unsigned downloads. Signed URLs and
// credentials stay out of persistent storage.
const publicCacheKey = 'interplay.publicAudio.v1';
const publicCacheTTL = 2 * 60 * 1000;
const publicTrackKey = t => JSON.stringify([keyOf(t), Math.round(t.duration || 0), t.source || '', t.provider || '']);
// Keep provider addresses only in memory (they may contain expiring credentials).
const workingTrackKey = t => JSON.stringify([publicTrackKey(t), t.stream_url || '']);
function publicAudioURL(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'rus.hitmotop.com' &&
      !u.port && !u.username && !u.password && !u.search && !u.hash &&
      /^\/get\/music\/[^?#]+\.mp3$/i.test(u.pathname);
  } catch { return false; }
}
function publicStreams() {
  try {
    const value = JSON.parse(localStorage.getItem(publicCacheKey) || '[]');
    return Array.isArray(value) ? value.filter(v => v && typeof v.key === 'string' &&
      publicAudioURL(v.url) && Number.isFinite(v.expiresAt) &&
      v.expiresAt > Date.now() && v.expiresAt <= Date.now() + publicCacheTTL).slice(-32) : [];
  } catch { return []; }
}
function readPublicStream(track) {
  if (track.localId || musicOffline()) return null;
  const entry = publicStreams().find(v => v.key === publicTrackKey(track));
  return entry ? {url:entry.url, time:entry.expiresAt - publicCacheTTL} : null;
}
function rememberPublicStream(track, url) {
  if (track.localId || !publicAudioURL(url) || musicOffline()) return;
  try {
    const list = publicStreams().filter(v => v.key !== publicTrackKey(track));
    list.push({key:publicTrackKey(track), url, source:'hitmotop', expiresAt:Date.now()+publicCacheTTL});
    localStorage.setItem(publicCacheKey, JSON.stringify(list.slice(-32)));
  } catch {}
}
function forgetPublicStream(track) {
  try { localStorage.setItem(publicCacheKey, JSON.stringify(publicStreams().filter(v => v.key !== publicTrackKey(track)))); } catch {}
}
const failedStreams = new Set();
let stallTimer = 0;
let routeVersion = 0, routeCheck = null, reachableUntil = 0, nextSearchProbe = 0, reconnect = null;
const musicOffline = () => navigator.onLine === false && Date.now() >= reachableUntil;

// Verify an offline hint once per group of requests. Playback of saved files
// never depends on this check. Expire the result even on silent VPN changes.
async function checkMusicRoute() {
  if (!musicOffline()) return true;
  if (!routeCheck) {
    const version = routeVersion;
    nextSearchProbe = Date.now() + 8000;
    const job = invoke('music_reachable').then(ok => {
      if (version === routeVersion && ok) reachableUntil = Date.now() + 60000;
    }).catch(() => {}).finally(() => { if (routeCheck === job) routeCheck = null; });
    routeCheck = job;
  }
  await routeCheck;
  return !musicOffline();
}

function resetStreamHints() {
  routeVersion++;
  reachableUntil = nextSearchProbe = 0;
  routeCheck = null;
  pendingStreams.clear();
  resolvedStreams.clear();
  nextMp3Warm=null; nextMp3AttemptToken=-1;
  try { localStorage.removeItem(publicCacheKey); } catch {}
  window.studio?.clearStreamHints?.();
  invoke('clear_stream_cache').catch(() => {});
  waveUpdated = 0;
  workingStreams.clear();
  waveFailures.clear();
  radioRelated.clear();
  searchCache.clear();
}
function cancelReconnect() {
  clearTimeout(reconnect?.timer);
  reconnect = null;
}
function waitForConnection(token) {
  cancelReconnect();
  const job = reconnect = {token, position:S.resumeAt || audio.currentTime || 0, until:Date.now()+120000};
  setSub('Нет сети. Ждём подключения…');
  // Some VPN switches do not emit an online event. Check only a few times
  // after an interruption. Every continuation belongs to this play request.
  let delay = 2500;
  async function check() {
    if (reconnect !== job || token !== S.token || pausedByUser) return;
    if (Date.now() >= job.until) {
      cancelReconnect();
      setSub('Нет подключения. Нажмите, чтобы повторить');
      return;
    }
    const ok = await invoke('music_reachable').catch(() => false);
    if (reconnect !== job || token !== S.token || pausedByUser) return;
    if (ok) { onRouteChange(true); return; }
    delay = Math.min(delay * 2, 30000);
    job.timer = setTimeout(check, Math.max(0, Math.min(delay, job.until - Date.now())));
  }
  job.timer = setTimeout(check, delay);
}
function onRouteChange(confirmed = false) {
  resetStreamHints();
  if (confirmed === true) reachableUntil = Date.now()+60000;
  // Don't restart healthy, buffered playback or a song paused by the listener.
  const resume = reconnect;
  if (!resume || pausedByUser || resume.token !== S.token || Date.now() > resume.until || audioIsPlaying()) return;
  if (musicOffline()) return;
  startTrack(S.track, false, false, resume.position);
}
window.addEventListener('offline', resetStreamHints);
window.addEventListener('online', () => onRouteChange());
// NetworkInformation also fires on routine RTT/downlink changes.
let connectionType = navigator.connection?.type;
navigator.connection?.addEventListener?.('change', () => {
  const type = navigator.connection?.type;
  if (type !== connectionType) {
    connectionType = type;
    onRouteChange();
  }
});

function audioIsPlaying() {
  return !audio.paused && !audio.error && audio.readyState >= 3;
}

function retryQuery(track) {
  const original = track.fallback_query || [track.author, track.title].join(' ').trim();
  if (!track.title || !track.author) return original;
  const artist = (track.author || '').split(/\s+(?:feat|ft)\.?\s+|,\s+/i)[0].trim();
  const title = (track.title || '').replace(/\s*[\[(]prod\.?\s+[^\])]*[\])]\s*(?:\d{4}\.?)?$/i, '').trim();
  return artist && title && (title !== track.title || artist !== track.author) ? artist + ' ' + title : original;
}

function alternativeStream(track, excludedUrls) {
  if (isStrictRecommendation(track)) return prepareStrictStream(track, true, excludedUrls).catch(() => '');
  const args = { streamUrl: '', force: true, excludedUrls,
    fallbackQuery: retryQuery(track),
    expectedArtist: track.author || null, expectedTitle: track.title || null,
    duration: Math.round(track.duration || 0) };
  const key = JSON.stringify(args);
  if (!pendingStreams.has(key)) {
    const request = invoke('resolve_audio_url', args).catch(() => '')
      .finally(() => { if (pendingStreams.get(key) === request) pendingStreams.delete(key); });
    pendingStreams.set(key, request);
  }
  return pendingStreams.get(key);
}

async function launchStream(url, token) {
  clearTimeout(stallTimer);
  S.activeUrl = url;
  const attempt = S.streamAttempt = {position: S.resumeAt || 0};
  if (S.deferredAudio && S.deferredAudio.url === url) {
    attempt.resume = S.deferredAudio.request;
    S.deferredAudio = null;
  }
  let timer, warmup;
  const slowCandidate = typeof url === 'string' && /^https:\/\/([\w-]+\.)*hitmotop\.com\//i.test(url);
  const remote = typeof url === 'string' && /^https?:/.test(url) && (isStrictRecommendation(S.track)||!savedFiles.has(keyOf(S.track)));
  // Start looking while the original is still buffering. Switch only to a
  // verified replacement, and only if the player has not started yet.
  const backup = new Promise((_, reject) => {
    // Resolve a same-recording backup while the media route has no decoded data.
    // Never interrupt a decoder that is already receiving playable bytes.
    if (!remote || isStrictRecommendation(S.track) || S.retrying || navigator.connection?.saveData) return;
    // Never interrupt the exact validated native MP3 transfer with speculative
    // catalog requests; on iPhone its direct attempt has its own bounded fallback.
    if (isCatalogMp3(url)) return;
    warmup = setTimeout(async () => {
      const stalled = () => token === S.token && !pausedByUser && !S.retrying &&
        S.activeUrl === url && S.streamAttempt===attempt && !audioIsPlaying() && !audio.currentTime && audio.readyState<2 &&
        (!attempt.progressAt || performance.now()-attempt.progressAt>1200);
      if (!stalled()) return;
      const request = alternativeStream(S.track, [...failedStreams, url]);
      const candidate = { url, request };
      S.alternative = candidate;
      const next = await request;
      if (next && next !== url && S.alternative === candidate && stalled()) {
        // A successful HTTP probe isn't a playback guarantee. Keep a pending
        // native download available until the replacement actually starts.
        if (attempt.download) S.deferredAudio = {url, request:attempt.download};
        candidate.ready = next;
        reject(new Error('Готов запасной поток'));
      }
    }, slowCandidate ? 2400 : 2200);
  });
  try {
    await Promise.race([
      playUrl(url), backup,
      new Promise((_, reject) => {
        const maxWait=systemVolume?(remote?14000:10000):!remote?10000:slowCandidate?11000:12000;
        const firstWait=remote&&!slowCandidate?(systemVolume?7200:6500):maxWait;
        const timeout=()=>reject(new Error('Источник не начал воспроизведение'));
        timer=setTimeout(()=>{
          // Keep the previous generous limit for data actively arriving, a
          // working decoder or the validated native file download. Dead routes
          // without any progress leave promptly instead of waiting 12–14s.
          if(maxWait>firstWait && token===S.token && attempt===S.streamAttempt &&
              (attempt.download || audio.readyState>=2 || audio.currentTime>0 ||
               (attempt.progressAt && performance.now()-attempt.progressAt<1500)))
            timer=setTimeout(timeout,maxWait-firstWait);
          else timeout();
        },firstWait);
      }),
    ]);
    if (token === S.token) {
      S.deferredAudio = null;
      S.retryPosition = audio.currentTime;
    }
  } catch (error) {
    if (token === S.token && S.streamAttempt === attempt && S.activeUrl === url && !pausedByUser && audioIsPlaying()) {
      S.retryPosition = audio.currentTime;
      return;
    }
    if (token === S.token && S.streamAttempt === attempt && S.activeUrl === url && !audio.error && error.name !== 'AbortError' && error.name !== 'NotAllowedError') {
      window.hlsInstance?.destroy();
      window.hlsInstance = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    throw error;
  } finally {
    if (S.streamAttempt === attempt) S.streamAttempt = null;
    clearTimeout(timer); clearTimeout(warmup);
  }
}

async function spareStream(track, token) {
  if (isStrictRecommendation(track)) return '';
  // A later search batch may have found another source after the user tapped the row.
  const key = keyOf(track);
  const soundcloud = new Set();
  const versions = [track, S.search.find(t => keyOf(t) === key), S.wave.find(t => keyOf(t) === key), S.daily.find(t => keyOf(t) === key)];
  for (const version of versions) {
    if (!version || (track.duration && version.duration && Math.abs(track.duration - version.duration) > 5)) continue;
    for (const url of [version.stream_url, ...(version.alternatives || [])]) {
      if (!url || failedStreams.has(url)) continue;
      if (directStream({ stream_url: url }) || url.startsWith('https://rus.hitmotop.com/')) return url;
      if (url.startsWith('sc_api:') && url !== track.stream_url) soundcloud.add(url);
    }
  }
  if (!soundcloud.size || token !== S.token) return '';
  const variants = [...soundcloud].slice(0, 2);
  const excludedUrls = [...failedStreams];
  return Promise.any(variants.map(async streamUrl => {
    const resolved = await invoke('resolve_audio_url', {streamUrl, fallbackQuery:'', excludedUrls,
      expectedArtist:track.author||null, expectedTitle:track.title||null});
    if (token !== S.token || !resolved || failedStreams.has(resolved)) throw Error('Нет потока');
    return resolved;
  })).catch(() => '');
}

async function retryTrackWithFallback(token, track) {
  if (pausedByUser || token !== S.token || S.retrying || S.failedToken === token) return;
  const position = S.resumeAt || audio.currentTime || 0;
  S.resumeAt = position;
  if (isStrictRecommendation(track)) {
    S.retrying = true;
    clearTimeout(stallTimer);
    try {
      if (musicOffline() && !await checkMusicRoute()) { failTrack(token); return; }
      if (token !== S.token || pausedByUser) return;
      const previous = S.activeUrl;
      // A broken recording may have an expired signed SoundCloud URL.
      // Refresh only the exact catalog recording, never search by title.
      if (S.retry >= 2) { failTrack(token); return; }
      S.retry++;
      const url = await prepareStrictStream(track, true, S.retry === 1 ? [] : [previous].filter(Boolean));
      if (token !== S.token || pausedByUser) return;
      await launchStream(url, token);
      if (token === S.token) preloadNext();
    } catch (error) {
      if (token === S.token && !pausedByUser && error.name !== 'NotAllowedError') failTrack(token);
    } finally { if (token === S.token) S.retrying = false; }
    return;
  }
  const saved = savedFiles.get(keyOf(track));
  if (systemVolume && saved && S.activeUrl === saved.url && !failedStreams.has(saved.url)) {
    failedStreams.add(saved.url);
    S.retrying = true;
    clearTimeout(stallTimer);
    try {
      const blob = await localAudioBlob(saved, token);
      if (token !== S.token || pausedByUser) return;
      await launchStream(blob, token);
      return;
    } catch {
      if (token !== S.token || pausedByUser) return;
    } finally { if (token === S.token) S.retrying = false; }
  }
  if (track.localId) {
    if (S.personalWaveQueue) { failTrack(token); return; }
    S.failedToken = token;
    clearTimeout(stallTimer);
    setBusy(false);
    setSub('Не удалось открыть аудиофайл');
    return;
  }
  S.retrying = true;
  clearTimeout(stallTimer);
  workingStreams.delete(workingTrackKey(track));
  resolvedStreams.delete(manualResolveKey(track));
  forgetPublicStream(track);
  try {
    if (saved && S.activeUrl !== saved.url && !failedStreams.has(saved.url)) {
      await launchStream(saved.url, token);
      return;
    }
    if (musicOffline() && !await checkMusicRoute()) { failTrack(token); return; }
    if (token !== S.token || pausedByUser) return;
    // Once a song has started a network outage is more likely than a bad
    // recording. Give the same recording one fresh connection before switching.
    if (position > 0 && S.retry === 0 && !saved && typeof S.activeUrl === 'string' && S.activeUrl) {
      S.retry++;
      const original = S.activeUrl;
      S.alternative = null;
      try {
        let fresh = original;
        if (track.stream_url?.startsWith('sc_api:')) {
          fresh = await invoke('resolve_audio_url', {streamUrl:track.stream_url, fallbackQuery:'',
            duration:Math.round(track.duration || 0), refresh:true,
            expectedArtist:track.author||null, expectedTitle:track.title||null});
        }
        if (token !== S.token || pausedByUser || audioIsPlaying()) return;
        await launchStream(fresh, token);
        return;
      } catch {
        if (token !== S.token || pausedByUser) return;
        failedStreams.add(original);
      }
    }
    while (token === S.token && S.retry < 3) {
      if (typeof S.activeUrl === 'string' && S.activeUrl) failedStreams.add(S.activeUrl);
      S.retry++;
      setSub(`Пробуем другой источник ${S.retry}/3…`);
      const warm = S.alternative?.url === S.activeUrl ? S.alternative : null;
      S.alternative = null;
      const resumed = !warm?.ready && S.deferredAudio?.url;
      if (resumed) failedStreams.delete(resumed);
      const spare = warm?.ready || resumed || await spareStream(track, token);
      if (token !== S.token || pausedByUser) return;
      // A metadata-only attempt has already queried all catalogs. Don't wait for
      // the same long timeout a second time unless a shorter query is available.
      if (!spare && !warm && !S.activeUrl && !track.stream_url &&
          performance.now() - S.startTime > 3500 &&
          retryQuery(track) === (track.fallback_query || [track.author, track.title].join(' ').trim())) break;
      const url = spare || await (warm?.request || alternativeStream(track, [...failedStreams]));
      if (token !== S.token || pausedByUser) return;
      if (!url || failedStreams.has(url)) break;
      try {
        await launchStream(url, token);
        if (token !== S.token) return;
        if (workingStreams.size >= 64) workingStreams.delete(workingStreams.keys().next().value);
        workingStreams.set(workingTrackKey(track), {url,time:Date.now(),ttl:track.source==='audius'||isAudiusRoute(track.stream_url)?45000:300000});
        rememberPublicStream(track, url);
        preloadNext();
        return;
      } catch (err) {
        if (token !== S.token || pausedByUser || err.name === 'NotAllowedError') return;
      }
    }
    if (token === S.token) failTrack(token);
  } catch {
    if (token === S.token) failTrack(token);
  } finally {
    if (token === S.token) S.retrying = false;
  }
}

// Some WebViews never emit an error when the network route changes mid-song.
function watchBuffer() {
  clearTimeout(stallTimer);
  const token = S.token, url = S.activeUrl, position = audio.currentTime;
  if (!url || !position || S.retrying || audio.paused || S.streamAttempt) return;
  stallTimer = setTimeout(() => {
    if (token === S.token && S.activeUrl === url && !audio.paused && !audio.ended &&
        audio.readyState < 3 && Math.abs(audio.currentTime - position) < .25) {
      retryTrackWithFallback(token, S.track);
    }
  }, systemVolume ? 8200 : 4500);
}
onAudio('waiting', watchBuffer);
onAudio('stalled', watchBuffer);
onAudio('progress',()=>{if(S.streamAttempt)S.streamAttempt.progressAt=performance.now();});

function failTrack(token) {
  if (token !== S.token || S.failedToken === token || pausedByUser || audioIsPlaying()) return;
  if (!S.manualSelection && !S.resumeAt && !S.secondAttempt && performance.now() - S.startTime < 1800 && !musicOffline() && !S.track.localId && !audio.currentTime && S.retry <= 1 && !S.track.stream_url) {
    startTrack(S.track, false, true);
    return;
  }
  S.failedToken = token;
  setBusy(false);
  if (musicOffline()) {
    waitForConnection(token);
    return;
  }
  if (S.resumeAt > 0 && !S.track.localId && !isStrictRecommendation(S.track)) {
    setSub(S.personalWaveQueue ? 'Проверяем соединение…' : 'Поток прервался. Нажмите, чтобы продолжить');
    // Keep reconnect semantics for a network outage, skip only a broken stream.
    invoke('music_reachable').catch(()=>false).then(ok => {
      if (token!==S.token || S.failedToken!==token || pausedByUser) return;
      if (!ok) waitForConnection(token);
      else if (S.personalWaveQueue) advanceFailedTrack(token);
    });
    return;
  }
  advanceFailedTrack(token);
}
function advanceFailedTrack(token) {
  if (S.manualSelection && !S.strictRecommendationQueue && !S.waveQueue) {
    // A failed explicit selection is not a successful play of a different song.
    setSub('Трек недоступен. Нажмите ▶, чтобы повторить');
    return;
  }
  if ((S.strictRecommendationQueue || S.waveQueue) && S.track) {
    if (waveFailures.size >= 100) waveFailures.delete(waveFailures.keys().next().value);
    waveFailures.set(keyOf(S.track), Date.now() + 5 * 60 * 1000);
  }
  S.failStreak++;
  if (S.personalWaveQueue ? S.failStreak <= wavePageSize : S.failStreak < 4 && S.queue.length > 1) {
    setSub('Трек недоступен, переключаем…');
    setTimeout(() => { if (token === S.token && S.failedToken === token && !pausedByUser) playNext(false,true); }, 900);
  } else {
    setSub('Трек недоступен');
    toast('Не удалось найти поток для этого трека', 'x');
  }
}

const pendingStreams = new Map();
const resolvedStreams = new Map();
let nextMp3Warm = null, nextMp3AttemptToken=-1;
const RESOLVED_STREAM_TTL=45000;
function cachedResolved(key) {
  const hit=resolvedStreams.get(key);
  if (hit && hit.network===routeVersion && hit.until>Date.now() && !failedStreams.has(hit.url)) return hit.url;
  resolvedStreams.delete(key);
  return '';
}
function rememberResolved(key,url,network) {
  if (network!==routeVersion || typeof url!=='string' || !url) return;
  if (resolvedStreams.size>=64) resolvedStreams.delete(resolvedStreams.keys().next().value);
  resolvedStreams.set(key,{url,network,until:Date.now()+RESOLVED_STREAM_TTL});
}
function manualResolveArgs(track) {
  const streamUrl=track.stream_url||'';
  return {streamUrl,fallbackQuery:streamUrl?'':track.fallback_query||[track.author,track.title].join(' ').trim(),
    duration:Math.round(track.duration||0),expectedArtist:track.author||null,expectedTitle:track.title||null};
}
const manualResolveKey=track=>JSON.stringify(['manual',manualResolveArgs(track)]);
function isAudiusRoute(value) {
  try {const url=new URL(value);return url.protocol==='https:' && url.hostname==='api.audius.co' &&
    /^\/v1\/tracks\/[^/]+\/stream$/.test(url.pathname);}
  catch {return false;}
}
function isStrictRecommendation(track) {
  if (!track) return false;
  return track.recommendationPlayback ?? !!(track.verifiedWave && track.catalogSource && track.recommendationEvidence);
}
function prepareStrictStream(track, refresh = false, excludedUrls = []) {
  if (!RecommendationPolicy.allowedAudio(track)) return Promise.reject(new Error('Unverified recommendation audio'));
  const args = {streamUrl:track.stream_url, source:track.source, provider:track.provider || null,
    duration:Math.round(track.duration || 0), refresh, force:refresh, excludedUrls};
  const key = JSON.stringify(['strict',args]);
  const cacheKey=JSON.stringify(['strict',{...args,refresh:false,force:false,excludedUrls:[]}]);
  if (refresh || excludedUrls.length) resolvedStreams.delete(cacheKey);
  else {const known=cachedResolved(cacheKey);if (known) return Promise.resolve(known);}
  if (!pendingStreams.has(key)) {
    const network = routeVersion;
    const request = invoke('resolve_recommendation_audio',args).then(url => {
      if (!url || network !== routeVersion) throw new DOMException('Network changed','AbortError');
      rememberResolved(cacheKey,url,network);
      return url;
    }).finally(() => { if (pendingStreams.get(key) === request) pendingStreams.delete(key); });
    pendingStreams.set(key,request);
  }
  return pendingStreams.get(key);
}
function directStream(track) {
  const url = track.stream_url;
  // Hitmotop can redirect download links to HTML; resolve and validate them first.
  return /^https?:\/\/([\w-]+\.)*hitmotop\.com\//i.test(url) ? '' : audioLink(url);
}

function audioLink(url) {
  return /^https?:\/\//i.test(url)
    && !/apple\.com|p\.scdn\.co|preview/i.test(url) ? url : '';
}

function playbackVersion(track) {
  if (isStrictRecommendation(track)) return track;
  const playable = playableVersion(track);
  if (playable || track.localId || track.stream_url) return playable || track;
  // Imported playlists may only have metadata. Reuse an exact catalog match.
  const key = keyOf(track);
  for (const list of [S.search, S.wave, S.daily]) {
    for (const candidate of list) {
      if (candidate.localId || keyOf(candidate) !== key ||
          (track.duration && (!candidate.duration || Math.abs(track.duration - candidate.duration) > 2))) continue;
      const match = playableVersion(candidate);
      if (match) return {...match, title:track.title, author:track.author, cover:track.cover || match.cover};
    }
  }
  return track;
}
async function resolveForPlayback(track, token) {
  const primary = prepareStream(track);
  if (isStrictRecommendation(track) || !track.stream_url || navigator.connection?.saveData) return primary;
  let timer, begin, started=false;
  const fallback = new Promise((resolve,reject) => {
    begin=()=>{
      if(started)return;
      started=true;
      clearTimeout(timer);
      if(token!==S.token||pausedByUser){reject(new DOMException('Track changed','AbortError'));return;}
      const request=alternativeStream(track,[track.stream_url]);
      S.alternative={url:'',request};
      request.then(url=>{
        if(token!==S.token||pausedByUser||!url) reject(new Error('No matching backup'));
        else resolve(url);
      },reject);
    };
    timer=setTimeout(begin,850);
  });
  try {
    return await Promise.any([primary.catch(error=>{begin();throw error;}),fallback]);
  } finally {clearTimeout(timer);}
}
function prepareStream(track, warmAudius=false) {
  if (isStrictRecommendation(track)) return prepareStrictStream(track);
  const args=manualResolveArgs(track),cacheKey=manualResolveKey(track);
  const known=cachedResolved(cacheKey);
  if(known)return Promise.resolve(known);
  if(warmAudius&&isAudiusRoute(args.streamUrl))args.warmAudius=true;
  const key=JSON.stringify(['manual',args]);
  if (!pendingStreams.has(key)) {
    const network=routeVersion;
    const request = invoke('resolve_audio_url',args).then(url=>{
      if(!url||network!==routeVersion)throw new DOMException('Network changed','AbortError');
      rememberResolved(cacheKey,url,network);
      return url;
    }).finally(() => { if (pendingStreams.get(key) === request) pendingStreams.delete(key); });
    pendingStreams.set(key, request);
  }
  return pendingStreams.get(key);
}

function warmStream(track) {
  if (!track || track.localId || musicOffline() || eco() || navigator.connection?.saveData || appHidden) return;
  if (isStrictRecommendation(track)) return prepareStrictStream(track).catch(() => {});
  if (savedFiles.has(keyOf(track)) || (directStream(track) && !isAudiusRoute(track.stream_url))) return;
  const version = playbackVersion(track);
  if (!directStream(version) || isAudiusRoute(version.stream_url)) return prepareStream(version,isAudiusRoute(version.stream_url)).catch(() => {});
}

// At most one exact, public next MP3 transfer, near the end of playback on
// Windows. It retains the normal validated Blob/EQ route and is never persisted.
function warmNextNativeMp3() {
  if(systemVolume||S.waveQueue||S.strictRecommendationQueue||S.shuffle||S.repeat!=='off'||
      appHidden||eco()||musicOffline()||navigator.connection?.saveData||!window.studio?.cache?.()||
      audio.paused||!audioIsPlaying()||S.queue.length<2||nextMp3AttemptToken===S.token)return;
  const next=S.queue[nextIndex(true)];
  if(!next||keyOf(next)===keyOf(S.track)||next.localId||savedFiles.has(keyOf(next))||!publicAudioURL(next.stream_url))return;
  const url=next.stream_url,network=routeVersion;
  if(nextMp3Warm && (!nextMp3Warm.settled || (nextMp3Warm.url===url&&nextMp3Warm.network===network&&nextMp3Warm.until>Date.now())))return;
  nextMp3AttemptToken=S.token;
  const warm={url,network,until:Date.now()+60000,settled:false};
  warm.request=invoke('player_mp3',{url});
  nextMp3Warm=warm;
  warm.request.then(()=>{warm.settled=true;},()=>{warm.settled=true;if(nextMp3Warm===warm)nextMp3Warm=null;});
}
function takeWarmMp3(url) {
  const warm=nextMp3Warm;
  if(!warm||warm.url!==url||warm.network!==routeVersion||warm.until<=Date.now())return null;
  nextMp3Warm=null;
  return warm.request;
}
function preloadNext() {
  // Resolve only the immediate next candidate on mobile; never attach a second audio element.
  if (S.shuffle || S.queue.length < 2 || appHidden || eco() || navigator.connection?.saveData) return;
  const nextIndexValue = nextIndex(true);
  const next = S.queue[nextIndexValue];
  if (!next) return;
  const token = S.token, network = routeVersion;
  const queue = S.queue;
  warmStream(next);
  if (!systemVolume) {
    window.studio?.warm(next);
    if (S.personalWaveQueue) {
      // One candidate at a time, after playback has had time to buffer.
      setTimeout(async () => {
        for (const candidate of queue.slice(nextIndexValue + 1, nextIndexValue + 3)) {
          if (token !== S.token || network !== routeVersion || queue !== S.queue ||
              pausedByUser || appHidden || !audioIsPlaying() || !canQueue(candidate)) return;
          await warmStream(candidate);
        }
      }, 1800);
    }
  }
}

function canQueue(track) {
  const strict = S.strictRecommendationQueue || S.waveQueue;
  if (strict && (!RecommendationPolicy.allowedAudio(track) || musicOffline() ||
      waveFailures.get(keyOf(track)) > Date.now())) return false;
  if (S.personalWaveQueue && !availableForWave(track)) return false;
  if (S.waveQueue && window.studio?.allowed(track) === false) return false;
  return !musicOffline() || savedFiles.has(keyOf(track));
}

function radioNext(t) {
  const radio=window.studio.radio;
  if (!canQueue(t) || radio.heard(t)) return false;
  if (!radio.third(t)) return true;
  // Diversity is a preference, not a dead end for a one-artist taste profile.
  const pending=S.shuffle ? S.queue : S.queue.slice(S.qi+1);
  return !pending.some(item=>item!==t && canQueue(item) && !radio.heard(item) && !radio.third(item));
}
function stepIndex(step, stop) {
  const n = S.queue.length;
  for (let offset = 1; offset <= n; offset++) {
    const index = S.qi + offset * step;
    if (stop && index >= n) break;
    const i = (index + n) % n;
    if (S.personalWaveQueue && step>0 ? radioNext(S.queue[i]) : canQueue(S.queue[i])) return i;
  }
  return -1;
}

function nextIndex(auto) {
  const q = S.queue;
  if (!q.length) return -1;
  if (S.personalWaveQueue) {
    if (!S.shuffle) return stepIndex(1, true);
    const current = S.track ? keyOf(S.track) : '';
    const unheard = q.map((t, i) => i).filter(i => radioNext(q[i]) && keyOf(q[i]) !== current);
    return unheard.length ? unheard[Math.floor(Math.random() * unheard.length)] : -1;
  }
  if (S.shuffle && q.length > 1) {
    const cur = S.track ? keyOf(S.track) : '';
    const available = q.map((t, i) => i).filter(i => canQueue(q[i]) && keyOf(q[i]) !== cur);
    let pool = available.filter(i => !S.played.has(keyOf(q[i])));
    if (!pool.length) {
      if (auto && chkStop.checked) return -1;
      S.played = new Set(cur ? [cur] : []);
      pool = available;
      if (!pool.length) return stepIndex(1, false);
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }
  return stepIndex(1, auto && chkStop.checked);
}

async function playNext(auto, failureAdvance = false) {
  let i = nextIndex(auto);
  if (i < 0 && musicOffline() && S.queue.length) {
    const current = S.token;
    if (await checkMusicRoute()) i = nextIndex(auto);
    if (current !== S.token || (auto && pausedByUser)) return;
  }
  if (i < 0 && S.personalWaveQueue && (!auto || waveAutoRefillEnabled())) {
    const token = S.token;
    await requestMoreWave(true);
    if (S.token !== token || !S.personalWaveQueue || (auto && pausedByUser)) return;
    i = nextIndex(auto);
  }
  if (!auto && i >= 0 && i !== S.qi && S.track && window.studio?.allowed(S.track) && S.failedToken !== S.token &&
      !audio.paused && !audio.error && audio.currentTime > 0 && audio.currentTime < 12) {
    window.studio?.skipTrack(S.track);
    if (S.personalWaveQueue && !S.shuffle) {
      radioFeedback(S.track);
      i = nextIndex(auto);
    }
  }
  if (i < 0) {
    audio.pause();
    if (!S.personalWaveQueue) audio.currentTime = 0;
    else if (!musicOffline()) setSub('Нет доступных треков. Обновите волну');
    return;
  }
  S.qi = i;
  S.manualSelection=!auto&&!failureAdvance&&!S.strictRecommendationQueue&&!S.waveQueue;
  startTrack(S.queue[i], true);
}

function playPrev(forceTrack = false) {
  if (!S.queue.length) return;
  if (forceTrack !== true && audio.currentTime > 3) { audio.currentTime = 0; return; }
  S.manualSelection=!S.strictRecommendationQueue&&!S.waveQueue;
  if (S.shuffle && S.history.length > 1) {
    S.history.pop();
    const k = S.history[S.history.length - 1], i = S.queue.findIndex((t) => keyOf(t) === k);
    if (i >= 0 && canQueue(S.queue[i])) { S.qi = i; startTrack(S.queue[i], false); return; }
  }
  const previous = stepIndex(-1, false);
  if (previous < 0) return;
  S.qi = previous;
  startTrack(S.queue[S.qi], true);
}

let pausedByUser = false;
let restartOnResume = false;

function pausePlayback() {
  cancelReconnect();
  if (!S.track) return;
  pausedByUser = true;
  S.deferredAudio = null;
  audio.pause();
  reportPlayback(false);
  clearTimeout(stallTimer);
  cancelAnimationFrame(fadeRaf);
  fadeRaf = 0;
  isCrossfading = false;
  if (!isIOS) audio.volume = clamp(Number(el.vol.value), 0, 1);

  // Invalidate pending resolution, HLS startup, retries and delayed track skips.
  // Keep the token of an already loaded stream so it can resume at the same time.
  restartOnResume = restartOnResume || S.retrying || S.failedToken === S.token ||
    (!audio.currentSrc && !audio.getAttribute('src')) ||
    (el.play.classList.contains('busy') && (!audio.readyState || !audio.getAttribute('src')));
  if (restartOnResume) {
    ++S.token;
    S.retrying = false;
    window.hlsInstance?.destroy();
    window.hlsInstance = null;
  }
  setBusy(false);
  setSub(S.track.author || '');
}

function resumePlayback() {
  if (!S.track) {
    const list = visibleList();
    if (list.length) playFrom(list, 0, false, false);
    return;
  }
  pausedByUser = false;
  if (restartOnResume || S.failedToken === S.token || audio.error ||
      (!audio.currentSrc && !audio.getAttribute('src'))) {
    startTrack(S.track, false, false, S.resumeAt || 0);
    return;
  }
  audio.play().catch(err => {
    if (err.name !== 'AbortError' && !pausedByUser) setBusy(false);
  });
}

function requirePlayerTrack() {
  if (S.track || !audio.paused) return true;
  toast('Сначала выберите трек', 'note', true);
  return false;
}
const playerTrackButtons = '#btnPlay,#btnPrev,#btnNext,#btnShuffle,#btnRepeat,#btnLike,#btnMore,#btnDownload,#btnSleep,#btnLyrics,#ipxPlayerDownload';
document.querySelector('.player').addEventListener('click', event => {
  if (!event.target.closest(playerTrackButtons) || requirePlayerTrack()) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

function togglePlayback() {
  if (!requirePlayerTrack()) return;
  if (!pausedByUser && (!audio.paused || S.retrying || el.play.classList.contains('busy'))) {
    pausePlayback();
  } else {
    resumePlayback();
  }
}

let handledTouchAt = -Infinity;
el.play.onclick = event => {
  if (isIOS && event.detail && performance.now() - handledTouchAt < 400) return;
  togglePlayback();
};
if (isIOS) {
  // Handle the tap before WebKit synthesizes a click on the updated SVG.
  let touchId = null;
  el.play.addEventListener('touchstart', event => {
    touchId = event.touches.length === 1 ? event.touches[0].identifier : null;
  }, { passive: true });
  el.play.addEventListener('touchcancel', () => { touchId = null; });
  el.play.addEventListener('touchend', event => {
    const touch = event.changedTouches[0];
    const valid = touch && touch.identifier === touchId && !event.touches.length;
    touchId = null;
    if (!valid || !event.cancelable) return;
    event.preventDefault();
    handledTouchAt = performance.now();
    const box = el.play.getBoundingClientRect();
    if (touch.clientX >= box.left && touch.clientX <= box.right &&
        touch.clientY >= box.top && touch.clientY <= box.bottom) togglePlayback();
  }, { passive: false });
}
el.next.onclick = () => playNext(false);
el.prev.onclick = playPrev;

el.shuffle.onclick = () => {
  S.shuffle = !S.shuffle;
  el.shuffle.classList.toggle('active', S.shuffle);
  S.played = new Set(S.shuffle && S.track ? [keyOf(S.track)] : []);
  S.history = S.shuffle && S.track ? [keyOf(S.track)] : [];
  el.shuffle.setAttribute('aria-label', S.shuffle ? 'Перемешивание: вкл' : 'Перемешать');
};

function updateRepeatUI() {
  el.repeat.classList.toggle('active', S.repeat !== 'off');
  el.repeatBadge.hidden = S.repeat === 'off';
  el.repeatBadge.textContent = S.repeat === 'once' ? '1' : '∞';
  el.repeat.setAttribute('aria-label', { off: 'Повтор: выкл', once: 'Повтор трека: один раз', infinite: 'Повтор трека: бесконечно' }[S.repeat]);
}
el.repeat.onclick = () => { S.repeat = { off: 'once', once: 'infinite', infinite: 'off' }[S.repeat]; updateRepeatUI(); };
el.like.onclick = () => toggleLike(S.track);

/* События аудио */
let fadeRaf = 0;
let isCrossfading = false;

function fadeAudio(from, to, durationMs, onDone) {
  cancelAnimationFrame(fadeRaf);
  const start = performance.now();
  const step = (now) => {
    const p = clamp((now - start) / durationMs, 0, 1);
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * p);
    audio.volume = clamp(from + (to - from) * eased, 0, 1);
    if (p < 1) {
      fadeRaf = requestAnimationFrame(step);
    } else {
      fadeRaf = 0;
      if (onDone) onDone();
    }
  };
  fadeRaf = requestAnimationFrame(step);
}

let suspendTimer;
onAudio('play', () => {
  if (pausedByUser) { audio.pause(); return; }
  clearTimeout(suspendTimer);
  if (isIOS && audioCtx?.state === 'suspended') audioCtx.resume().catch(() => {});
});
onAudio('playing', () => {
  if (pausedByUser) { audio.pause(); return; }
  if (audio.paused) return;
  reportPlayback(true, true);
  S.failedToken = -1;
  cancelReconnect();
  S.resumeAt = 0;
  clearTimeout(stallTimer);
  if (S.track) waveFailures.delete(keyOf(S.track));
  S.failStreak = 0;
  setBusy(false);
  setSub(S.track?.author ?? '');
  el.stage.classList.add('playing');
  initAudioEngine();
  markActive(); startViz(); startLyricsLoop();
  syncAndroidNotification(true);

  const targetVol = clamp(Number(el.vol.value), 0, 1);
  if (isCrossfading && !appHidden) {
    isCrossfading = false;
    audio.volume = 0.02;
    fadeAudio(0.02, targetVol, 1800);
  } else {
    isCrossfading = false;
    cancelAnimationFrame(fadeRaf);
    audio.volume = targetVol;
  }
});

onAudio('pause', () => {
  if (!audio.paused) return;
  reportPlayback(false);
  clearTimeout(stallTimer);
  if (isIOS && audioCtx && !pausedByUser) {
    clearTimeout(suspendTimer);
    const context = audioCtx;
    suspendTimer = setTimeout(async () => {
      if (!audio.paused || audioCtx !== context || context.state !== 'running') return;
      await context.suspend().catch(() => {});
      if (!audio.paused && audioCtx === context) context.resume().catch(() => {});
    }, 500);
  }
  if (!el.play.classList.contains('busy')) setIcon(el.play, 'play');
  el.stage.classList.remove('playing');
  markActive();
  syncAndroidNotification(false);
});
onAudio('loadedmetadata', () => {
  if (isIOS) installMediaSessionControls();
  // Seek before the first sound of a replacement file, not after play() resolves.
  const resume = S.streamAttempt?.position;
  if (resume > 0 && resume < audio.duration && !window.hlsInstance) audio.currentTime = resume;
  el.dur.textContent = fmt(audio.duration);
  refreshLyrics();
});
onAudio('durationchange', () => {
  if (audio.readyState >= 1 && Number.isFinite(audio.duration)) refreshLyrics();
});
onAudio('ratechange', () => {
  if (isIOS && nativeNowPlayingStarted) reportPlayback(!audio.paused);
  if (!audio.paused) syncAndroidNotification(true);
});
function paintPosition() {
  if (!Number.isFinite(audio.duration) || !audio.duration || seeking) return;
  const pct = (audio.currentTime / audio.duration) * 100;
  el.seek.value = pct;
  el.seek.style.setProperty('--val', pct + '%');
  const timeLabel = fmt(audio.currentTime);
  if (el.cur.textContent !== timeLabel) el.cur.textContent = timeLabel;
}
onAudio('timeupdate', () => {
  // A later disconnect gets a fresh retry budget only after stable playback.
  if (S.retry && !S.retrying && !audio.paused && audio.currentTime - S.retryPosition > 15) {
    S.retry = 0;
    failedStreams.clear();
  }
  if (window.AndroidMedia && !audio.paused && performance.now() - androidLastSync > 45000) {
    syncAndroidNotification(true);
  }
  // Only actual playback progress refreshes Now Playing in the background.
  if (isIOS && nativeNowPlayingStarted && !audio.paused && !audio.ended && performance.now() - iosLastSync >= 10000) {
    reportPlayback(true);
  }
  if (S.personalWaveQueue && !audio.paused && S.repeat==='off' && wavePrefetchToken!==S.token && waveRun && !waveRun.loading && Date.now()>=waveRun.blockedUntil) {
    wavePrefetchToken=S.token;
    if (waveAutoRefillEnabled()) {
      let upcoming=0;
      for (let i=S.shuffle ? 0 : S.qi+1; i<S.queue.length && upcoming<=2; i++)
        if (i!==S.qi && radioNext(S.queue[i])) upcoming++;
      if (upcoming<=2) void requestMoreWave(true);
    }
  }
  if (appHidden || !audio.duration || seeking) return;
  if (audio.duration - audio.currentTime < 15) { window.studio?.prefetch(); warmNextNativeMp3(); }
  paintPosition();

  const remaining = audio.duration - audio.currentTime;
  if (
    !pausedByUser && !audio.paused && window.studio?.fade() > 0 &&
    !eco() &&
    !isCrossfading &&
    S.repeat === 'off' &&
    remaining > 0.3 &&
    remaining <= window.studio.fade() + .2 &&
    nextIndex(true) >= 0
  ) {
    isCrossfading = true;
    fadeAudio(audio.volume, 0.02, Math.max(600, (remaining - 0.15) * 1000), () => {
      playNext(true);
    });
  }
});

onAudio('seeked', () => {
  reportPlayback(!audio.paused);
  syncAndroidNotification(!audio.paused);
  if (S.lyricsOpen) { syncLyrics(); startLyricsLoop(); }
});
onAudio('ended', () => {
  if (pausedByUser) return;
  if (S.repeat === 'infinite') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  if (S.repeat === 'once') { S.repeat = 'off'; updateRepeatUI(); audio.currentTime = 0; audio.play().catch(() => {}); return; }
  playNext(true);
});
onAudio('error', async () => {
  if (!S.track || !audio.error || !audio.getAttribute('src') || S.streamAttempt) return;
  await retryTrackWithFallback(S.token, S.track);
});

/* Перемотка и громкость */
let seeking = false;
el.seek.addEventListener('pointerdown', () => { seeking = true; });
window.addEventListener('pointerup', () => { seeking = false; });
el.seek.oninput = () => {
  if (!audio.duration) return;
  el.seek.style.setProperty('--val', el.seek.value + '%');
  audio.currentTime = (el.seek.value / 100) * audio.duration;
  el.cur.textContent = fmt(audio.currentTime);
};

let lastVolume = 0.8;
function applyVolume(v, save = true) {
  const val = clamp(parseFloat(v) || 0, 0, 1), pct = Math.round(val * 100);
  audio.volume = val;
  el.vol.value = val;
  el.vol.style.setProperty('--val', pct + '%');
  el.volPct.textContent = pct + '%';
  if (val > 0) lastVolume = val;
  setIcon(el.mute, pct === 0 ? 'vol-off' : pct < 50 ? 'vol-lo' : 'vol-hi');
  if (save) store.setStr('glass-volume', String(val));
}
el.vol.closest('.volume').hidden = systemVolume;
if (systemVolume) {
  // Mobile hardware and system controls own volume; ignore a previous in-app setting.
  applyVolume(1, false);
} else {
  applyVolume(store.str('glass-volume', '0.8'), false);
  el.vol.oninput = (e) => applyVolume(e.target.value);
  el.mute.onclick = () => applyVolume(audio.volume > 0 ? 0 : lastVolume || 0.5);
}

/* ───────────── Звук: эквалайзер и визуализатор ───────────── */
const EQ_BANDS = [
  { f: 60, name: 'Суб-бас', hz: '60 Гц' }, { f: 230, name: 'Бас', hz: '230 Гц' }, { f: 910, name: 'Середина', hz: '910 Гц' },
  { f: 3600, name: 'Вокал', hz: '3,6 кГц' }, { f: 14000, name: 'Высокие', hz: '14 кГц' },
];
const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0], bass: [7, 5, 0, -1, 0], pop: [-1, 3, 5, 3, -1],
  rock: [5, 2, -2, 4, 6], vocal: [-2, 0, 4, 5, 2],
  acoustic: [1, 2, 0, 3, 2], electronic: [5, 3, -2, 2, 4],
};
function readEq(key) {
  const values = store.json(key, null);
  if (!Array.isArray(values) || values.length !== EQ_BANDS.length || !values.every(Number.isFinite)) return null;
  return values.map(v => clamp(Math.round(v), -12, 12));
}
let eqGains = readEq('glass-eq-gains') || [...EQ_PRESETS.flat];
let eqEnabled = store.json('glass-eq-enabled', true) !== false;
const savedEq = readEq('glass-eq-custom');
if (savedEq) EQ_PRESETS.custom = savedEq;
const eqActive = () => eqEnabled && eqGains.some(g => g !== 0);

let audioCtx = null, pendingAudioGraph = null, analyser = null, eqFilters = [], freqData = null;
let compressor = null, reverbNode = null, reverbDry = null, reverbWet = null;
let eqSource = null, eqInPath = null;

function routeEqualizer() {
  if (!eqSource || !compressor) return;
  const enabled = !isIOS || eqActive();
  if (enabled === eqInPath) return;
  const last = eqFilters[eqFilters.length - 1];
  if (eqInPath !== null) eqSource.disconnect();
  if (eqInPath) last.disconnect();
  if (enabled) {
    last.connect(compressor);
    eqSource.connect(eqFilters[0]);
  } else {
    eqSource.connect(compressor);
  }
  eqInPath = enabled;
}

function updateCompressorState() {
  if (!compressor) return;
  const on = chkNormalize ? chkNormalize.checked : true;
  compressor.threshold.value = on ? -18 : 0;
  compressor.knee.value = on ? 24 : 0;
  compressor.ratio.value = on ? 4 : 1;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.25;
}

function initAudioEngine() {
  // WKWebView owns iPhone audio output; a backgrounded or interrupted DSP
  // graph must not be able to silence the actual playback element.
  if (isIOS || (isAndroid && activeLocalBlob)) return;
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return;
  }
  if (!audio.src || !audio.src.startsWith('blob:') || pendingAudioGraph) return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;
  let context;
  try { context = new AudioContext(); }
  catch { return; }
  const element = audio, address = audio.src;
  // Attaching a media element to a suspended context silences native output.
  // On phones, only redirect it once the context is demonstrably running.
  if (context.state !== 'running') {
    let timer;
    const job = Promise.race([context.resume(), new Promise(resolve => { timer = setTimeout(resolve, 750); })]);
    pendingAudioGraph = job;
    job.catch(() => {}).then(() => {
      clearTimeout(timer);
      if (pendingAudioGraph === job) pendingAudioGraph = null;
      if (context.state !== 'running' || audio !== element || element.src !== address || element.paused || audioCtx) {
        context.close().catch(() => {});
        return;
      }
      connectAudioEngine(context, element);
    });
    return;
  }
  connectAudioEngine(context, element);
}

function connectAudioEngine(context, element) {
  audioCtx = context;
  try {
    eqFilters = EQ_BANDS.map((b, i) => {
      const f = audioCtx.createBiquadFilter();
      f.type = i === 0 ? 'lowshelf' : i === 4 ? 'highshelf' : 'peaking';
      f.frequency.value = b.f;
      f.Q.value = 1.1;
      f.gain.value = eqEnabled ? eqGains[i] : 0;
      return f;
    });

    compressor = audioCtx.createDynamicsCompressor();
    updateCompressorState();

    reverbDry = audioCtx.createGain();
    reverbWet = audioCtx.createGain();

    analyser = audioCtx.createAnalyser();
    // 2048 resolves individual bass bins at standard sample rates.
    analyser.fftSize = 2048;
    // Let the visualizer handle its own attack/release without masking short beat transients.
    analyser.smoothingTimeConstant = 0.24;
    freqData = new Uint8Array(analyser.frequencyBinCount);

    eqFilters.reduce((a, b) => (a.connect(b), b));
    compressor.connect(reverbDry);

    reverbDry.connect(analyser);
    reverbWet.connect(analyser);
    analyser.connect(context.destination);
    // Build the graph before diverting the original media output.
    eqSource = context.createMediaElementSource(element);
    graphAudio = element;
    routeEqualizer();
    startViz();

    applyAudioFx();
  } catch {
    // A created MediaElementSource cannot restore native output by disconnecting.
    // Keep an unprocessed path if the optional effect chain failed after attachment.
    if (graphAudio === element && eqSource) {
      try { eqSource.disconnect(); eqSource.connect(context.destination); } catch {}
    } else {
      context.close().catch(() => {});
      audioCtx = null;
    }
    eqSource = eqInPath = analyser = freqData = null;
    compressor = reverbNode = reverbDry = reverbWet = null;
    eqFilters = [];
  }
}

$('eqBands').innerHTML = EQ_BANDS.map((b, i) => `
  <div class="eq-band">
    <button type="button" class="eq-val" id="eqVal${i}" aria-label="Сбросить ${b.hz}">0 дБ</button>
    <div class="eq-track">
      <input type="range" class="eq-slider" min="-12" max="12" step="1" value="0"
        aria-orientation="vertical" aria-label="${b.name}, ${b.hz}" />
      <span class="eq-rail" aria-hidden="true"><i></i></span>
    </div>
    <div class="eq-name"><b>${b.name}</b>${b.hz}</div>
  </div>`).join('');
const eqSliders = document.querySelectorAll('.eq-slider');
const eqPresetBtns = document.querySelectorAll('.eq-preset-btn');
const eqPower = $('eqPower');
const eqPresetRow = $('modalEq').querySelector('.eq-presets');
const eqScale = document.createElement('div');
eqScale.className = 'eq-scale';
for (const value of ['+12', '+6', '0', '-6', '-12']) {
  const label = document.createElement('span');
  label.textContent = value + ' '+ '\u0434\u0411';
  eqScale.append(label);
}
$('modalEq').querySelector('.eq-plot').append(eqScale);

eqPresetRow.addEventListener('wheel', event => {
  if (!event.deltaY || Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
      eqPresetRow.scrollWidth <= eqPresetRow.clientWidth + 1) return;
  event.preventDefault();
  eqPresetRow.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
}, { passive: false });


function drawEqCurve() {
  // Координаты совпадают с центрами ручек. Горизонтальные касательные
  // не дают кривой выходить за диапазон между соседними полосами.
  const y = eqGains.map(g => (12 - g) * 100 / 24);
  let path = 'M0 ' + y[0];
  for (let i = 1; i < y.length; i++) {
    const mid = i * 100 - 50;
    path += ` C${mid} ${y[i - 1]} ${mid} ${y[i]} ${i * 100} ${y[i]}`;
  }
  $('eqCurve').setAttribute('d', path);
  $('eqArea').setAttribute('d', path + ' V100 H0 Z');
}

function updateEqUI() {
  routeEqualizer();
  eqPower.setAttribute('aria-checked', String(eqEnabled));
  eqPower.firstElementChild.textContent = eqEnabled ? 'Вкл.' : 'Выкл.';
  $('modalEq').classList.toggle('eq-off', !eqEnabled);
  eqSliders.forEach((s, i) => {
    const v = eqGains[i];
    const label = `${v > 0 ? '+' : ''}${v} дБ`;
    if (s.valueAsNumber !== v) s.value = v;
    s.setAttribute('aria-valuetext', label);
    s.parentElement.style.setProperty('--level', (v + 12) * 100 / 24 + '%');
    $('eqVal' + i).textContent = label;
    if (eqFilters[i] && audioCtx) {
      eqFilters[i].gain.setTargetAtTime(eqEnabled ? v : 0, audioCtx.currentTime, .015);
    }
  });
  const match = Object.keys(EQ_PRESETS).find(key => EQ_PRESETS[key].every((v, i) => v === eqGains[i]));
  eqPresetBtns.forEach(btn => {
    const key = btn.dataset.preset;
    btn.hidden = false;
    btn.disabled = !EQ_PRESETS[key];
    btn.classList.toggle('active', key === match);
    btn.setAttribute('aria-pressed', String(key === match));
  });
  el.eqBtn.classList.toggle('active', eqActive());
  drawEqCurve();
}

function applyEq(gains) {
  initAudioEngine();
  if (!eqEnabled) {
    eqEnabled = true;
    store.setJson('glass-eq-enabled', true);
  }
  eqGains = gains;
  updateEqUI();
}
const persistEq = () => store.setJson('glass-eq-gains', eqGains);
eqSliders.forEach((slider, i) => {
  function adjust(v) {
    const next = [...eqGains];
    next[i] = v;
    applyEq(next);
  }
  slider.oninput = () => adjust(slider.valueAsNumber);
  slider.onchange = persistEq;
  $('eqVal' + i).onclick = () => { adjust(0); persistEq(); };
});
function selectEq(key) {
  applyEq([...EQ_PRESETS[key]]);
  persistEq();
}
eqPresetBtns.forEach(btn => { btn.onclick = () => selectEq(btn.dataset.preset); });
eqPower.onclick = () => {
  initAudioEngine();
  eqEnabled = !eqEnabled;
  store.setJson('glass-eq-enabled', eqEnabled);
  updateEqUI();
};
$('eqSave').onclick = () => {
  EQ_PRESETS.custom = [...eqGains];
  store.setJson('glass-eq-custom', EQ_PRESETS.custom);
  updateEqUI();
  toast('Профиль «Мой» сохранён');
};
$('btnResetEq').onclick = () => selectEq('flat');
$('btnFx').onclick = () => { initAudioEngine(); openModal($('modalFx')); };
$('btnEq').onclick = () => { initAudioEngine(); openModal($('modalEq')); };
$('btnCloseEq').onclick = () => closeModal($('modalEq'));
updateEqUI();

/* ───────────── Скорость, Pitch и Reverb ───────────── */
const FX_PRESETS = {
  normal: { speed: 1.0, reverb: 0, pitch: false },
  slowed: { speed: 0.85, reverb: 0, pitch: true },
  'slowed-reverb': { speed: 0.84, reverb: 45, pitch: true },
  nightcore: { speed: 1.2, reverb: 0, pitch: true },
};

let fxState = store.json('glass-fx-state', { speed: 1.0, reverb: 0, pitch: true });

function createImpulseResponse(ctx, seconds = 2.4, decay = 2.8) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

function applyAudioFx() {
  const spd = clamp(Number(fxState.speed) || 1.0, 0.75, 1.25);
  const rev = clamp(Number(fxState.reverb) || 0, 0, 100);
  const linkPitch = Boolean(fxState.pitch);
  $('btnFx').classList.toggle('active', spd !== 1 || rev > 0 || !linkPitch);

  audio.playbackRate = spd;
  audio.defaultPlaybackRate = spd;
  if ('preservesPitch' in audio) audio.preservesPitch = !linkPitch;
  if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = !linkPitch;

  if (reverbDry && reverbWet) {
    // A silent wet gain alone can leave a stereo convolution running.
    if (rev > 0 && !reverbNode) {
      const node = audioCtx.createConvolver();
      node.buffer = createImpulseResponse(audioCtx);
      node.connect(reverbWet);
      compressor.connect(node);
      reverbNode = node;
    } else if (rev === 0 && reverbNode) {
      compressor.disconnect(reverbNode);
      reverbNode.disconnect();
      reverbNode = null;
    }
    const wetMix = (rev / 100) * 0.65;
    reverbDry.gain.value = 1 - wetMix * 0.35;
    reverbWet.gain.value = wetMix;
  }

  if ($('fxSpeedRange')) {
    $('fxSpeedRange').value = String(spd);
    $('fxSpeedRange').style.setProperty('--val', ((spd - 0.75) / 0.5) * 100 + '%');
    $('fxSpeedVal').textContent = spd.toFixed(2) + 'x';
  }
  if ($('fxReverbRange')) {
    $('fxReverbRange').value = String(rev);
    $('fxReverbRange').style.setProperty('--val', rev + '%');
    $('fxReverbVal').textContent = rev + '%';
  }
  if ($('chkFxPitch')) $('chkFxPitch').checked = linkPitch;

  document.querySelectorAll('.fx-preset-btn').forEach((b) => {
    const p = FX_PRESETS[b.dataset.fx];
    const match = p && Math.abs(p.speed - spd) < 0.01 && p.reverb === rev && p.pitch === linkPitch;
    b.classList.toggle('active', !!match);
  });

  store.setJson('glass-fx-state', fxState);
}

if ($('fxSpeedRange')) {
  $('fxSpeedRange').oninput = (e) => { fxState.speed = parseFloat(e.target.value); applyAudioFx(); };
  $('fxReverbRange').oninput = (e) => { initAudioEngine(); fxState.reverb = parseInt(e.target.value, 10); applyAudioFx(); };
  $('chkFxPitch').onchange = (e) => { fxState.pitch = e.target.checked; applyAudioFx(); };
  $('btnResetFx').onclick = () => { fxState = { speed: 1.0, reverb: 0, pitch: true }; applyAudioFx(); };
  $('btnCloseFx').onclick = () => closeModal($('modalFx'));
  document.querySelectorAll('.fx-preset-btn').forEach((b) => {
    b.onclick = () => {
      initAudioEngine();
      fxState = { ...FX_PRESETS[b.dataset.fx] };
      applyAudioFx();
    };
  });
}
applyAudioFx();

/* Визуализатор */
const viz = $('audioVisualizer');
const topPlayer = viz.parentElement;
const playerWorkspace = topPlayer.parentElement;
const layoutButton = $('btnPlayerLayout');
const fullscreenButton = $('btnPlayerFullscreen');
const playerViewControls = fullscreenButton.parentElement;
const desktopWindow = !systemVolume ? window.__TAURI__.window?.getCurrentWindow?.() : null;
let fullscreenTask = null, fullscreenWanted = null;
const dragTargets = [...document.querySelectorAll('[data-tauri-drag-region]')];
const isPlayerFullscreen = () => root.classList.contains('player-fullscreen');
function lockTitlebar(locked) {
  for (const element of dragTargets) element.toggleAttribute('data-tauri-drag-region', !locked);
}
function paintPlayerFullscreen(open) {
  root.classList.toggle('player-fullscreen', open);
  lockTitlebar(open);
  fullscreenButton.toggleAttribute('data-active', open);
  fullscreenButton.querySelector('span').textContent = open ? 'Оконный режим' : 'На весь экран';
  fullscreenButton.setAttribute('aria-label', open ? 'Выйти из полноэкранного режима' : 'Развернуть приложение на весь экран');
}
async function nativeFullscreenState() {
  if (desktopWindow?.setFullscreen) return desktopWindow.isFullscreen();
  return Boolean(document.fullscreenElement);
}
async function settleFullscreen() {
  while (fullscreenWanted !== null) {
    const target = fullscreenWanted;
    try {
      let actual = isPlayerFullscreen();
      if (desktopWindow?.setFullscreen) {
        actual = await desktopWindow.isFullscreen();
        // Ignore a superseded target before starting another native resize.
        if (fullscreenWanted !== target) continue;
        if (actual !== target) {
          lockTitlebar(actual || target);
          await desktopWindow.setFullscreen(target);
          for (let attempt = 0; attempt < 9; attempt++) {
            actual = await desktopWindow.isFullscreen();
            if (actual === target || fullscreenWanted !== target) break;
            await new Promise(resolve => setTimeout(resolve, 55));
          }
          if (actual !== target && fullscreenWanted === target) {
            throw new Error('Fullscreen change not confirmed by the window');
          }
        }
      } else {
        actual = Boolean(document.fullscreenElement);
        if (target !== actual) {
          lockTitlebar(actual || target);
          if (target) await document.documentElement.requestFullscreen();
          else await document.exitFullscreen();
        }
        actual = Boolean(document.fullscreenElement);
      }
      paintPlayerFullscreen(actual);
    } catch (error) {
      paintPlayerFullscreen(await nativeFullscreenState().catch(isPlayerFullscreen));
      console.warn('Fullscreen unavailable', error);
      if (fullscreenWanted === target) toast('Не удалось переключить полноэкранный режим', 'info');
    }
    if (fullscreenWanted === target) fullscreenWanted = null;
  }
}
function togglePlayerFullscreen(explicit) {
  fullscreenWanted = typeof explicit === 'boolean' ? explicit : !(fullscreenWanted ?? isPlayerFullscreen());
  if (!fullscreenTask) {
    const finish = () => {
      fullscreenTask = null;
      if (fullscreenWanted !== null) void togglePlayerFullscreen(fullscreenWanted);
    };
    fullscreenTask = settleFullscreen().finally(finish);
  }
  return fullscreenTask;
}
fullscreenButton.onclick = () => { void togglePlayerFullscreen(); };
function syncNativeFullscreen() {
  if (fullscreenTask) return;
  nativeFullscreenState().then(actual => {
    if (!fullscreenTask) paintPlayerFullscreen(actual);
  }, () => {});
}
document.addEventListener('fullscreenchange', syncNativeFullscreen);
if (desktopWindow?.setFullscreen) {
  window.addEventListener('resize', debounce(syncNativeFullscreen, 205));
  window.addEventListener('focus', syncNativeFullscreen);
  syncNativeFullscreen();
}
const compactPlayerScreen = matchMedia('(max-width: 820px), (max-width: 1100px) and (max-height: 540px) and (pointer: coarse)');
const playerVisuals = window.createInterplayVisualizer($('visualizerCanvas'));
const visualizerOptions = $('playerVisualizerOptions');
const visualizerButtons = [...visualizerOptions.querySelectorAll('button[data-visualizer]')];
let visualizerMode = 'tide';
function applyVisualizer(id) {
  const savedId = id;
  if (id === 'aurora' || id === 'wave') id = id === 'aurora' ? 'supernova' : 'horizon';
  const selected = visualizerButtons.find(b => b.dataset.visualizer === id) || visualizerButtons[0];
  visualizerMode = viz.dataset.visualizer = selected.dataset.visualizer;
  // Retire missing presets on first launch, without touching valid selections.
  if (savedId !== visualizerMode) store.setStr('interplay-player-visualizer', visualizerMode);
  $('settingsVisualizerCurrent').textContent = selected.querySelector('strong').textContent;
  for (const b of visualizerButtons) {
    b.setAttribute('aria-pressed', String(b.dataset.visualizer === visualizerMode));
  }
  playerVisuals.reset(visualizerMode);
  document.dispatchEvent(new CustomEvent('interplay-visualizer-change',{detail:{mode:visualizerMode}}));
  startViz();
}
visualizerOptions.addEventListener('click', event => {
  const b = event.target.closest('[data-visualizer]');
  if (!b) return;
  applyVisualizer(b.dataset.visualizer);
  store.setStr('interplay-player-visualizer', visualizerMode);
});
function applyPlayerLayout() {
  // The global dock owns ordinary playback controls. The original player is
  // kept as one live Fullscreen surface (and the existing setup preview).
  playerWorkspace.classList.remove('player-layout-top');
  root.classList.remove('player-layout-changing');
  if (layoutButton) { layoutButton.hidden = true; layoutButton.onclick = null; }
  fullscreenButton.hidden = systemVolume || !topPlayer.classList.contains('dock-expanded');
  playerViewControls.hidden = fullscreenButton.hidden;
  startViz();
}
compactPlayerScreen.addEventListener('change', applyPlayerLayout);
const visualizerEnabled = $('chkVisualizerEnabled');
visualizerEnabled.checked = store.json('interplay-visualizer-enabled', true) !== false;
root.classList.toggle('player-visualizer-off', !visualizerEnabled.checked);
visualizerEnabled.addEventListener('change', () => {
  store.setJson('interplay-visualizer-enabled', visualizerEnabled.checked);
  root.classList.toggle('player-visualizer-off', !visualizerEnabled.checked);
  if (visualizerEnabled.checked) startViz(); else stopViz();
});
let vizRaf = 0, vizLast = -Infinity;
let vizVisible = true;
function stopViz() {
  cancelAnimationFrame(vizRaf);
  vizRaf = 0;vizLast=-Infinity;
  viz.classList.remove('viz-live','viz-idle');
}

function vizPlaying() {
  // Only the visible surface renders; wave and full player share the same audio.
  const expanded=topPlayer.classList.contains('mob-expanded');
  const visible = expanded && !topPlayer.classList.contains('sheet-closing') && !topPlayer.classList.contains('lyrics-only');
  return visualizerEnabled.checked && visible && vizVisible && topPlayer.parentElement === playerWorkspace &&
    motionEnabled() && !document.hidden && !!S.track;
}
function vizActive() {
  // HAVE_FUTURE_DATA: a buffering or seeking surface should settle to idle rather than draw stale FFT energy.
  return !audio.paused && !audio.ended && !audio.error && !audio.seeking && audio.readyState >= 3;
}

// Carry fractional frame time across rAF ticks (e.g. 60 on 90 Hz, 120 on 144 Hz).
// Drop missed frames after a stall instead of trying to catch up.
function mediaFrameTime(ts, previous, interval) {
  const elapsed = ts - previous;
  if (elapsed < interval - .5) return previous;
  return elapsed >= interval * 2 ? ts : previous + interval;
}

function visualFrameInterval(active) {
  return 1000 / (active ? (efficientRender ? 60 : 90) : (efficientRender ? 20 : 30));
}
function vizTick(ts) {
  vizRaf=0;
  if(topPlayer.classList.contains('sheet-moving'))return;
  if(!vizPlaying())return stopViz();
  const active=vizActive();
  viz.classList.toggle('viz-live',active);
  viz.classList.toggle('viz-idle',!active);
  const frame = mediaFrameTime(ts, vizLast, visualFrameInterval(active));
  if (frame !== vizLast) {
    vizLast = frame;
    if(!active)playerVisuals.idle(ts);
    else if(analyser&&freqData&&audio===graphAudio&&audioCtx?.state==='running'){
      analyser.getByteFrequencyData(freqData);
      playerVisuals.render(ts,freqData,audioCtx.sampleRate,analyser.fftSize);
    }else{
      playerVisuals.ambient(audio.currentTime,ts,audio.playbackRate||1,audio.readyState>=3&&!audio.seeking);
    }
  }
  vizRaf=requestAnimationFrame(vizTick);
}

function startViz() {
  if(topPlayer.classList.contains('sheet-moving'))return;
  if(!vizPlaying())return stopViz();
  const active=vizActive();
  viz.classList.toggle('viz-live',active);
  viz.classList.toggle('viz-idle',!active);
  if(!vizRaf)vizRaf=requestAnimationFrame(vizTick);
}
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => {
    vizVisible = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
    startViz();
  }).observe(viz);
}
document.addEventListener('interplay-motion', () => motionEnabled() ? startViz() : stopViz());
for (const event of ['playing','pause','waiting','seeking','seeked','ended','emptied','error','loadeddata','canplay']) onAudio(event, startViz);
document.addEventListener('wave-visibility',startViz);
applyPlayerLayout();
applyVisualizer(store.str('interplay-player-visualizer', 'tide'));

/* ───────────── Текст песни ───────────── */
const lyricsBox = $('lyricsContainer');
let lyr = { lines: [], els: [] }, lyrActive = -1, lyrRaf = 0, lyricWake = 0;
let userScroll = false, userScrollTimer = 0, lyricsRequest = 0, lastLyricsTick = 0;
let lyricSelection = null;
let paintedWords = 0, singingWord = null;
// The previous manual adjustment UI is retired; use the supplied LRC clock.
try { localStorage.removeItem('interplay-lyrics-offsets'); } catch { /* unavailable */ }
const lyricHome = lyricsBox.parentElement;
const lyricsPlainStatus = document.createElement('span');
lyricsPlainStatus.id = 'lyricsPlainStatus';
lyricsPlainStatus.className = 'lyrics-plain-status';
lyricsPlainStatus.hidden = true;
lyricHome.insertBefore(lyricsPlainStatus,lyricsBox);
const fullLyricsSlot = document.createElement('section');
fullLyricsSlot.id = 'fullLyricsSlot';
fullLyricsSlot.hidden = true;
fullLyricsSlot.setAttribute('aria-label', 'Текст песни');
const lyricsPlayer = document.querySelector('.workspace > .player');
const karaokeToggle = document.createElement('button');
karaokeToggle.id = 'btnInlineKaraoke';
karaokeToggle.type = 'button';
karaokeToggle.className = 'inline-karaoke-toggle';
karaokeToggle.setAttribute('aria-pressed','false');
karaokeToggle.setAttribute('aria-label','Открыть караоке');
karaokeToggle.setAttribute('aria-controls','lyricsContainer');
karaokeToggle.innerHTML = '<span class="karaoke-control-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path class="karaoke-expand-icon" d="M8 3H4v4m12-4h4v4M4 17v4h4m12-4v4h-4M8 10h8m-8 4h6"/><path class="karaoke-exit-icon" d="M4 8h4V4m8 0v4h4M8 20v-4H4m12 4v-4h4M11 10h2m-2 4h2"/></svg></span><span class="karaoke-control-label">Караоке</span>';
const karaokeToggleLabel = karaokeToggle.querySelector('.karaoke-control-label');
karaokeToggle.hidden = true;
fullLyricsSlot.append(karaokeToggle);
lyricsPlayer.append(fullLyricsSlot);
let inlineLyricsActive = false, inlineLyricsReturn = false, lyricsOnly = false;
let lyricsExitAnimation = null;
const lyricLayoutAnimations = new Map();
// Lyrics transitions are an explicit app preference; only app economy mode disables them.
const lyricMotion = () => motionEnabled();
let karaokeEnterTimer = 0, karaokeEntering = [];
function cancelKaraokeEnter() {
  clearTimeout(karaokeEnterTimer); karaokeEnterTimer = 0;
  for (const a of karaokeEntering) a.cancel();
  karaokeEntering = [];
}
function paintKaraokeToggle(focusMode, focused = document.activeElement === karaokeToggle) {
  karaokeToggle.hidden = !inlineLyricsActive;
  karaokeToggle.setAttribute('aria-label',focusMode ? 'Выйти из караоке' : 'Открыть караоке');
  if (focused && !karaokeToggle.hidden) karaokeToggle.focus({preventScroll:true});
}
function lyricsVisible() {
  return S.lyricsOpen && (inlineLyricsActive || !lyricsPlayer.classList.contains('dock-expanded'));
}
function lyricLayoutNodes() {
  return [...lyricsPlayer.querySelectorAll('.stage .sleeve, .stage .vinyl, .now, .seek, .transport, .player-action-bar, #fullLyricsSlot')];
}
function captureLyricLayout() {
  const rects = new Map();
  if (lyricMotion() && lyricsPlayer.classList.contains('dock-expanded') && !lyricsPlayer.classList.contains('sheet-closing')) {
    for (const node of lyricLayoutNodes()) {
      const r = node.getBoundingClientRect();
      if (r.width && r.height) rects.set(node, r);
    }
  }
  for (const animation of lyricLayoutAnimations.values()) animation.cancel();
  lyricLayoutAnimations.clear();
  return rects;
}
function animateLyricLayout(before) {
  if (!before.size || !lyricMotion()) return;
  for (const node of lyricLayoutNodes()) {
    if (node === fullLyricsSlot && (!inlineLyricsActive || node.hidden)) continue;
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const prev = before.get(node);
    let frames;
    if (prev) {
      const dx = prev.left-r.left, dy = prev.top-r.top;
      const sx = prev.width/r.width;
      const sy = prev.height/r.height;
      if (Math.abs(dx)<.5 && Math.abs(dy)<.5 && Math.abs(sx-1)<.01 && Math.abs(sy-1)<.01) continue;
      frames = [{translate:`${dx}px ${dy}px`, scale:`${sx} ${sy}`, transformOrigin:'top left'},
                {translate:'0px 0px', scale:'1 1', transformOrigin:'top left'}];
    } else {
      frames = [{opacity:0,translate:'0px 28px',scale:.965}, {opacity:1,translate:'0px 0px',scale:1}];
    }
    const animation = tryAnimate(node, frames, {duration:prev ? 410 : 440, easing:'cubic-bezier(.18,.8,.2,1)', fill:'backwards'});
    if (!animation) continue;
    lyricLayoutAnimations.set(node,animation);
    animation.finished.catch(()=>{}).then(()=>{ if (lyricLayoutAnimations.get(node)===animation) lyricLayoutAnimations.delete(node); });
  }
}
function finishLyricsExit() {
  const animation = lyricsExitAnimation;
  lyricsExitAnimation = null;
  animation?.cancel();
  fullLyricsSlot.classList.remove('lyrics-exiting');
  for (const property of ['left','top','width','height']) fullLyricsSlot.style.removeProperty(property);
  fullLyricsSlot.inert = false;
  fullLyricsSlot.removeAttribute('aria-hidden');
  if (!inlineLyricsActive) {
    lyricHome.append(lyricsPlainStatus,lyricsBox);
    fullLyricsSlot.hidden = true;
  }
}
function toggleLyricsOnly(force, animate = true) {
  const open = typeof force === 'boolean' ? force : !lyricsOnly;
  if (open === lyricsOnly || (open && !inlineLyricsActive)) return;
  cancelKaraokeEnter();
  const before = animate ? captureLyricLayout() : new Map();
  lyricsOnly = open;
  karaokeToggle.setAttribute('aria-pressed',String(open));
  karaokeToggleLabel.textContent = open ? 'Выйти' : 'Караоке';
  karaokeToggle.setAttribute('aria-label',open ? 'Выйти из караоке' : 'Открыть караоке');
  if (open) pushBackLayer('karaoke-only');
  const commit = () => {
    cancelKaraokeEnter();
    const focused = document.activeElement === karaokeToggle;
    lyricsPlayer.classList.toggle('lyrics-only',open);
    root.classList.toggle('karaoke-lyrics-only',open);
    paintKaraokeToggle(open, focused);
    if (open) stopViz(); else startViz();
    document.dispatchEvent(new Event('karaoke-visibility'));
    animateLyricLayout(before);
    requestAnimationFrame(()=>{ if(inlineLyricsActive) centerLyric(); });
  };
  if (open && animate && before.size && lyricMotion()) {
    // Fade the live controls while they're still at their original coordinates,
    // then let the same lyric panel grow into the vacated space.
    for (const child of lyricsPlayer.children) {
      if (child===fullLyricsSlot || !child.getClientRects().length) continue;
      const a=tryAnimate(child,[{opacity:getComputedStyle(child).opacity},{opacity:0}],{duration:140,easing:'ease-in',fill:'forwards'});
      if (a) karaokeEntering.push(a);
    }
    karaokeEnterTimer=setTimeout(()=>{if(lyricsOnly && inlineLyricsActive) commit();},140);
  } else commit();
}
karaokeToggle.onclick = () => toggleLyricsOnly();
function toggleInlineLyrics(force) {
  const open = typeof force === 'boolean' ? force : !inlineLyricsActive;
  if (open === inlineLyricsActive) return;
  if (open && !lyricsPlayer.classList.contains('dock-expanded')) return;
  const before = captureLyricLayout();
  if (open) finishLyricsExit();
  inlineLyricsActive = open;
  if (open) {
    inlineLyricsReturn = S.lyricsOpen;
    if (document.body.classList.contains('karaoke')) $('karaoke').click();
    lyricsPlayer.classList.add('inline-karaoke');
    fullLyricsSlot.hidden = false;
    fullLyricsSlot.append(lyricsPlainStatus,lyricsBox);
    paintKaraokeToggle(false);
    S.lyricsOpen = true;
    el.lyricsBtn.classList.add('active');
    el.lyricsBtn.setAttribute('aria-pressed','true');
    pushBackLayer('inline-lyrics');
    refreshLyrics();
    animateLyricLayout(before);
    requestAnimationFrame(() => { if (inlineLyricsActive) { centerLyric(); startLyricsLoop(); } });
  } else {
    stopLyricsLoop();
    cancelAnimationFrame(lyricScrollRaf); lyricScrollRaf=0;
    if (lyricsOnly) toggleLyricsOnly(false,false);
    if (document.activeElement===karaokeToggle) el.lyricsBtn.focus({preventScroll:true});
    paintKaraokeToggle(false);
    const exitRect = before.get(fullLyricsSlot), playerRect = lyricsPlayer.getBoundingClientRect();
    lyricsPlayer.classList.remove('inline-karaoke');
    S.lyricsOpen = inlineLyricsReturn && S.lyricsOpen;
    inlineLyricsReturn = false;
    el.lyricsBtn.classList.toggle('active', S.lyricsOpen);
    el.lyricsBtn.setAttribute('aria-pressed',String(S.lyricsOpen));
    if (lyricsPlayer.contains(document.activeElement) && fullLyricsSlot.contains(document.activeElement) && lyricsPlayer.classList.contains('dock-expanded')) el.lyricsBtn.focus({preventScroll:true});
    if (exitRect && lyricMotion()) {
      fullLyricsSlot.classList.add('lyrics-exiting');
      fullLyricsSlot.inert = true;
      fullLyricsSlot.setAttribute('aria-hidden','true');
      Object.assign(fullLyricsSlot.style,{left:(exitRect.left-playerRect.left+lyricsPlayer.scrollLeft)+'px',top:(exitRect.top-playerRect.top+lyricsPlayer.scrollTop)+'px',width:exitRect.width+'px',height:exitRect.height+'px'});
      lyricsExitAnimation = tryAnimate(fullLyricsSlot,[{opacity:1,translate:'0px 0px',scale:1},{opacity:0,translate:'0px 20px',scale:.965}],{duration:240,easing:'cubic-bezier(.32,0,.65,1)',fill:'forwards'});
      const exit = lyricsExitAnimation;
      if (exit) exit.finished.catch(()=>{}).then(()=>{ if(lyricsExitAnimation===exit) finishLyricsExit(); });
      else finishLyricsExit();
    } else finishLyricsExit();
    animateLyricLayout(before);
    if (lyricsVisible()) { centerLyric(); startLyricsLoop(); }
  }
}
document.addEventListener('interplay-player-opened', () => { if (!inlineLyricsActive) stopLyricsLoop(); });
document.addEventListener('interplay-player-closed', () => {
  if (inlineLyricsActive) toggleInlineLyrics(false);
  finishLyricsExit();
  if (lyricsVisible()) { centerLyric(); startLyricsLoop(); }
});
document.addEventListener('interplay-motion',()=>{
  if (lyricMotion()) return;
  if (karaokeEnterTimer && lyricsOnly) { cancelKaraokeEnter(); lyricsOnly=false; toggleLyricsOnly(true,false); }
  for (const animation of lyricLayoutAnimations.values()) animation.cancel();
  lyricLayoutAnimations.clear();
  if (!inlineLyricsActive) finishLyricsExit();
});

function lyricsSelection(track) {
  const hasDuration = audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0;
  const seconds = hasDuration ? audio.duration : Number(track.duration) || null;
  const duration = Math.round(seconds) || null;
  const source = S.activeUrl || '';
  const saved = savedFiles.get(keyOf(track));
  const local = track.localId || (saved && (source === saved.url || source instanceof Blob) ? saved.id : null);
  return { track, token: S.token, source, local, seconds, duration };
}

function refreshLyrics() {
  const track = S.track;
  if (!S.lyricsOpen || !track) return;
  const next = lyricsSelection(track);
  const old = lyricSelection;
  if (S.lyricsFor !== keyOf(track) || old?.track !== track || old.token !== next.token ||
      old.source !== next.source || old.local !== next.local ||
      (next.duration && (!old.duration || Math.abs(next.duration - old.duration) >= 2))) {
    fetchLyrics();
  } else syncLyrics();
}

function clearLyricPaint() {
  singingWord?.el.classList.remove('singing');
  if (singingWord) singingWord.el.style.removeProperty('--fill');
  singingWord = null;
  const previous = lyr.lines[lyrActive]?.words;
  for (let i = 0; i < paintedWords; i++) previous?.[i]?.el.classList.remove('sung');
  paintedWords = 0;
}

function showLyricsLoading(t) {
  cancelAnimationFrame(lyricScrollRaf);
  $('lyricsSongTitle').textContent = t.title + ' — ' + t.author;
  clearLyricPaint();
  lyricsPlainStatus.hidden = true;
  lyricsBox.classList.remove('lyrics-untimed');
  lyricsBox.innerHTML = '<div class="empty">' + ic('spin', 'spin') + '<p>Подбираем текст…</p></div>';
  lyr = { lines: [], els: [] };
  lyrActive = -1;
  stopLyricsLoop();
  lyricsBox.scrollTop = 0;
  userScroll = false;
  clearTimeout(userScrollTimer);
}

async function fetchLyrics() {
  const t = S.track, request = ++lyricsRequest;
  if (!t) {
    lyricsPlainStatus.hidden = true;
    lyricsBox.classList.remove('lyrics-untimed');
    $('lyricsSongTitle').textContent = 'Текст песни';
    lyricsBox.innerHTML = '<div class="empty">' + ic('mic') + '<h3>Ничего не играет</h3><p>Включите трек, чтобы увидеть текст.</p></div>';
    return;
  }
  const key = keyOf(t), selection = lyricSelection = lyricsSelection(t);
  S.lyricsFor = key;
  showLyricsLoading(t);
  const current = () => request === lyricsRequest && S.lyricsFor === key &&
    t === S.track && selection.token === S.token && selection.source === (S.activeUrl || '');
  const id = lyricCache.key(t, selection.duration), revision = lyricCache.generation;
  const [local, cached] = await Promise.all([
    selection.local?.endsWith('.mp3') ? invoke('embedded_lyrics', {id: selection.local}).catch(() => null) : null,
    lyricCache.get(id),
  ]);
  if (!current()) return;
  for (const timed of [local, cached?.synced]) {
    const lines = LyricTimeline.compile(timed, selection.seconds);
    if (lines.length) return buildLyrics(lines);
  }
  // Show available text immediately while looking for an authored timeline.
  const fallback = local?.trim() || cached?.plain;
  if (fallback) {
    buildPlainLyrics(fallback);
    if (musicOffline() || (cached?.plain && Date.now() - cached.saved < 3600000)) return;
  }
  try {
    const res = await invoke('get_lyrics', { artist: t.author || '', title: t.title, durationSec: selection.duration });
    if (!current()) return;
    const plain = res?.plain_lyrics?.trim();
    // Some providers put the complete LRC in the plain text field.
    for (const timed of [res?.synced_lyrics, plain]) {
      if (!timed || !/[\[<]\d+:[0-5]\d/.test(timed)) continue;
      const lines = LyricTimeline.compile(timed, selection.seconds);
      if (lines.length) {
        lyricCache.remember(id, timed, null, revision);
        return buildLyrics(lines);
      }
    }
    if (plain) {
      lyricCache.remember(id, null, plain, revision);
      if (!fallback) buildPlainLyrics(plain);
      return;
    }
  } catch {
    if (!current()) return;
  }
  if (!fallback) {
    S.lyricsFor = null; // Reopening retries a failed or offline lookup.
    lyricsBox.innerHTML = '<div class="empty">' + ic('mic') + '<h3>Текст не найден</h3></div>';
  }
}

function buildPlainLyrics(text) {
  const lines = LyricTimeline.fromPlain(text, lyricSelection?.seconds);
  if (lines.length) return buildLyrics(lines, true);
  clearLyricPaint();
  lyr = { lines: [], els: [] };
  lyrActive = -1;
  const body=document.createElement('div');
  body.className='lyric-plain';
  body.textContent=text.trim();
  lyricsBox.replaceChildren(body);
  lyricsBox.classList.add('lyrics-untimed');
  lyricsPlainStatus.textContent = 'Без таймкодов';
  lyricsPlainStatus.title = 'Продолжительность трека неизвестна';
  lyricsPlainStatus.hidden=false;
}
function buildLyrics(lines, virtual = false) {
  clearLyricPaint();
  lyricsPlainStatus.hidden = !virtual;
  if (virtual) {
    lyricsPlainStatus.textContent = 'Примерный ритм';
    lyricsPlainStatus.title = 'Метки рассчитаны по длительности трека и могут расходиться с вокалом';
  }
  lyricsBox.classList.remove('lyrics-untimed');
  const els = [], frag = document.createDocumentFragment();
  for (const line of lines) {
    const div = document.createElement('button');
    div.type = 'button';
    div.className = 'lyric-line';
    for (const word of line.words) {
      const span = document.createElement('span');
      span.className = 'lyric-word';
      span.textContent = word.text;
      div.append(span);
      if (word.space) div.append(' ');
      word.el = span;
    }
    div.onclick = () => {
      const limit = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : lyricSelection?.seconds;
      if (!limit) return;
      userScroll = false;
      clearTimeout(userScrollTimer);
      audio.currentTime = clamp(line.time, 0, limit);
      const previous = lyrActive;
      syncLyrics(true);
      if (lyrActive === previous) centerLyric(true);
    };
    frag.append(div);
    els.push(div);
  }
  lyr = { lines, els };
  lyrActive = -1;
  lyricsBox.replaceChildren(frag);
  syncLyrics();
  startLyricsLoop();
}

let lyricScrollRaf=0;
function centerLyric(forceSmooth = false) {
  const line = lyr.els[lyrActive];
  if (!line || userScroll || !lyricsVisible() || appHidden) return;
  const top = line.offsetTop + (line.offsetHeight - lyricsBox.clientHeight) / 2;
  cancelAnimationFrame(lyricScrollRaf);
  lyricScrollRaf=0;
  const smooth=lyricMotion() && (forceSmooth || (!audio.paused && !audio.seeking));
  const target=clamp(top,0,Math.max(0,lyricsBox.scrollHeight-lyricsBox.clientHeight));
  if (!smooth) { lyricsBox.scrollTop=target; return; }
  // Native smooth scrolling may be suppressed by Windows' motion setting.
  const from=lyricsBox.scrollTop, distance=target-from;
  if (Math.abs(distance)<1) return;
  const started=performance.now();
  const move=now=>{
    lyricScrollRaf=0;
    if (!lyricsVisible() || userScroll || !lyricMotion()) return;
    const p=clamp((now-started)/clamp(300+Math.abs(distance)*.23,320,500),0,1);
    lyricsBox.scrollTop=from+distance*(1-Math.pow(1-p,3));
    if(p<1) lyricScrollRaf=requestAnimationFrame(move);
  };
  lyricScrollRaf=requestAnimationFrame(move);
}
let lyricsViewport = '', lyricsResizeFrame = 0;
new ResizeObserver(() => {
  if (lyricsResizeFrame) return;
  lyricsResizeFrame = requestAnimationFrame(() => {
    lyricsResizeFrame = 0;
    if (!lyricsVisible() || !lyricsBox.clientHeight) return;
    const viewport = lyricsBox.clientWidth + ':' + lyricsBox.clientHeight;
    if (viewport === lyricsViewport) return;
    lyricsViewport = viewport;
    lyricsBox.style.setProperty('--lyrics-pad', Math.floor(lyricsBox.clientHeight / 2) + 'px');
    centerLyric();
    syncLyrics();
  });
}).observe(lyricsBox);

function syncLyrics(smoothCenter = false) {
  if (!lyricsVisible() || appHidden) return;
  const t = audio.currentTime;
  if (!lyr.lines.length) return;
  const found = LyricTimeline.locate(lyr.lines, t, 'time');
  const idx = LyricTimeline.activeLine(lyr.lines,t);
  if (idx !== lyrActive) {
    const prev = lyrActive;
    clearLyricPaint();
    lyrActive = idx;
    for (const center of [prev, idx]) {
      for (let j = Math.max(0, center - 1); j <= center + 1; j++) {
        const node = lyr.els[j];
        if (!node) continue;
        node.classList.toggle('active', j === idx);
        if (j === idx) node.setAttribute('aria-current','true'); else node.removeAttribute('aria-current');
        node.classList.toggle('near', idx >= 0 && Math.abs(j - idx) === 1);
      }
    }
    if (idx >= 0) centerLyric(smoothCenter);
    else if (found < 0 && !userScroll) lyricsBox.scrollTop = 0;
  }

  if (idx >= 0) {
    const words = lyr.lines[idx].words;
    const pos = LyricTimeline.locate(words, t, 'start');
    const active = pos >= 0 && t < words[pos].end ? words[pos] : null;
    if (active !== singingWord) {
      singingWord?.el.classList.remove('singing');
      if (singingWord) singingWord.el.style.removeProperty('--fill');
      singingWord = active;
      if (active) {
        active.fill = -1;
        active.el.style.setProperty('--fill', '0%');
        active.el.classList.add('singing');
      }
    }
    const completed = active ? pos : pos + 1;
    while (paintedWords < completed) words[paintedWords++].el.classList.add('sung');
    while (paintedWords > completed) words[--paintedWords].el.classList.remove('sung');
    if (active) {
      const fill = Math.round(clamp((t - active.start) / (active.end - active.start), 0, 1) * 1000) / 10;
      if (fill !== active.fill) {
        active.fill = fill;
        active.el.style.setProperty('--fill', fill + '%');
      }
    } else {
      // A word-timed phrase can end or pause before its line's next anchor.
      // Preserve the line and wake only when the next word or hold ends.
      return Math.min(words[pos + 1]?.start ?? Infinity, lyr.lines[idx].holdUntil);
    }
  }
  return lyr.lines[found + 1]?.time;
}

function stopLyricsLoop() {
  cancelAnimationFrame(lyrRaf);
  clearTimeout(lyricWake);
  lyrRaf = lyricWake = 0;
}
function lyricsTick(ts) {
  lyrRaf = 0;
  if (!lyricsVisible() || audio.paused || appHidden || !lyr.lines.length || audio.seeking) return;
  const frame = mediaFrameTime(ts, lastLyricsTick, motionEnabled() ? 1000 / 60 : 70);
  if (frame !== lastLyricsTick) {
    lastLyricsTick = frame;
    const next = syncLyrics();
    if (!singingWord) {
      // No word is animating during a break. Seek and rate events reschedule
      // the wake-up. Never synthesize progress with a wall clock.
      if (!Number.isFinite(next)) return;
      const wait = (next - audio.currentTime) * 1000 / Math.max(.1, audio.playbackRate) - 30;
      if (wait > 50) {
        lyricWake = setTimeout(startLyricsLoop, wait);
        return;
      }
    }
  }
  lyrRaf = requestAnimationFrame(lyricsTick);
}
function startLyricsLoop() {
  clearTimeout(lyricWake);
  lyricWake = 0;
  if (!lyrRaf && lyricsVisible() && !audio.paused && !appHidden && lyr.lines.length) {
    lyrRaf = requestAnimationFrame(lyricsTick);
  }
}
for (const name of ['pause', 'waiting', 'ended', 'emptied', 'seeking']) {
  onAudio(name, () => {
    stopLyricsLoop();
    if (name === 'pause' || name === 'ended' || name === 'seeking') syncLyrics();
  });
}
onAudio('ratechange', startLyricsLoop);
onAudio('playing', () => { syncLyrics(); startLyricsLoop(); });
onAudio('canplay', () => { if (!audio.paused) { syncLyrics(); startLyricsLoop(); } });

['wheel', 'touchmove'].forEach((ev) => lyricsBox.addEventListener(ev, () => {
  userScroll = true;
  clearTimeout(userScrollTimer);
  userScrollTimer = setTimeout(() => { userScroll = false; if (!audio.paused) centerLyric(); }, 3500);
}, { passive: true }));

function toggleLyrics(force) {
  if (inlineLyricsActive) { toggleInlineLyrics(false); return; }
  S.lyricsOpen = typeof force === 'boolean' ? force : !S.lyricsOpen;

  el.lyricsBtn.classList.toggle('active', S.lyricsOpen);
  if (!S.lyricsOpen && document.body.classList.contains('karaoke')) $('karaoke').click();
  if (S.lyricsOpen) {
    document.dispatchEvent(new Event('interplay-close-player'));
    pushBackLayer('lyrics');
    showView('lyrics');
    if (!S.track) fetchLyrics();
    else refreshLyrics();
    startLyricsLoop();
  } else {
    showView(window.studio?.discoveryOpen() ? 'discovery' : viewNameForNav(S.nav));
  }
}
$('btnLyrics').onclick = () => {
  if (!requirePlayerTrack()) return;
  if (lyricsPlayer.classList.contains('dock-expanded')) toggleInlineLyrics();
  else toggleLyrics();
};
$('btnCloseLyrics').onclick = () => toggleLyrics(false);

/* ───────────── Горячие клавиши ───────────── */
window.addEventListener('keydown', (e) => {
  if ($('initialSetup')?.open) return;
  if (e.ctrlKey && e.code === 'KeyK') {
    e.preventDefault();
    document.dispatchEvent(new CustomEvent('interplay-close-player', {detail:{immediate:true,restoreFocus:false}}));
    if (S.nav !== 'search' || window.studio?.discoveryOpen()) switchNav('search');
    el.search.focus(); el.search.select();
    return;
  }
  if (e.key === 'Escape') {
    if (lyricsOnly) { e.preventDefault(); toggleLyricsOnly(false); return; }
    if (inlineLyricsActive) { e.preventDefault(); toggleInlineLyrics(false); return; }
    if (document.body.classList.contains('karaoke')) { $('karaoke').click(); return; }
    if (document.querySelector('.player.mob-expanded:not(.sheet-closing)') && ctxMenu.hidden && !document.querySelector('.modal:not([hidden]), dialog[open]')) {
      e.preventDefault();
      document.dispatchEvent(new Event('interplay-close-player'));
      return;
    }
    if (isPlayerFullscreen() && ctxMenu.hidden && !document.querySelector('.modal:not([hidden]), dialog[open]')) {
      e.preventDefault();
      void togglePlayerFullscreen(false);
      return;
    }
    if (!S.lyricsOpen && ctxMenu.hidden && !document.querySelector('.modal:not([hidden]), dialog[open]') && window.studio?.closeDiscovery()) return;
    ctxMenu.hidden = true;
    document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
    return;
  }
  if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName) && !(e.target.type === 'range' && e.code === 'Space')) {
    if (e.target.tagName !== 'BUTTON' || e.code !== 'Space') return;
  }
  // Keep the cover on the row's pointer path for playlist preloading.
  if (e.target.matches?.('.track-play') && (e.key === 'Enter' || e.code === 'Space')) {
    e.preventDefault();
    if (!e.repeat) e.target.click();
    return;
  }
  if (e.code === 'Space') {
    if (e.target.closest?.('.player button, #waveScene button, #globalPlayerDock button, .studio-bar button, #settingsView button, #karaoke, .lyric-line, .pl-play')) return;
    e.preventDefault();
    if (!document.querySelector('.player.mob-expanded') && $('waveStart')) $('waveStart').click(); else el.play.click();
  }
  else if (e.code === 'ArrowRight' && audio.duration) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  else if (e.code === 'ArrowLeft' && audio.duration) audio.currentTime = Math.max(0, audio.currentTime - 5);
  else if (e.code === 'KeyM' && !systemVolume) el.mute.click();
});

function updateVisibility(hidden) {
  if (hidden === appHidden) return;
  appHidden = hidden;
  root.classList.toggle('is-background', hidden);
  document.dispatchEvent(new Event('interplay-visibility'));
  if (hidden) {
    stopUiMotion();
    stopViz();
    stopLyricsLoop();
    if (fadeRaf) {
      cancelAnimationFrame(fadeRaf);
      fadeRaf = 0;
      isCrossfading = false;
      audio.volume = clamp(Number(el.vol.value), 0, 1);
    }
    if (!audio.paused) syncAndroidNotification(true);
    if (nativeNowPlayingStarted) reportPlayback(!audio.paused);
    return;
  }
  if (isIOS && nativeNowPlayingStarted) reportPlayback(!audio.paused);
  paintPosition();
  if (S.lyricsOpen) syncLyrics();
  startViz();
  startLyricsLoop();
}
document.addEventListener('visibilitychange', () => updateVisibility(document.hidden));
if (isIOS) {
  window.addEventListener('pagehide', () => updateVisibility(true));
  window.addEventListener('pageshow', () => updateVisibility(document.hidden));
}
window.__INTERPLAY_APP__ = {
  playLocalBlob: (track, blobUrl) => {
    cancelReconnect();
    S.resumeAt = 0;
    pausedByUser = restartOnResume = false;
    ++S.token;
    S.track = track;
    S.queue = [track];
    S.personalWaveQueue = false;
    S.waveQueue = false;
    S.strictRecommendationQueue = false;
    failedStreams.clear();
    S.activeUrl = '';
    S.qi = 0;
    S.retry = 0;
    S.failStreak = 0;

    paintTitle(track.title);
    setSub(track.author);
    paintCover(track.cover);
    paintDynamicColors(track);
    updateMediaSession(track);
    el.like.classList.toggle('liked', isLiked(track));
    S.lyricsFor = null;
    if (S.lyricsOpen) showLyricsLoading(track);
    markActive();

    if (window.hlsInstance) { window.hlsInstance.destroy(); window.hlsInstance = null; }
    audio.pause();
    audio.removeAttribute('src');
    el.seek.value = 0; el.seek.style.setProperty('--val', '0%');
    el.cur.textContent = '0:00';
    el.dur.textContent = track.duration ? fmt(track.duration) : '0:00';
    setBusy(true);
    playUrl(blobUrl);
  }
};

/* ───────────── Зимний снегопад ───────────── */
(function initSnowfall() {
  const canvas = document.getElementById('snowCanvas');
  const chkSnow = document.getElementById('chkSnow');
  if (!canvas || !chkSnow) return;

  const ctx = canvas.getContext('2d', { alpha: true });
  let flakes = [];
  let rafId = null;
  let lastTime = 0;
  let lastFrame = 0;
  let snowWidth=0, snowHeight=0;
  let isSnowEnabled = store.str('interplay-snow', 'true') !== 'false';

  let spriteLight = null;
  let spriteDark = null;

  function buildSnowflakeSprite(rgbColor, soft = false) {
    const off = document.createElement('canvas');
    const dim = 32;
    off.width = dim;
    off.height = dim;
    const octx = off.getContext('2d');
    const c = dim / 2;
    const radius = 12;

    octx.translate(c, c);
    if (soft) octx.filter = "blur(2px)";
    octx.strokeStyle = `rgb(${rgbColor})`;
    octx.lineWidth = 1.6;
    octx.lineCap = 'round';

    const branchPos = radius * 0.55;
    const branchLen = radius * 0.36;

    for (let i = 0; i < 6; i++) {
      octx.rotate(Math.PI / 3);
      octx.beginPath();
      octx.moveTo(0, 0);
      octx.lineTo(0, -radius);
      octx.moveTo(0, -branchPos);
      octx.lineTo(-branchLen * 0.7, -branchPos - branchLen * 0.7);
      octx.moveTo(0, -branchPos);
      octx.lineTo(branchLen * 0.7, -branchPos - branchLen * 0.7);
      octx.stroke();
    }
    return off;
  }

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, isTouchDevice ? 1 : 1.5);
    const pixelWidth=Math.round(width*dpr), pixelHeight=Math.round(height*dpr);
    if (canvas.width!==pixelWidth) canvas.width=pixelWidth;
    if (canvas.height!==pixelHeight) canvas.height=pixelHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    snowWidth=width; snowHeight=height;
  }

  function createFlakes() {
    const width = snowWidth || window.innerWidth;
    const height = snowHeight || window.innerHeight;
    const limitedSnow = isIOS || efficientRender;
    const count = Math.min(limitedSnow ? 26 : 58, Math.max(limitedSnow ? 15 : 21, Math.round(width * height / 18500)));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      size: Math.random() * 8 + 4,
      speedY: Math.random() * 29 + 15,
      drift: 0.55 + Math.random() * 0.85,
      speedX: (Math.random() - 0.5) * 12,
      sway: Math.random() * Math.PI * 2,
      alpha: Math.random() * 0.24 + 0.09,
    }));
  }

  function draw(now) {
    if (!isSnowEnabled || !motionEnabled()) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      rafId = null;
      lastTime = 0;
      lastFrame = 0;
      return;
    }

    // Keep motion time-based on both 60 Hz and 120 Hz screens.
    if (lastFrame && now-lastFrame < 1000 / (efficientRender ? 24 : 40) - 1 ||
        topPlayer.classList.contains('sheet-moving')) {
      rafId = requestAnimationFrame(draw);
      return;
    }
    lastFrame = now;

    if (!lastTime) lastTime = now;
    const dt = Math.min(0.08, (now - lastTime) / 1000);
    lastTime = now;

    const width = snowWidth || window.innerWidth;
    const height = snowHeight || window.innerHeight;
    ctx.clearRect(0, 0, width, height);
    const isLight = document.documentElement.getAttribute('data-theme') === 'frosted-alabaster';
    if (!isLight && !spriteDark) spriteDark = [buildSnowflakeSprite('255, 255, 255'), buildSnowflakeSprite('255, 255, 255', true)];
    if (isLight && !spriteLight) spriteLight = [buildSnowflakeSprite('99, 102, 241'), buildSnowflakeSprite('99, 102, 241', true)];
    const sprite = isLight ? spriteLight : spriteDark;

    const wind = 7 * Math.sin(now * 0.00055);
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.sway += f.drift * dt;
      const sway = Math.sin(f.sway);
      f.y += (f.speedY + 3 * sway) * dt;
      f.x += (f.speedX + wind + sway * 13) * dt;

      if (f.y > height + f.size) {
        f.y = -f.size;
        f.x = Math.random() * width;
      }
      if (f.x > width + f.size) f.x = -f.size;
      else if (f.x < -f.size) f.x = width + f.size;

      ctx.globalAlpha = f.alpha * (0.84 + Math.cos(f.sway * 1.8) * 0.16);
      const half = f.size * 0.5;
      ctx.drawImage(sprite[f.size > 9 ? 1 : 0], f.x - half, f.y - half, f.size, f.size);
    }
    ctx.globalAlpha = 1;

    rafId = requestAnimationFrame(draw);
  }

  function paintSnow(enabled, reflow = false) {
    const changed = isSnowEnabled !== enabled;
    isSnowEnabled = enabled;
    document.body.classList.toggle('snow-on', enabled);
    if (reflow) {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      flakes = [];
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (changed || reflow) syncSnow();
  }

  function setSnowState(enabled) {
    chkSnow.checked = enabled;
    try { localStorage.setItem('interplay-snow', enabled ? 'true' : 'false'); } catch { /* хранилище может быть недоступно */ }
    paintSnow(enabled);
    syncSnow();
  }

  window.previewSetupSnow = (enabled, reflow) => {
    if (!enabled && !reflow && isSnowEnabled && motionEnabled()) {
      // Retain the last frame for the canvas opacity transition.
      isSnowEnabled = false;
      document.body.classList.remove('snow-on');
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      return;
    }
    paintSnow(enabled, reflow);
  };

  function syncSnow() {
    if (!isSnowEnabled || !motionEnabled() || root.classList.contains('karaoke-lyrics-only')) {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    if (rafId !== null) return;
    resize();
    if (!flakes.length) createFlakes();
    lastTime = lastFrame = 0;
    rafId = requestAnimationFrame(draw);
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!isSnowEnabled) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resize();
      createFlakes();
      lastTime = 0;
      lastFrame = 0;
    }, 150);
  });

  chkSnow.addEventListener('change', () => setSnowState(chkSnow.checked));
  document.addEventListener('interplay-visibility', syncSnow);
  document.addEventListener('interplay-motion', syncSnow);
  document.addEventListener('karaoke-visibility', syncSnow);
  setSnowState(isSnowEnabled);
})();

/* ───────────── Мягкий инерционный скролл ───────────── */
function wheelPixels(delta,mode,height) {
  return delta*(mode===1?16:mode===2?height:1);
}
function scrollEase(progress) {
  const x=clamp(progress,0,1);
  return 1-Math.pow(1-x,3);
}
(function initSmoothScroll() {
  const selectors='.tracks:not(.discovery-tracks),.discovery-scroll,.pl-grid,.settings,.ipx-list,.lyrics,#settingsTabs,#waveRows,.menu-items,#deviceTracksList,#releaseNotes,.fx-scroll,.setup-body,.wave-pane';
  let active=null,raf=0;
  const stop=()=>{if(raf)cancelAnimationFrame(raf);raf=0;active=null;};
  document.addEventListener('pointerdown',stop,{passive:true,capture:true});
  document.addEventListener('touchstart',stop,{passive:true,capture:true});
  document.addEventListener('keydown',stop,true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
  document.addEventListener('interplay-motion',()=>{if(!motionEnabled())stop();});
  function step(now) {
    raf=0;
    if(!active||!motionEnabled()||!active.box.isConnected||!active.box.getClientRects().length){stop();return;}
    const {box,from,target,start,duration}=active;
    const end=clamp(target,0,Math.max(0,box.scrollHeight-box.clientHeight));
    const t=clamp((now-start)/duration,0,1);
    box.scrollTop=t===1?end:from+(end-from)*scrollEase(t);
    if(t<1)raf=requestAnimationFrame(step);
    else active=null;
  }
  document.addEventListener('wheel',e=>{
    if(!motionEnabled()||e.defaultPrevented||!e.cancelable||e.ctrlKey||e.shiftKey||!e.deltaY||
      Math.abs(e.deltaX)>Math.abs(e.deltaY)||e.target.closest('input[type=range],select'))return;
    // Small pixel deltas belong to the OS touchpad's native momentum.
    if(e.deltaMode===0&&Math.abs(e.deltaY)<32){stop();return;}
    let box=e.target.closest(selectors);
    while(box&&box.scrollHeight<=box.clientHeight+1)box=box.parentElement?.closest(selectors);
    if(!box)return;
    const current=box.scrollTop,max=Math.max(0,box.scrollHeight-box.clientHeight);
    const pending=active?.box===box?active.target:current;
    const delta=wheelPixels(e.deltaY,e.deltaMode,box.clientHeight);
    const base=active?.box===box&&Math.sign(pending-current)===Math.sign(delta)?pending:current;
    const target=clamp(base+delta,0,max);
    if(Math.abs(target-current)<.5&&!active)return;
    e.preventDefault();
    stop();
    active={box,from:current,target,start:performance.now(),duration:clamp(210+Math.abs(target-current)*.20,235,460)};
    raf=requestAnimationFrame(step);
  },{passive:false});
})();

/* ───────────── Мобильный мини-плеер и свайп вниз в развёрнутом виде ───────────── */
function shouldDismissPlayer(distance, height, speed, elapsed) {
  const threshold = clamp(height*.22,75,150);
  return distance >= threshold || (distance >= 55 && elapsed < 95 && speed > .7);
}
function playerExitDuration(remaining, speed) {
  return clamp(remaining/Math.max(1.7,speed),180,340);
}
(function initMobilePlayer() {
  const player = document.querySelector('.player');
  if (!player) return;

  const compact = window.matchMedia('(max-width: 820px), (max-width: 1100px) and (max-height: 540px) and (pointer: coarse)');
  const canDrag = (isAndroid || isIOS || isTouchDevice) && !isWindows;
  const expanded = () => player.classList.contains('mob-expanded');
  // На Windows сохраняем переход по клику, как при сворачивании боковой панели.
  const useMotion = () => motionEnabled() && typeof player.animate === 'function';
  const translate = y => 'translate3d(0,' + y + 'px,0)';
  const currentOffset = () => {
    const transform = getComputedStyle(player).transform;
    return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
  };
  let motion = null;
  let closing = false;
  let drag = null;
  let miniTap = null;
  let gestureClick = null;
  let playerInert = [], playerOrigin = null;
  let dragFrame = 0;
  function setPlayerOverlay(open) {
    if (open) {
      playerInert = [...document.querySelectorAll('.workspace > .content, #sidebar, #globalPlayerDock')].map(node => [node,node.inert]);
      for (const [node] of playerInert) node.inert = true;
      player.setAttribute('role','dialog');
      player.setAttribute('aria-modal','true');
      player.setAttribute('aria-label','Полноэкранный плеер');
    } else {
      for (const [node,wasInert] of playerInert) node.inert = wasInert;
      playerInert = [];
      player.removeAttribute('role'); player.removeAttribute('aria-modal'); player.removeAttribute('aria-label');
    }
    root.classList.toggle('player-dock-expanded', open);
  }
  // A mobile sheet changes hit targets while the browser is still finishing a
  // tap. Never let the synthesized click activate the newly exposed play button
  // or a track beneath the sheet. A new real tap immediately clears this guard.
  function suppressGestureClick(e) {
    gestureClick = { x: e.clientX, y: e.clientY, until: performance.now() + 450 };
  }
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen' ||
        (e.pointerType === 'mouse' && !e.sourceCapabilities?.firesTouchEvents)) {
      gestureClick = null;
    }
  }, true);
  document.addEventListener('click', e => {
    if (!gestureClick || !e.detail) return;
    if (performance.now() > gestureClick.until) { gestureClick = null; return; }
    if (Math.hypot(e.clientX - gestureClick.x, e.clientY - gestureClick.y) > 30) return;
    gestureClick = null;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  const stage = player.querySelector('.stage');
  let coverMotion;
  function resetCover(offset = 0) {
    if (!stage) return;
    coverMotion?.cancel();
    stage.style.removeProperty('--swipe-x');
    if (offset && useMotion()) coverMotion = tryAnimate(stage,
      [{ translate: offset + 'px 0' }, { translate: '0px 0' }],
      { duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }

  // Phones and tablets close via the sheet gesture; keep the desktop control.
  player.classList.toggle('gesture-sheet', canDrag);
  const collapseBtn = canDrag ? null : document.createElement('button');
  if (collapseBtn) {
    collapseBtn.type = 'button';
    collapseBtn.className = 'mob-collapse-btn';
    collapseBtn.setAttribute('aria-label', 'Свернуть плеер');
    collapseBtn.innerHTML = '<svg class="ic"><use href="#i-chev"/></svg>';
    player.prepend(collapseBtn);
  } else player.tabIndex = -1;

  function stopMotion() {
    const active = motion;
    motion = null;
    active?.cancel();
    player.classList.remove('sheet-moving');
  }

  function clearDragFrame() {
    if (dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    player.classList.remove('sheet-dragging');
  }

  function paintDrag() {
    dragFrame = 0;
    if (drag?.active) player.style.transform = translate(drag.offset);
  }

  function animateSheet(frames, duration, done) {
    stopMotion();
    player.style.transform = '';
    player.classList.add('sheet-moving');
    const active = tryAnimate(player, frames, {
      duration, easing: 'cubic-bezier(.22, .82, .22, 1)', fill: 'backwards'
    });
    if (!active) { player.classList.remove('sheet-moving'); done?.(); startViz(); return; }
    motion = active;
    active.onfinish = () => {
      if (motion !== active) return;
      motion = null;
      player.classList.remove('sheet-moving');
      done?.();
      startViz();
    };
  }

  function settle(from) {
    if (!useMotion() || from <= 0) { stopMotion(); player.style.transform = ''; startViz(); return; }
    animateSheet([{transform: translate(from)}, {transform: translate(0)}], 270);
  }

  function reset(restoreFocus = true) {
    miniTap = null;
    drag = null;
    clearDragFrame();
    closing = false;
    resetCover();
    stopMotion();
    player.style.transform = '';
    const wasOpen = expanded();
    player.classList.remove('mob-expanded', 'sheet-closing', 'wave-expanded', 'dock-expanded');
    if (wasOpen) {
      setPlayerOverlay(false);
      const target = playerOrigin;
      playerOrigin = null;
      if (restoreFocus) {
        const fallback = $('globalPlayerDock')?.querySelector('#waveOpenCaption,button');
        const focus = target?.isConnected && target.getClientRects().length && !target.closest('[inert]') ? target : fallback;
        focus?.focus({preventScroll:true});
      }
      document.dispatchEvent(new Event('wave-visibility'));
      document.dispatchEvent(new Event('interplay-player-closed'));
    }
    applyPlayerLayout();
  }

  function closeExpanded(from = currentOffset(), velocity = 0) {
    if (!expanded() || closing) return;
    if (!useMotion()) { reset(); return; }
    closing = true;
    drag = null; miniTap = null;
    player.classList.add('sheet-closing');
    clearDragFrame();
    // The mobile sheet continues from the exact release position all the way
    // offscreen; the unchanged player beneath it is revealed, with no clone.
    if (canDrag) {
      const end = Math.max(from + 1, player.clientHeight + 20);
      const duration = playerExitDuration(end-from,velocity);
      animateSheet([{transform:translate(from)}, {transform:translate(end)}], duration, reset);
    } else {
      animateSheet([{transform:translate(from),opacity:1},
        {transform:translate(from+Math.min(player.clientHeight*.22,160))+' scale(.95)',opacity:0}],260,reset);
    }
  }

  function openExpanded(origin = null) {
    if (!S.track || (expanded() && !closing)) return;
    if (closing) reset(false);
    if (window.waveScreen?.visible()) player.classList.add('wave-expanded');
    playerOrigin = origin instanceof HTMLElement ? origin : document.activeElement;
    player.classList.add('mob-expanded','dock-expanded');
    setPlayerOverlay(true);
    (collapseBtn || player).focus({preventScroll:true});
    document.dispatchEvent(new Event('wave-visibility'));
    document.dispatchEvent(new Event('interplay-player-opened'));
    applyPlayerLayout();
    if (useMotion()) animateSheet([{transform: translate(canDrag ? Math.min(player.clientHeight*.53,420) : Math.min(player.clientHeight*.24,180)) + ' scale(.94)', opacity: .72},
      {transform: translate(0) + ' scale(1)', opacity: 1}], 470);
    pushBackLayer('player');
  }

  document.addEventListener('interplay-open-player', e => {
    openExpanded(e.detail?.origin || null);
  });
  document.addEventListener('interplay-close-player', e => {
    if (!expanded()) return;
    if (e.detail?.immediate) reset(e.detail.restoreFocus !== false);
    else closeExpanded();
  });
  document.addEventListener('wave-visibility', () => {
    if (player.classList.contains('wave-expanded') && !window.waveScreen?.visible()) closeExpanded();
  });
  const isControl = target => target.closest('button, input, a, [role="slider"], .player-action-bar, #fullLyricsSlot');
  player.addEventListener('click', e => {
    // Touch taps open on pointerup. Ignore the synthetic click following a swipe.
    if (canDrag && e.detail && (e.pointerType === 'touch' || e.pointerType === 'pen' ||
        e.sourceCapabilities?.firesTouchEvents || !e.pointerType)) return;
    if (!isControl(e.target)) openExpanded();
  });
  collapseBtn?.addEventListener('click', e => {
    e.stopPropagation();
    closeExpanded();
  });
  compact.addEventListener('change', () => {
    if (closing) reset();
    else if (expanded()) { if (drag) { drag=null; clearDragFrame(); settle(currentOffset()); } applyPlayerLayout(); }
  });

  function finishMotion() {
    if (motionEnabled()) return;
    if (closing) reset();
    else {
      drag = null; miniTap = null; clearDragFrame();
      stopMotion(); player.style.transform = '';
    }
    coverMotion?.cancel();
  }
  document.addEventListener('interplay-motion', finishMotion);
  document.addEventListener('interplay-visibility', finishMotion);
  if (!canDrag) return;
  // A second finger cancels a dismissal, including when it lands outside the sheet.
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && drag && e.pointerId !== drag.id) {
      const d = drag; drag = null; clearDragFrame();
      resetCover(d.coverOffset);
      if (d.active) settle(d.offset);
    }
    if (miniTap && e.pointerId !== miniTap.id) miniTap = null;
  }, true);
  player.addEventListener('pointerdown', e => {
    if (closing || !e.isPrimary || e.pointerType === 'mouse' || drag || isControl(e.target)) return;
    try { player.setPointerCapture(e.pointerId); } catch { return; }
    if (!expanded()) {
      miniTap = { id: e.pointerId, x: e.clientX, y: e.clientY };
      return;
    }
    drag = { cover: !!e.target.closest('.stage'), id: e.pointerId, x: e.clientX, y: e.clientY, last: e.clientY,
      time: e.timeStamp, speed: 0, offset: 0, active: false };
  });

  player.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return;
    const dy = e.clientY - drag.y;
    if (drag.cover && !drag.active && Math.abs(e.clientX-drag.x)>Math.max(12,Math.abs(dy)*1.4)) drag.horizontal = true;
    if (drag.horizontal) {
      if (stage && useMotion()) {
        coverMotion?.cancel();
        drag.coverOffset = Math.max(-28, Math.min(28, (e.clientX - drag.x) * .23));
        stage.style.setProperty('--swipe-x', drag.coverOffset + 'px');
      }
      return;
    }
    if (!drag.active) {
      if (Math.abs(dy) < 4 || Math.abs(dy) < Math.abs(e.clientX - drag.x)) return;
      if (dy < 0) return;
      drag.active = true;
      drag.origin = currentOffset();
      stopMotion();
      player.style.transform = translate(drag.origin);
      player.classList.add('sheet-moving','sheet-dragging');
    }
    const dt = e.timeStamp - drag.time;
    if (dt > 0) drag.speed = .35*drag.speed + .65*(e.clientY-drag.last)/dt;
    drag.last = e.clientY;
    drag.time = e.timeStamp;
    drag.offset = Math.max(0, drag.origin + dy);
    // Coalesce pointer events into a single compositor transform each frame.
    if (!dragFrame) dragFrame = requestAnimationFrame(paintDrag);
  });

  function release(e) {
    if (miniTap?.id === e.pointerId) {
      const tap = miniTap;
      miniTap = null;
      if (e.type === 'pointerup' && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 14) {
        suppressGestureClick(e);
        openExpanded();
      }
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    clearDragFrame();
    if (d.horizontal) {
      suppressGestureClick(e);
      resetCover(d.coverOffset);
      if (e.type === 'pointerup' && Math.abs(e.clientX - d.x) > 54) {
        if (e.clientX < d.x) playNext(false); else playPrev();
      }
      return;
    }
    if (!d.active) return;
    suppressGestureClick(e);
    const released = e.type === 'pointerup';
    const distance = Math.max(0, (released ? e.clientY : d.last) - d.y);
    const from = Math.max(0,d.origin + distance);
    player.style.transform = translate(from);
    if (released && shouldDismissPlayer(distance,player.clientHeight,d.speed,e.timeStamp-d.time)) closeExpanded(from,d.speed);
    else settle(from);
  }
  player.addEventListener('pointerup', release);
  player.addEventListener('pointercancel', release);
  player.addEventListener('lostpointercapture', release);
})();

// Discord Rich Presence uses the desktop client and one shared application ID.
if (isWindows) {
  let retry, pending = false, changed = false;
  const publish = async () => {
    if (pending) { changed = true; return; }
    pending = true;
    clearTimeout(retry);
    const track = !audio.paused && !audio.ended && !audio.error && S.track;
    const label = value => Array.from(value).slice(0, 100).join('');
    const duration = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration : Number(track?.duration);
    const position = Math.max(0, audio.currentTime || 0);
    const rate = audio.playbackRate > 0 ? audio.playbackRate : 1;
    const now = Date.now() / 1000;
    const timed = track && Number.isFinite(duration) && duration > position;
    // Never send an embedded image, device path or media stream to Discord.
    const cover = track && /^https:\/\/[\w.-]+\//i.test(track.cover || '') ? track.cover : null;
    try {
      await invoke('discord_presence', {
        title: track ? label(track.title || 'INTERPLAY') : '',
        artist: track ? label(track.author || 'INTERPLAY') : '',
        cover,
        album: track?.album ? label(track.album) : null,
        start: timed ? Math.floor(now - position / rate) : null,
        end: timed ? Math.ceil(now + (duration - position) / rate) : null
      });
    } catch {
      // Discord may be launched after playback has already started.
      if (track && !audio.paused) retry = setTimeout(publish, 30000);
    } finally {
      pending = false;
      if (changed) { changed = false; schedule(); }
    }
  };
  const schedule = debounce(publish, 350);
  for (const event of ['playing', 'pause', 'ended', 'emptied', 'error', 'seeked', 'ratechange']) onAudio(event, schedule);
  onAudio('loadedmetadata', () => { if (!audio.paused) schedule(); });
}

/* ───────────── Запуск и прогрев первого трека ───────────── */
applyTheme(store.str('glass-theme', DEFAULT_THEME));
updateBadge();
updateRepeatUI();
switchNav('search');



const appInfoReady = invoke('app_info')
  .then((info) => {
    const v = $('brandVersion');
    if (v && info?.version) v.textContent = 'v' + info.version;
    return info;
  })
  .catch(() => {});

// One shared hint for the player toolbar, including dynamically added actions.
function installPlayerHints(bar) {
  const hint = document.createElement('div');
  hint.className = 'player-hint';
  hint.setAttribute('aria-hidden', 'true');
  document.body.append(hint);
  let timer;
  function hide() {
    clearTimeout(timer);
    hint.classList.remove('visible');
  }
  bar.addEventListener('pointerover', event => {
    const button = event.target.closest('button[aria-label]');
    if (event.pointerType !== 'mouse' || !button || button.contains(event.relatedTarget)) return;
    hide();
    timer = setTimeout(() => {
      if (!button.matches(':hover') || !button.getClientRects().length) return;
      hint.textContent = button.getAttribute('aria-label');
      const box = button.getBoundingClientRect();
      const width = hint.offsetWidth, height = hint.offsetHeight;
      hint.style.left = Math.max(6, Math.min(innerWidth - width - 6, box.left + (box.width - width) / 2)) + 'px';
      hint.style.top = (box.top > height + 12 ? box.top - height - 7 : box.bottom + 7) + 'px';
      hint.classList.add('visible');
    }, 350);
  });
  bar.addEventListener('pointerout', event => {
    if (!event.target.closest('button')?.contains(event.relatedTarget)) hide();
  });
  bar.addEventListener('pointerdown', hide);
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('keydown', hide);
}
installPlayerHints(document.querySelector('.player-action-bar'));
