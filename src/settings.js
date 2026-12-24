'use strict';
(() => {
  const page = $('settingsPage');
  $('settingsEq').onclick = () => $('btnEq').click();
  for (const input of page.querySelectorAll('input[type=checkbox]')) input.setAttribute('role', 'switch');

  // Preferences affect only the shortcuts. Preserve the active filter until
  // another one is chosen, and keep the native provider list intact.
  const hiddenKey = 'interplay-hidden-shortcuts';
  const saved = store.json(hiddenKey, []);
  const hidden = new Set(Array.isArray(saved) ? saved : []);
  const list = $('sourceSettings');
  const test = $('testSources');
  const services = new Map();
  // IPC/database stalls should not leave settings controls locked forever.
  function bounded(promise, ms) {
    let timer;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Настройка не отвечает')), ms); }),
    ]).finally(() => clearTimeout(timer));
  }
  const marks = {
    spotify: '<path d="M4 8q9-3 16 1M5 12q8-2 14 1M6 16q6-1.6 11 1"/>',
    soundcloud: '<path d="M2 12v4m3-6v8m3-10v10m3-12v12h7a4 4 0 1 0-1-8 6 6 0 0 0-6-4Z"/>',
    yandex: '<path d="M12 2v20M2 12h20M5 5l14 14m0-14L5 19M8 3l8 18M3 16l18-8"/>',
    itunes: '<path d="M8 17V6l12-3v11M8 10l12-3"/><ellipse cx="5" cy="18" rx="3" ry="2.5"/><ellipse cx="17" cy="15" rx="3" ry="2.5"/>',
    audius: '<path d="M12 3 2 20h5l5-9 5 9h5Z"/><circle cx="12" cy="18" r="1"/>',
    hitmotop: '<path d="M4 5v14m16-14v14M4 12h16M9 8v8m6-8v8"/>',
    muzofond: '<path d="M3 19V5l9 11 9-11v14"/>',
    mp3party: '<path d="M3 8v8m4-12v16m4-13v10m4-7v4m4-9v14"/>',
  };
  function populate() {
    for (const shortcut of searchSourceStrip.querySelectorAll('[data-search-source]')) {
      const id = shortcut.dataset.searchSource;
      if (id === 'all' || services.has(id)) continue;
      const label = compactSearchSourceLabel(id, searchSourceLabel(id));
      const row = document.createElement('label');
      row.className = 'switch-row';
      row.dataset.service = id;
      const mark = Object.hasOwn(marks, id) ? '<svg aria-hidden="true" class="ic" viewBox="0 0 24 24">' +
        marks[id] + '</svg>' : ic('note');
      row.innerHTML = mark + '<span>' + esc(label) + '<small></small></span>' +
        '<input type="checkbox" role="switch" aria-label="Показывать кнопку ' + esc(label) + '"><i></i>';
      const toggle = row.querySelector('input'), status = row.querySelector('small');
      const service = { response: undefined };
      const update = () => {
        shortcut.toggleAttribute('data-shortcut-hidden', !toggle.checked);
        const response = service.response;
        const visibility = toggle.checked ? 'На панели' : 'Скрыт';
        status.textContent = visibility + (response === undefined ? '' :
          response === 'pending' ? ' · Проверяем…' : response === null ? ' · Нет ответа' :
          ' · ' + response[0] + ' мс (HTTP ' + response[1] + ')');
        status.title = Array.isArray(response) ? 'Ответ сервера на HEAD; это не проверка воспроизведения' : '';
        requestAnimationFrame(updateSearchSourceEdges);
      };
      toggle.checked = !hidden.has(id);
      toggle.onchange = () => {
        if (toggle.checked) hidden.delete(id); else hidden.add(id);
        if (!store.setJson(hiddenKey, [...hidden])) toast('Настройка действует до перезапуска', 'info');
        update();
      };
      update();
      services.set(id, Object.assign(service, {update}));
      list.append(row);
    }
    test.disabled = !services.size;
    if (services.size) observer.disconnect();
  }
  const observer = new MutationObserver(populate);
  observer.observe(searchSourceStrip, {childList:true});
  populate();
  const connection = navigator.connection;
  function networkStatus() {
    const node = $('networkStatus');
    const online = navigator.onLine !== false;
    node.classList.toggle('connected', online);
    node.textContent = online ? 'В сети' + (connection?.downlink > 0 ? ' · ≈ ' +
      connection.downlink.toLocaleString('ru-RU') + ' Мбит/с' : '') : 'Нет подключения';
  }
  window.addEventListener('online', networkStatus);
  window.addEventListener('offline', networkStatus);
  connection?.addEventListener('change', networkStatus);
  networkStatus();
  test.onclick = async () => {
    test.disabled = true;
    test.setAttribute('aria-busy', 'true');
    test.querySelector('svg').classList.add('spin');
    try {
      await Promise.all(Array.from(services, async ([id, service]) => {
        service.response = 'pending';
        service.update();
        const result = await bounded(invoke('source_response', {id}), 6000).catch(() => null);
        service.response = Array.isArray(result) && result.length === 2 &&
          Number.isFinite(result[0]) && Number.isInteger(result[1]) ? result : null;
        service.update();
      }));
    } finally {
      test.querySelector('svg').classList.remove('spin');
      test.removeAttribute('aria-busy');
      test.disabled = false;
    }
  };

  function size(bytes) {
    if (bytes < 1024) return bytes + ' Б';
    const power = bytes < 1024 ** 2 ? 1 : 2;
    return (bytes / (1024 ** power)).toLocaleString('ru-RU', {maximumFractionDigits:1}) +
      (power === 1 ? ' КБ' : ' МБ');
  }
  let reading = 0;
  async function measure() {
    const revision = ++reading;
    const [native, disk] = await Promise.all([
      bounded(invoke('music_cache_sizes'), 3500).catch(() => null),
      bounded(lyricCache.size(), 3500).catch(() => null),
    ]);
    if (revision !== reading) return;
    const memory = new Blob(Array.from(workingStreams, ([key,v]) => key + v.url)).size;
    const local = new Blob([store.str(publicCacheKey, '')]).size;
    const suffix = native ? '' : ' · только в интерфейсе';
    $('streamSize').value = size((native?.[0] || 0) + memory + local + window.studio.streamCacheBytes()) + suffix;
    $('lyricsSize').value = disk === null && !native ? 'Нет данных' :
      size((native?.[1] || 0) + (disk || 0)) + (disk === null ? ' · только нативный кэш' : suffix);
  }
  const tabs = $('settingsTabs');
  const sectionHints = {
    design: 'Темы, визуализаторы, шрифты и оформление плеера',
    player: 'Качество звука, кроссфейд и воспроизведение',
    network: 'Музыкальные каталоги и проверка соединения',
    performance: 'Кэши, скорость интерфейса и нагрузка',
    library: 'Резервная копия и перенос плейлистов',
    stats: 'Время прослушивания, артисты и любимые треки',
    about: 'Обновления, история версий и первоначальная настройка',
  };
  $('settingsVisualizerCount').textContent = $('playerVisualizerOptions').querySelectorAll('[data-visualizer]').length;
  function revealActiveTab() {
    if (!tabs.clientWidth || !tabs.clientHeight) return;
    const axis = getComputedStyle(tabs).getPropertyValue('--settings-tab-axis').trim();
    const vertical = axis === 'vertical';
    tabs.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    const active = tabs.querySelector('[aria-selected="true"]');
    if (!active) return;
    const item = active.getBoundingClientRect(), view = tabs.getBoundingClientRect();
    const start = vertical ? item.top - view.top : item.left - view.left;
    const end = vertical ? item.bottom - view.bottom : item.right - view.right;
    const delta = start < 4 ? start - 4 : end > -4 ? end + 4 : 0;
    if (Math.abs(delta) > 1) tabs.scrollBy(vertical ? {top:delta, behavior:'instant'} : {left:delta, behavior:'instant'});
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(revealActiveTab).observe(tabs);
  page.addEventListener('settings-page', e => {
    $('settingsSectionHint').textContent = sectionHints[e.detail] || '';
    requestAnimationFrame(revealActiveTab);
    if (e.detail === 'performance') void measure();
    if (e.detail === 'network') networkStatus();
  });
  for (const button of page.querySelectorAll('[data-clear-cache]')) {
    button.onclick = async () => {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      try {
        if (button.dataset.clearCache === 'streams') {
          await bounded(invoke('clear_stream_cache'), 8000);
          workingStreams.clear();
          localStorage.removeItem(publicCacheKey);
          window.studio.clearStreamHints();
          toast('Кэш потоков очищен');
        } else {
          await bounded(Promise.all([invoke('clear_lyrics_cache'), lyricCache.clear()]), 8000);
          S.lyricsFor = null;
          toast('Кэш текстов очищен');
        }
      } catch {
        toast('Не удалось полностью очистить кэш', 'info');
      } finally {
        try { await measure(); } catch { /* Leave the last useful size on screen. */ }
        button.removeAttribute('aria-busy');
        button.disabled = false;
      }
    };
  }
})();
