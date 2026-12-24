/*!
 * INTERPLAY · extras
 * ------------------------------------------------------------------
 * 1. Скачивание треков на устройство (офлайн, без VPN) + офлайн-тексты
 * 2. Меню «⋯» на треках и кнопка в плеере
 * 3. Раздел «Скачанные» + добавление скачанного в любой плейлист
 * 4. Шаринг плейлиста ссылкой/кодом и импорт по коду
 * 5. Версия приложения в «О приложении»
 * 6. Вращение пластинки в плеере
 *
 * Подключается после main.js:  <script src="interplay-extras.js"></script>
 * Ничего из main.js не переопределяет — только дополняет через DOM и Tauri-команды.
 */
(function () {
  'use strict';

  var hasTauri = !!(window.__TAURI__ || window.__TAURI_INTERNALS__);

  function invoke(cmd, args) {
    if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
      return window.__TAURI__.core.invoke(cmd, args);
    }
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      return window.__TAURI_INTERNALS__.invoke(cmd, args);
    }
    return Promise.reject(new Error('Tauri API недоступен'));
  }

  function toAssetUrl(path) {
    if (!path) return '';
    var fn = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.convertFileSrc;
    if (fn) {
      try { return fn(path); } catch (e) { /* ниже вернём путь как есть */ }
    }
    return path;
  }

  var CFG = {
    /** Ключ localStorage, где main.js хранит плейлисты. null — найти автоматически. */
    playlistsKey: null,
    /** Шаблоны «системных» плейлистов: их нельзя шарить и в них нельзя докидывать. */
    likedPatterns: [/мне\s*нравится/i, /^liked$/i, /^likes$/i, /^favorites?$/i, /^избранное$/i, /^любимые$/i],
    /** Сдвигать пластинку из конверта при воспроизведении. */
    vinylSlide: false
  };

  // ─────────────────────────── утилиты ───────────────────────────

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function keyOf(author, title) {
    return norm(author) + '|' + norm(title);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtSize(bytes) {
    if (!bytes || bytes < 0) return '';
    var mb = bytes / (1024 * 1024);
    return mb >= 1 ? mb.toFixed(1) + ' МБ' : Math.max(1, Math.round(bytes / 1024)) + ' КБ';
  }

  function fmtDate(sec) {
    if (!sec) return '';
    try {
      return new Date(sec * 1000).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' });
    } catch (e) { return ''; }
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function el(tag, cls, html) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function toast(text, ms) {
    var host = document.getElementById('toastHost');
    if (!host) { console.log('[INTERPLAY]', text); return; }
    var t = el('div', 'ipx-toast', esc(text));
    host.appendChild(t);
    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () { t.remove(); }, 260);
    }, ms || 2600);
  }

  function copyText(text) {
    var done = function () { toast('Скопировано'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else { fallback(); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Не удалось скопировать'); }
      ta.remove();
    }
  }

  function reloadWithNotice(text) {
    try { sessionStorage.setItem('ipx:notice', text); } catch (e) { /* ignore */ }
    setTimeout(function () { location.reload(); }, 260);
  }

  // ─────────────────────────── стили ───────────────────────────

  var CSS = [
    '@keyframes ipx-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }',
    /* пластинка: крутится всегда, но «включается» только при воспроизведении */
    '#stage .vinyl .disc, #stage .disc { animation: ipx-spin 6.5s linear infinite !important; animation-play-state: paused !important; }',
    'body.ipx-playing #stage .vinyl .disc, body.ipx-playing #stage .disc { animation-play-state: running !important; }',
    'body.ipx-eco #stage .vinyl .disc, body.ipx-eco #stage .disc { animation: none !important; }',
    CFG.vinylSlide
      ? '#stage .vinyl { transition: transform .45s cubic-bezier(.22,1,.36,1); } body.ipx-playing #stage .vinyl { transform: translateX(18%); }'
      : '',

    '.ipx-toast { padding: 10px 14px; border-radius: 12px; background: rgba(22,20,32,.92); color: #fff; font-size: 13px; box-shadow: 0 12px 30px rgba(0,0,0,.35); border: 1px solid rgba(255,255,255,.12); transition: opacity .25s, transform .25s; }',
    '.ipx-toast.out { opacity: 0; transform: translateY(6px); }',

    '.ipx-menu { position: fixed; z-index: 9500; min-width: 232px; max-width: 320px; padding: 6px; border-radius: 16px;',
    '  background: rgba(20,18,30,.94); border: 1px solid rgba(255,255,255,.14); backdrop-filter: blur(24px) saturate(140%);',
    '  box-shadow: 0 26px 60px rgba(0,0,0,.55); color: #fff; font-size: 13px; }',
    '.ipx-menu-title { padding: 8px 12px 4px; font-size: 11px; letter-spacing: .05em; text-transform: uppercase; opacity: .55; }',
    '.ipx-mi { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; border: 0; border-radius: 10px;',
    '  background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
    '.ipx-mi:hover { background: rgba(255,255,255,.1); }',
    '.ipx-mi .ic { width: 16px; height: 16px; opacity: .8; flex: 0 0 auto; }',
    '.ipx-mi span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.ipx-mi.danger { color: #ff9b9b; }',
    '.ipx-mi[disabled] { opacity: .45; pointer-events: none; }',
    '.ipx-sep { height: 1px; margin: 6px 8px; background: rgba(255,255,255,.1); }',

    '.ipx-view { display: flex; flex-direction: column; gap: 14px; height: 100%; min-height: 0; padding: 18px 20px; overflow: hidden; }',
    '.ipx-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }',
    '.ipx-title { margin: 0; font-size: 20px; font-weight: 650; }',
    '.ipx-sub { margin-top: 4px; font-size: 12px; opacity: .6; }',
    '.ipx-actions { display: flex; gap: 8px; flex-wrap: wrap; }',
    '.ipx-btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 999px; cursor: pointer;',
    '  border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.06); color: inherit; font: inherit; font-size: 13px; }',
    '.ipx-btn:hover { background: rgba(255,255,255,.12); }',
    '.ipx-btn.primary { background: rgba(255,255,255,.16); border-color: rgba(255,255,255,.26); }',
    '.ipx-btn .ic { width: 15px; height: 15px; }',

    '.ipx-list { list-style: none; margin: 0; padding: 0 4px 40px 0; overflow-y: auto; min-height: 0; flex: 1; }',
    '.ipx-row { display: grid; grid-template-columns: 46px minmax(0,1fr) auto; gap: 12px; align-items: center;',
    '  padding: 8px 10px; border-radius: 14px; }',
    '.ipx-row:hover { background: rgba(255,255,255,.06); }',
    '.ipx-cover { width: 46px; height: 46px; border-radius: 10px; object-fit: cover; background: rgba(255,255,255,.08); }',
    '.ipx-meta { min-width: 0; }',
    '.ipx-name { font-size: 14px; font-weight: 560; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.ipx-info { margin-top: 3px; font-size: 11.5px; opacity: .58; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
    '.ipx-row-actions { display: flex; gap: 4px; }',
    '.ipx-icon-btn { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 10px; cursor: pointer;',
    '  border: 1px solid transparent; background: transparent; color: inherit; }',
    '.ipx-icon-btn:hover { background: rgba(255,255,255,.12); }',
    '.ipx-icon-btn .ic { width: 16px; height: 16px; }',
    '.ipx-empty { padding: 40px 10px; text-align: center; font-size: 13px; opacity: .55; line-height: 1.6; }',
    '.ipx-tag { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px; font-size: 10px;',
    '  background: rgba(120,255,180,.16); color: #9dffc7; vertical-align: middle; }',

    /* индикатор «на устройстве» в списках треков */
    '.ipx-dl-mark { display: inline-grid; place-items: center; width: 15px; height: 15px; margin-left: 6px; border-radius: 50%;',
    '  background: rgba(120,255,180,.18); color: #9dffc7; font-size: 9px; vertical-align: middle; }',

    '.ipx-playlist-pick { max-height: 260px; overflow-y: auto; }',
    '.ipx-version { margin-top: 10px; font-size: 12px; opacity: .62; display: flex; flex-wrap: wrap; gap: 6px 14px; }',
    '.ipx-modal-card { width: min(560px, 92vw); }',
    '.ipx-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.45;',
    '  word-break: break-all; }',
    '.ipx-hint { font-size: 12px; opacity: .6; line-height: 1.5; }',
    '.ipx-area { width: 100%; min-height: 84px; resize: vertical; }'
  ].join('\n');

  function injectStyles() {
    if (document.getElementById('ipx-styles')) return;
    var st = document.createElement('style');
    st.id = 'ipx-styles';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ─────────────────────────── состояние ───────────────────────────

  var state = {
    downloads: [],
    byKey: {},
    loaded: false,
    playingLocal: null,
    currentTrack: null,
    lastRow: null
  };

  function rememberDownloads(list) {
    state.downloads = Array.isArray(list) ? list : [];
    state.byKey = {};
    state.downloads.forEach(function (d) {
      state.byKey[keyOf(d.author, d.title)] = d;
    });
    state.loaded = true;
  }

  function refreshDownloads(silent) {
    if (!hasTauri) return Promise.resolve();
    return invoke('list_downloads')
      .then(function (list) {
        rememberDownloads(list);
        renderDownloads();
        updateNavBadge();
        markRows();
        syncPlayerButton();
        updateVersionLine();
      })
      .catch(function (e) {
        if (!silent) toast('Не удалось прочитать загрузки: ' + (e && e.message ? e.message : e));
      });
  }

  function isDownloaded(author, title) {
    return !!state.byKey[keyOf(author, title)];
  }

  // ─────────────────────────── меню ───────────────────────────

  var menuEl = null;

  function closeMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
  }

  function openMenu(anchor, items, title) {
    closeMenu();
    menuEl = el('div', 'ipx-menu');
    if (title) menuEl.appendChild(el('div', 'ipx-menu-title', esc(title)));

    items.forEach(function (item) {
      if (item === '-') { menuEl.appendChild(el('div', 'ipx-sep')); return; }
      var b = el('button', 'ipx-mi' + (item.danger ? ' danger' : ''));
      b.type = 'button';
      b.innerHTML = '<svg class="ic"><use href="#' + (item.icon || 'i-dots') + '"/></svg><span>' + esc(item.label) + '</span>';
      if (item.disabled) b.setAttribute('disabled', 'disabled');
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu();
        item.onClick && item.onClick();
      });
      menuEl.appendChild(b);
    });

    document.body.appendChild(menuEl);

    var rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    var x = rect ? rect.left : (anchor && anchor.x) || 40;
    var y = rect ? rect.bottom + 6 : (anchor && anchor.y) || 80;
    if (anchor && anchor.clientX != null) { x = anchor.clientX; y = anchor.clientY + 4; }

    var box = menuEl.getBoundingClientRect();
    if (x + box.width > window.innerWidth - 8) x = Math.max(8, window.innerWidth - box.width - 8);
    if (y + box.height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - box.height - 8);
    menuEl.style.left = x + 'px';
    menuEl.style.top = y + 'px';
    return menuEl;
  }

  document.addEventListener('mousedown', function (ev) {
    if (menuEl && !menuEl.contains(ev.target)) closeMenu();
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') closeMenu();
  });

  // ─────────────────────────── трек из DOM ───────────────────────────

  var trackResolver = null;

  function guessTrack(row) {
    if (!row) return null;
    if (trackResolver) {
      try {
        var custom = trackResolver(row);
        if (custom && custom.title) return custom;
      } catch (e) { /* ignore */ }
    }
    if (row.__ipxTrack) return row.__ipxTrack;
    if (!row.querySelectorAll) return null;

    var ds = row.dataset || {};
    var pick = function (sels) {
      for (var i = 0; i < sels.length; i++) {
        var node = row.querySelector(sels[i]);
        if (node && node.textContent && node.textContent.trim()) return node.textContent.trim();
      }
      return '';
    };

    var title = ds.title || pick(['.track-title', '.t-title', '.t-name', '.track-name', '.title', '.name']);
    var author = ds.author || ds.artist || pick(['.track-artist', '.t-artist', '.t-author', '.track-author', '.artist', '.author', '.sub', '.track-sub']);

    if (!title) {
      var text = (row.textContent || '').replace(/\s+/g, ' ').replace(/\b\d{1,2}:\d{2}\b/g, '').trim();
      var parts = text.split(/\s*[·•|]\s*|\s+[—–]\s+|\s+-\s+/).map(function (s) { return s.trim(); }).filter(Boolean);
      title = parts[0] || '';
      author = parts[1] || '';
    }

    var img = row.querySelector('img');
    var cover = null;
    if (img) {
      var src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
      if (/^https?:/i.test(src)) cover = src;
    }

    if (!title) return null;
    return {
      title: title,
      author: author,
      source: ds.source || '',
      cover: cover,
      stream_url: ds.streamUrl || ds.stream || '',
      fallback_query: (author + ' ' + title).trim(),
      duration: null
    };
  }

  function currentPlayerTrack() {
    var titleEl = document.getElementById('trackTitle');
    var artistEl = document.getElementById('trackArtist');
    var title = titleEl ? titleEl.textContent.trim() : '';
    if (!title || /ничего не играет/i.test(title)) return null;
    var author = artistEl ? artistEl.textContent.trim() : '';
    var img = document.getElementById('coverImg');
    var cover = null;
    if (img && !img.hidden) {
      var src = img.currentSrc || img.src || '';
      if (/^https?:/i.test(src)) cover = src;
    }
    return {
      title: title,
      author: author,
      cover: cover,
      source: '',
      stream_url: '',
      fallback_query: (author + ' ' + title).trim(),
      duration: null
    };
  }

  // ─────────────────────────── хранилище плейлистов ───────────────────────────
  // main.js держит плейлисты в localStorage. Структуру ключа определяем сами:
  // ищем массив объектов с массивом треков (tracks / items / songs).

  var store = { key: null, wrapper: null };

  function tracksOf(pl) {
    if (!pl || typeof pl !== 'object') return null;
    if (Array.isArray(pl.tracks)) return pl.tracks;
    if (Array.isArray(pl.items)) return pl.items;
    if (Array.isArray(pl.songs)) return pl.songs;
    return null;
  }

  function looksLikePlaylists(value) {
    var arr = Array.isArray(value) ? value : (value && Array.isArray(value.playlists) ? value.playlists : null);
    if (!arr || !arr.length) return null;
    for (var i = 0; i < arr.length; i++) {
      var pl = arr[i];
      if (!pl || typeof pl !== 'object') return null;
      if (!tracksOf(pl)) return null;
    }
    return Array.isArray(value) ? { list: arr, wrapper: null } : { list: arr, wrapper: 'playlists' };
  }

  function readStore() {
    if (!hasTauri && !window.localStorage) return null;

    if (CFG.playlistsKey) {
      try {
        var rawFixed = localStorage.getItem(CFG.playlistsKey);
        var parsedFixed = rawFixed ? JSON.parse(rawFixed) : null;
        var fixed = looksLikePlaylists(parsedFixed);
        if (fixed) { store = { key: CFG.playlistsKey, wrapper: fixed.wrapper }; return { key: CFG.playlistsKey, wrapper: fixed.wrapper, list: fixed.list }; }
      } catch (e) { /* ignore */ }
    }

    var best = null;
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      var raw = localStorage.getItem(key);
      if (!raw || raw.length < 2) continue;
      var value;
      try { value = JSON.parse(raw); } catch (e) { continue; }
      var found = looksLikePlaylists(value);
      if (!found) continue;
      var score = found.list.length + found.list.reduce(function (acc, pl) { return acc + tracksOf(pl).length; }, 0) / 100;
      if (!best || score > best.score) best = { key: key, wrapper: found.wrapper, list: found.list, score: score };
    }

    if (!best) return null;
    store = { key: best.key, wrapper: best.wrapper };
    return { key: best.key, wrapper: best.wrapper, list: best.list };
  }

  function writeStore(data) {
    if (!data || !data.key) return false;
    try {
      var value = data.list;
      if (data.wrapper) {
        var raw = localStorage.getItem(data.key);
        var obj = raw ? JSON.parse(raw) : {};
        obj[data.wrapper] = data.list;
        value = obj;
      }
      localStorage.setItem(data.key, JSON.stringify(value));
      return true;
    } catch (e) {
      toast('Не удалось сохранить плейлист: ' + (e && e.message ? e.message : e));
      return false;
    }
  }

  function isLiked(pl) {
    if (!pl) return false;
    if (pl.liked === true || pl.system === true || pl.favorite === true) return true;
    var id = String(pl.id || '');
    var name = String(pl.name || pl.title || '');
    if (/^(liked|likes|favorites?|favourite|favorites?)$/i.test(id)) return true;
    return CFG.likedPatterns.some(function (re) { return re.test(name) || re.test(id); });
  }

  function playlistName(pl) {
    return String(pl && (pl.name || pl.title) || '').trim();
  }

  function userPlaylists() {
    var data = readStore();
    if (!data) return null;
    return data.list.filter(function (pl) { return !isLiked(pl); });
  }

  function trackTemplate(pl) {
    var list = tracksOf(pl) || [];
    return list.length ? list[0] : null;
  }

  /** Приводит трек к той же схеме ключей, что и остальные треки в плейлисте. */
  function adaptTrack(template, t) {
    var fallback = {
      title: t.title,
      author: t.author || '',
      source: t.source || '',
      cover: t.cover || null,
      stream_url: t.stream_url || '',
      fallback_query: t.fallback_query || ((t.author || '') + ' ' + t.title).trim(),
      popularity: 0,
      duration: t.duration == null ? null : t.duration
    };
    if (!template || typeof template !== 'object') return fallback;

    var out = {};
    Object.keys(template).forEach(function (k) {
      var v = template[k];
      switch (k) {
        case 'title': case 'name': out[k] = t.title; break;
        case 'author': case 'artist': case 'performer': out[k] = t.author || ''; break;
        case 'source': case 'provider': out[k] = t.source || v || ''; break;
        case 'cover': case 'artwork': case 'image': out[k] = t.cover || null; break;
        case 'streamUrl': case 'stream_url': case 'url': case 'src': out[k] = t.stream_url || ''; break;
        case 'fallbackQuery': case 'fallback_query': case 'query':
          out[k] = t.fallback_query || ((t.author || '') + ' ' + t.title).trim(); break;
        case 'popularity': out[k] = 0; break;
        case 'duration':
        case 'durationSec':
          out[k] = t.duration == null ? null : t.duration; break;
        case 'localId': case 'id':
          out[k] = t.local_id || v; break;
        default: out[k] = v;
      }
    });
    if (!('title' in out)) out.title = t.title;
    if (!('author' in out) && !('artist' in out)) out.author = t.author || '';
    return out;
  }

  function addToPlaylist(plIndex, track, opts) {
    var data = readStore();
    if (!data) { toast('Не нашёл хранилище плейлистов — см. IPX.config.playlistsKey'); return; }
    var pl = data.list[plIndex];
    if (!pl) return;
    if (isLiked(pl)) { toast('В «Мне нравится» так добавлять нельзя'); return; }

    var list = tracksOf(pl);
    var prepared = adaptTrack(trackTemplate(pl), track);
    var dup = list.some(function (x) {
      return norm(x && (x.title || x.name)) === norm(track.title) &&
        norm(x && (x.author || x.artist)) === norm(track.author);
    });
    if (dup && !(opts && opts.force)) { toast('Этот трек уже есть в «' + playlistName(pl) + '»'); return; }

    list.push(prepared);
    if (writeStore(data)) reloadWithNotice('«' + track.title + '» → «' + playlistName(pl) + '»');
  }

  function createPlaylistWith(name, tracks, cover) {
    var data = readStore();
    if (!data) { toast('Не нашёл хранилище плейлистов — см. IPX.config.playlistsKey'); return; }
    var firstTemplate = null;
    for (var i = 0; i < data.list.length && !firstTemplate; i++) firstTemplate = trackTemplate(data.list[i]);

    var id = 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var entry = { id: id, name: name, cover: cover || null, tracks: tracks.map(function (t) { return adaptTrack(firstTemplate, t); }) };
    data.list.push(entry);
    if (writeStore(data)) reloadWithNotice('Плейлист «' + name + '» создан');
  }

  function addToPlaylistMenu(anchor, track) {
    var list = userPlaylists();
    if (!list) {
      openMenu(anchor, [{ icon: 'i-x', label: 'Хранилище плейлистов не найдено', disabled: true }], 'В плейлист');
      return;
    }
    if (!list.length) {
      openMenu(anchor, [{ icon: 'i-plus', label: 'Плейлистов пока нет — создайте в «Плейлистах»', disabled: true }], 'В плейлист');
      return;
    }
    var data = readStore();
    var items = list.map(function (pl) {
      var index = data.list.indexOf(pl);
      var count = (tracksOf(pl) || []).length;
      return {
        icon: 'i-plus',
        label: playlistName(pl) + ' · ' + count,
        onClick: function () { addToPlaylist(index, track); }
      };
    });
    openMenu(anchor, items, 'Добавить в плейлист');
  }

  // ─────────────────────────── скачивание ───────────────────────────

  function toTrackPayload(t) {
    return {
      title: t.title,
      author: t.author || '',
      source: t.source || 'unknown',
      cover: t.cover || null,
      stream_url: t.stream_url || '',
      fallback_query: t.fallback_query || ((t.author || '') + ' ' + t.title).trim(),
      popularity: 0,
      duration: t.duration == null ? null : t.duration
    };
  }

  function downloadTrack(track) {
    if (!track || !track.title) { toast('Не понял, какой трек качать'); return; }
    if (isDownloaded(track.author, track.title)) { toast('Трек уже на устройстве'); return; }
    if (!hasTauri) { toast('Скачивание работает только в приложении'); return; }

    toast('Качаю «' + track.title + '» и текст…', 6000);
    invoke('download_track', { track: toTrackPayload(track) })
      .then(function (saved) {
        toast('Готово: «' + saved.title + '» на устройстве' + (saved.plain_lyrics || saved.synced_lyrics ? ' вместе с текстом' : ''));
        return refreshDownloads(true);
      })
      .catch(function (e) {
        toast('Не скачалось: ' + (e && e.message ? e.message : e), 4200);
      });
  }

  function removeDownload(id, title) {
    invoke('remove_download', { id: id })
      .then(function () {
        toast('«' + (title || 'Трек') + '» удалён с устройства');
        return refreshDownloads(true);
      })
      .catch(function (e) { toast('Не удалось удалить: ' + (e && e.message ? e.message : e)); });
  }

  function trackMenuItems(track) {
    if (!track) return [];
    var saved = state.byKey[keyOf(track.author, track.title)];
    return [
      saved
        ? { icon: 'i-trash', label: 'Удалить с устройства', danger: true, onClick: function () { removeDownload(saved.id, saved.title); } }
        : { icon: 'i-download', label: 'Скачать на устройство', onClick: function () { downloadTrack(track); } },
      { icon: 'i-plus', label: 'Добавить в плейлист…', onClick: function (ev) { /* пункт-«открывашка» */ } }
    ];
  }

  function openTrackMenu(anchor, track) {
    if (!track) { toast('Не удалось определить трек'); return; }
    var saved = state.byKey[keyOf(track.author, track.title)];
    var items = [
      saved
        ? { icon: 'i-trash', label: 'Удалить с устройства', danger: true, onClick: function () { removeDownload(saved.id, saved.title); } }
        : { icon: 'i-download', label: 'Скачать на устройство', onClick: function () { downloadTrack(track); } },
      {
        icon: 'i-plus',
        label: 'Добавить в плейлист',
        onClick: function () { addToPlaylistMenu(anchor, track); }
      }
    ];
    if (saved) {
      items.push({
        icon: 'i-mic',
        label: saved.plain_lyrics || saved.synced_lyrics ? 'Текст песни сохранён офлайн' : 'Текст песни не сохранился',
        disabled: true,
        onClick: function () {}
      });
    }
    openMenu(anchor, items, (track.title || 'Трек') + (track.author ? ' · ' + track.author : ''));
  }

  // Правая кнопка мыши по строке трека — то же меню.
  document.addEventListener('contextmenu', function (ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest('#resultsList > li, .tracks > li, .ipx-row') : null;
    if (!row) return;
    ev.preventDefault();
    state.lastRow = row;
    openTrackMenu({ clientX: ev.clientX, clientY: ev.clientY }, guessTrack(row));
  }, true);

  // Запоминаем строку, по которой кликнули, чтобы понять, к какому треку открылось «⋯» приложения.
  document.addEventListener('click', function (ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest('#resultsList > li, .tracks > li') : null;
    if (row) state.lastRow = row;
  }, true);

  /** Дополняем штатное меню приложения (троеточие на треке) своими пунктами. */
  function decorateAppContextMenu() {
    var host = document.getElementById('contextMenuItems');
    if (!host || host.hasAttribute('data-player-actions')) return;

    var track = state.lastRow ? guessTrack(state.lastRow) : null;
    if (!track) track = state.currentTrack;
    if (!track) return;

    var key = keyOf(track.author, track.title);
    var existing = host.querySelector('.ipx-ctx-block');
    if (existing && existing.getAttribute('data-key') === key) return;
    if (existing) existing.remove();

    var block = el('div', 'ipx-ctx-block');
    block.setAttribute('data-key', key);
    block.appendChild(el('div', 'ipx-sep'));

    var saved = state.byKey[key];
    block.appendChild(menuRow(saved ? 'i-trash' : 'i-download',
      saved ? 'Удалить с устройства' : 'Скачать на устройство',
      function () {
        closeAppMenu();
        if (saved) removeDownload(saved.id, saved.title); else downloadTrack(track);
      }, saved));

    block.appendChild(menuRow('i-plus', 'В плейлист…', function (ev2) {
      var rect = ev2.currentTarget.getBoundingClientRect();
      addToPlaylistMenu({ clientX: rect.left, clientY: rect.bottom }, track);
    }));

    host.appendChild(block);
  }

  function menuRow(icon, label, onClick, danger) {
    var b = el('button', 'ipx-mi menu-item' + (danger ? ' danger' : ''));
    b.type = 'button';
    b.innerHTML = '<svg class="ic"><use href="#' + icon + '"/></svg><span>' + esc(label) + '</span>';
    b.addEventListener('click', function (ev) { ev.stopPropagation(); onClick(ev); });
    return b;
  }

  function closeAppMenu() {
    var menu = document.getElementById('trackContextMenu');
    if (menu) menu.hidden = true;
  }

  function watchAppContextMenu() {
    var host = document.getElementById('contextMenuItems');
    var menu = document.getElementById('trackContextMenu');
    if (!host || !menu) return;

    var observer = new MutationObserver(function () {
      if (menu.hidden) return;
      decorateAppContextMenu();
    });
    observer.observe(host, { childList: true });
    new MutationObserver(function () {
      if (!menu.hidden) setTimeout(decorateAppContextMenu, 0);
    }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  }

  // ─────────────────────────── раздел «Скачанные» ───────────────────────────

  var downloadsView = null;

  function buildDownloadsView() {
    if (downloadsView) return downloadsView;
    var host = document.querySelector('.content');
    if (!host) return null;

    downloadsView = el('section', 'view ipx-view');
    downloadsView.id = 'ipxDownloadsView';
    downloadsView.hidden = true;
    downloadsView.innerHTML = [
      '<div class="ipx-head">',
      '  <div><h2 class="ipx-title">Скачанные</h2><div class="ipx-sub" id="ipxDownloadsSub"></div></div>',
      '  <div class="ipx-actions">',
      '    <button type="button" class="ipx-btn" id="ipxMakePlaylist"><svg class="ic"><use href="#i-plus"/></svg>Плейлист из всех</button>',
      '    <button type="button" class="ipx-btn" id="ipxClearAll"><svg class="ic"><use href="#i-trash"/></svg>Удалить всё</button>',
      '  </div>',
      '</div>',
      '<ul class="ipx-list" id="ipxDownloadsList"></ul>'
    ].join('');
    host.appendChild(downloadsView);

    downloadsView.querySelector('#ipxClearAll').addEventListener('click', function () {
      if (!state.downloads.length) { toast('Скачанного пока нет'); return; }
      if (!confirm('Удалить все скачанные треки с устройства?')) return;
      invoke('clear_downloads').then(function () {
        toast('Скачанное удалено');
        refreshDownloads(true);
      }).catch(function (e) { toast('Ошибка: ' + (e && e.message ? e.message : e)); });
    });

    downloadsView.querySelector('#ipxMakePlaylist').addEventListener('click', function () {
      if (!state.downloads.length) { toast('Сначала скачайте хотя бы один трек'); return; }
      var name = prompt('Название плейлиста', 'Скачанное · ' + new Date().toLocaleDateString('ru-RU'));
      if (!name) return;
      createPlaylistWith(name.trim(), state.downloads.map(function (d) {
        return {
          title: d.title,
          author: d.author,
          source: d.source,
          cover: d.cover || d.cover_remote || null,
          stream_url: d.stream_url || '',
          fallback_query: d.fallback_query,
          duration: d.duration
        };
      }), null);
    });

    return downloadsView;
  }

  function renderDownloads() {
    var view = buildDownloadsView();
    if (!view) return;
    var list = view.querySelector('#ipxDownloadsList');
    var sub = view.querySelector('#ipxDownloadsSub');

    var total = state.downloads.reduce(function (acc, d) { return acc + (d.size || 0); }, 0);
    sub.textContent = state.downloads.length
      ? state.downloads.length + ' трек(ов) · ' + fmtSize(total) + ' на устройстве'
      : 'Пока пусто — скачивайте из меню трека «⋯»';

    list.innerHTML = '';
    if (!state.downloads.length) {
      list.appendChild(el('li', 'ipx-empty',
        'Здесь появятся треки, скачанные на это устройство.<br>' +
        'Они играют без интернета и без VPN, текст песни тоже сохраняется.'));
      return;
    }

    state.downloads.forEach(function (d) {
      var li = el('li', 'ipx-row');

      var cover = d.cover ? esc(d.cover) : (d.cover_remote ? esc(d.cover_remote) : '');
      li.innerHTML = [
        cover
          ? '<img class="ipx-cover" src="' + cover + '" alt="" onerror="this.style.visibility=\'hidden\'" />'
          : '<div class="ipx-cover"></div>',
        '<div class="ipx-meta">',
        '  <div class="ipx-name">' + esc(d.title) + '</div>',
        '  <div class="ipx-info">' + esc(d.author || '—') +
        ' · ' + fmtSize(d.size) + (d.saved_at ? ' · ' + fmtDate(d.saved_at) : '') +
        ((d.synced_lyrics || d.plain_lyrics) ? '<span class="ipx-tag">текст офлайн</span>' : '') + '</div>',
        '</div>',
        '<div class="ipx-row-actions">',
        '  <button type="button" class="ipx-icon-btn" data-act="play" aria-label="Играть"><svg class="ic"><use href="#i-play"/></svg></button>',
        '  <button type="button" class="ipx-icon-btn" data-act="menu" aria-label="Ещё"><svg class="ic"><use href="#i-dots"/></svg></button>',
        '</div>'
      ].join('');

      li.querySelector('[data-act="play"]').addEventListener('click', function (ev) {
        ev.stopPropagation();
        playLocal(d);
      });

      li.querySelector('[data-act="menu"]').addEventListener('click', function (ev) {
        ev.stopPropagation();
        var rect = ev.currentTarget.getBoundingClientRect();
        openMenu({ clientX: rect.left - 220, clientY: rect.bottom + 4 }, [
          { icon: 'i-play', label: 'Играть', onClick: function () { playLocal(d); } },
          {
            icon: 'i-plus', label: 'Добавить в плейлист',
            onClick: function () {
              addToPlaylistMenu({ clientX: rect.left, clientY: rect.bottom }, {
                title: d.title, author: d.author, source: d.source,
                cover: d.cover || d.cover_remote || null, stream_url: d.stream_url || '',
                fallback_query: d.fallback_query, duration: d.duration
              });
            }
          },
          {
            icon: 'i-download', label: 'Показать файл в проводнике',
            onClick: function () { copyText(d.path); }
          },
          { icon: 'i-trash', label: 'Удалить с устройства', danger: true, onClick: function () { removeDownload(d.id, d.title); } }
        ], d.title);
      });

      list.appendChild(li);
    });
  }

  function playLocal(d) {
    getAudioElement().then(function (audio) {
      if (!audio) { toast('Аудиоэлемент не найден'); return; }
      state.playingLocal = d;
      audio.src = toAssetUrl(d.path) || d.file_url;
      audio.dataset.ipxLocal = d.id;
      setPlayerMeta(d.title, d.author, d.cover || d.cover_remote);
      var p = audio.play();
      if (p && p.catch) p.catch(function () { /* разрешится после клика пользователя */ });
    });
  }

  function setPlayerMeta(title, artist, cover) {
    var t = document.getElementById('trackTitle');
    var a = document.getElementById('trackArtist');
    var img = document.getElementById('coverImg');
    var ph = document.getElementById('coverPlaceholder');
    if (t) t.textContent = title || '';
    if (a) a.textContent = artist || '';
    if (img) {
      if (cover) { img.src = cover; img.hidden = false; if (ph) ph.hidden = true; }
      else { img.removeAttribute('src'); img.hidden = true; if (ph) ph.hidden = false; }
    }
    state.currentTrack = { title: title || '', author: artist || '', cover: cover || null, fallback_query: ((artist || '') + ' ' + (title || '')).trim() };
    syncPlayerButton();
  }

  function showDownloads() {
    var view = buildDownloadsView();
    if (!view) return;
    closeMenu();
    document.querySelectorAll('.content > .view').forEach(function (v) {
      if (v !== view) v.hidden = true;
    });
    view.hidden = false;
    document.querySelectorAll('.side-btn[data-nav]').forEach(function (b) { b.classList.remove('active'); });
    var mine = document.getElementById('ipxNavDownloads');
    if (mine) mine.classList.add('active');
    renderDownloads();
  }

  function hideDownloads() {
    if (downloadsView) downloadsView.hidden = true;
    var mine = document.getElementById('ipxNavDownloads');
    if (mine) mine.classList.remove('active');
  }

  function buildNavButton() {
    if (document.getElementById('ipxNavDownloads')) return;
    var group = document.querySelector('.side-group');
    var anchorBtn = document.querySelector('.side-btn[data-nav="playlists"]');
    if (!group || !anchorBtn) return;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'side-btn';
    btn.id = 'ipxNavDownloads';
    btn.setAttribute('aria-label', 'Скачанные');
    btn.innerHTML = '<svg class="ic"><use href="#i-download"/></svg><span class="nav-label">Скачанные</span>' +
      '<span class="side-badge ipx-badge" id="ipxDownloadsBadge" hidden>0</span>';
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (downloadsView && !downloadsView.hidden) hideDownloads();
      else showDownloads();
    });
    anchorBtn.parentNode.insertBefore(btn, anchorBtn.nextSibling);

    document.querySelectorAll('.side-btn[data-nav]').forEach(function (b) {
      b.addEventListener('click', hideDownloads, true);
    });
  }

  function updateNavBadge() {
    var badge = document.getElementById('ipxDownloadsBadge');
    if (!badge) return;
    var n = state.downloads.length;
    badge.textContent = String(n);
    badge.hidden = n === 0;
  }

  // ─────────────────────────── плеер: кнопка «скачать» ───────────────────────────

  function buildPlayerButton() {
    if (document.getElementById('ipxPlayerDownload')) return;
    var more = document.getElementById('btnMore');
    if (!more || !more.parentNode) return;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'ipxPlayerDownload';
    btn.className = 'tool';
    btn.setAttribute('aria-label', 'Скачать на устройство');
    btn.innerHTML = '<svg class="ic"><use href="#i-download"/></svg>';
    more.parentNode.insertBefore(btn, more.nextSibling);

    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var track = currentPlayerTrack();
      if (!track) { toast('Сначала включите трек'); return; }
      var saved = state.byKey[keyOf(track.author, track.title)];
      if (saved) removeDownload(saved.id, saved.title);
      else downloadTrack(track);
    });

    syncPlayerButton();
  }

  function syncPlayerButton() {
    var btn = document.getElementById('ipxPlayerDownload');
    if (!btn) return;
    var track = currentPlayerTrack();
    var saved = track ? state.byKey[keyOf(track.author, track.title)] : null;
    btn.classList.toggle('active', !!saved);
    btn.setAttribute('aria-label', saved ? 'Удалить с устройства' : 'Скачать на устройство');
    btn.innerHTML = '<svg class="ic"><use href="' + (saved ? '#i-check' : '#i-download') + '"/></svg>';
  }
})();