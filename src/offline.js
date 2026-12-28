'use strict';

// Audio stays in the app directory. Only portable track metadata goes into playlists.
const libraryReady = invoke('offline_list').then(entries => {
  for (const entry of entries) rememberFile(entry);
  libraryLoaded = true;
  if (navigator.onLine === false && savedFiles.size && S.nav === 'search' && !el.search.value) {
    switchNav('offline', true);
  }
  refreshFiles();
}).catch(() => toast('Не удалось открыть музыку на устройстве', 'x'));

function rememberFile(entry) {
  const track = {
    title: entry.title, author: entry.author, duration: entry.duration,
    cover: entry.cover, source: entry.source, ...(entry.imported ? { localId: entry.id } : {})
  };
  savedFiles.set(keyOf(track), { track, id: entry.id, size: entry.size,
    url: window.__TAURI__.core.convertFileSrc(entry.path) });
  return track;
}

function refreshFiles(changedKey) {
  updateBadge();
  if (S.nav === 'playlists') renderPlaylistsGrid();
  else if (changedKey && S.nav !== 'offline' && S.rendered.length && el.list.children.length===S.rendered.length) {
    const current = S.track && keyOf(S.track);
    S.rendered.forEach((t,i)=>{
      if (keyOf(t)===changedKey) el.list.children[i].outerHTML=rowHtml(t,i,current);
    });
  }
  else if (S.nav !== 'settings' && (S.rendered.length || S.nav === 'offline' || S.nav.startsWith('pl_'))) renderList();
  showLocalStatus();
  if (!ctxMenu.hidden) renderTrackMenu();
}

function showLocalStatus() {
  const saved = S.track && savedFiles.has(keyOf(S.track));
  const btn = $('btnDownload');
  const pending = S.track && pendingFiles.has(keyOf(S.track));
  btn.disabled = Boolean(S.track && (!libraryLoaded || pending || S.track.localId || saved));
  const label = saved ? 'Доступно офлайн' : pending ? 'Скачивание…' : 'Скачать трек';
  btn.setAttribute('aria-label', label);
  btn.classList.toggle('active', !!saved);
  btn.innerHTML = ic(saved ? 'check' : pending ? 'spin' : 'download');
  el.artist.classList.toggle('on-device', !!saved);
}

$('btnDownload').onclick = () => {
  if (!S.track || $('btnDownload').disabled) return;
  if (window.studio) studio.enqueue(S.track);
  else downloadTrack(S.track);
};

function newJob() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

async function localAudioBlob(entry, token) {
  const parts = [];
  for (let offset = 0; offset < entry.size;) {
    if (token !== S.token) throw new DOMException('Track changed', 'AbortError');
    const raw = atob(await invoke('offline_chunk', { id: entry.id, offset }));
    if (!raw.length) throw new Error('Пустой фрагмент аудио');
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
    parts.push(bytes);
    offset += raw.length;
  }
  const types = { mp3:'mpeg', m4a:'mp4', wav:'wav', ogg:'ogg', aac:'aac', flac:'flac' };
  return new Blob(parts, { type: 'audio/' + types[entry.id.split('.').pop()] });
}

function audioDuration(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const probe = new Audio();
    const timeout = setTimeout(() => finish(0), timeoutMs);
    function finish(seconds) {
      clearTimeout(timeout);
      probe.onloadedmetadata = probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
      if (Number.isFinite(seconds) && seconds > 0) resolve(Math.max(1, Math.round(seconds)));
      else reject(new Error('Формат не поддерживается на этом устройстве'));
    }
    probe.onloadedmetadata = () => finish(probe.duration);
    probe.onerror = () => finish(0);
    probe.preload = 'metadata';
    probe.src = url;
  });
}

function encodeSlice(slice) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reader.onabort = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(slice);
  });
}

async function importFile(file) {
  if (!file.size || file.size > 128 * 1024 * 1024) throw new Error('Выберите непустой файл до 128 МБ');
  if (!/\.(mp3|wav|flac|m4a|aac|ogg|opus|oga)$/i.test(file.name)) throw new Error('Нужен аудиофайл MP3, M4A, AAC, WAV, FLAC или OGG');
  const url = URL.createObjectURL(file);
  const duration = await audioDuration(url).finally(() => URL.revokeObjectURL(url));
  const name = file.name.replace(/\.[^.]+$/, '').trim();
  const parts = name.split(/\s+[-–—]\s+/);
  const author = parts.length > 1 ? parts.shift() : 'С устройства';
  const info = { title: parts.join(' — ') || name, author, duration, imported: true };
  const job = newJob();
  try {
    const step = 384 * 1024;
    for (let offset = 0; offset < file.size; offset += step) {
      const chunk = await encodeSlice(file.slice(offset, offset + step));
      await invoke('offline_append', { job, offset, chunk });
    }
    const entry = await invoke('offline_commit', { job, info });
    return savedFiles.get('file:' + entry.id)?.track || rememberFile(entry);
  } catch (error) {
    await invoke('offline_cancel', { job }).catch(() => {});
    throw error;
  }
}

const filePicker = $('audioFiles'), importButton = $('btnAudioFiles');
let destination;
importButton.onclick = () => {
  destination = S.nav.startsWith('pl_') && findPlaylist(S.nav.slice(3));
  if (destination) filePicker.click();
};
filePicker.onchange = async () => {
  const files = Array.from(filePicker.files), pl = destination;
  filePicker.value = '';
  if (!files.length || !pl || !S.playlists.includes(pl)) return;
  importButton.disabled = true;
  let added = 0, errors = 0, repeats = 0, message = '';
  const imported = [];
  const seen = new Set(pl.tracks.map(keyOf));
  try {
    await libraryReady;
    if (!libraryLoaded) return;
    for (const [i, file] of files.entries()) {
      if (!S.playlists.includes(pl)) break;
      importButton.querySelector('span').textContent = (i + 1) + '/' + files.length;
      try {
        const track = await importFile(file);
        if (!S.playlists.includes(pl)) break;
        const key = keyOf(track);
        if (seen.has(key)) { repeats++; continue; }
        seen.add(key);
        imported.push(track);
      } catch (err) {
        errors++;
        message = err.message || String(err);
      }
    }
    if (S.playlists.includes(pl)) {
      const result = insertPlaylistTracks(pl, imported);
      added = result.added;
      repeats += result.repeats;
      if (result.failed) { errors += imported.length; message = 'Плейлист не сохранён. Файлы доступны в «На устройстве».'; }
    }
    if (errors && !added && message) toast(message, 'x');
    else if (files.length === 1 && repeats) toast('Этот файл уже в плейлисте');
    else toast(['Добавлено: ' + added, repeats && 'Повторы: ' + repeats, errors && 'Ошибки: ' + errors].filter(Boolean).join(' · '), errors ? 'x' : 'check');
  } finally {
    importButton.disabled = false;
    importButton.querySelector('span').textContent = 'Из файлов';
    refreshFiles();
  }
};

function insertPlaylistTracks(pl, tracks) {
  if (!S.playlists.includes(pl)) return {added:0, repeats:0, failed:true};
  const existing = new Set(pl.tracks.map(keyOf));
  const entries = [];
  const addedAt = Date.now();
  for (const t of tracks) {
    const key = keyOf(t);
    if (existing.has(key)) continue;
    existing.add(key);
    entries.push({...t, addedAt});
  }
  if (!entries.length) return {added:0, repeats:tracks.length};
  fillPlaylistCovers(entries);
  const previous = pl.tracks;
  pl.tracks = previous.concat(entries);
  if (!savePlaylists()) { pl.tracks = previous; return {added:0, repeats:0, failed:true}; }
  return {added:entries.length, repeats:tracks.length - entries.length};
}

const deviceDialog = $('deviceTracksDialog');
const deviceList = $('deviceTracksList'), deviceFilter = $('deviceTracksFilter');
const deviceAll = $('deviceTracksAll'), deviceClear = $('deviceTracksClear');
const deviceNext = $('deviceTracksNext'), deviceBack = $('deviceTracksBack');
let deviceSelection = new Set(), deviceDestination, deviceStep = 'tracks', listedDeviceTracks = [], listedDeviceKeys = [];
let copySources = [], copySource = null;
function showPlaylistSources() {
  copySource = null;
  deviceSelection.clear();
  deviceFilter.value = '';
  deviceStep = 'sources';
  const existing = new Set(deviceDestination.tracks.map(keyOf));
  copySources = [...S.playlists.filter(p => p !== deviceDestination), {name:'Лайкнутые', tracks:S.liked}]
    .map(p => {
      const seen = new Set();
      const tracks = p.tracks.filter(t => {
        const key = keyOf(t);
        if (existing.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return {name:p.name, tracks, total:p.tracks.length};
    });
  $('deviceTracksTitle').textContent = 'Из другого плейлиста';
  $('deviceTracksHint').textContent = 'Копируем в «' + deviceDestination.name + '». Оригиналы останутся на месте.';
  $('deviceTracksTools').hidden = deviceBack.hidden = deviceNext.hidden = true;
  deviceList.innerHTML = copySources.map(({name, tracks, total}, i) => {
    const n = tracks.length;
    const info = n ? n + ' ' + plural(n,'новый трек','новых трека','новых треков') :
      total ? 'Все треки уже добавлены' : 'Пустой плейлист';
    return '<button type="button" class="device-target" data-source="' + i + '"' + (n ? '' : ' disabled') + '>' +
      ic('note') + '<span class="device-meta"><b>' + esc(name) + '</b><small>' + info + '</small></span>' + ic('chev') + '</button>';
  }).join('');
  deviceList.scrollTop = 0;
  if (!deviceDialog.open) deviceDialog.showModal();
  (deviceList.querySelector('button:enabled') || $('deviceTracksClose')).focus({preventScroll:true});
}
$('btnPlaylistTracks').onclick = () => {
  if (!S.nav.startsWith('pl_') || deviceDialog.open) return;
  deviceDestination = findPlaylist(S.nav.slice(3));
  if (deviceDestination) showPlaylistSources();
};
function deviceSummary() {
  const n = deviceSelection.size;
  const total = copySource ? copySource.tracks.length : savedFiles.size;
  deviceNext.disabled = n === 0;
  deviceNext.textContent = deviceDestination ? 'Добавить' : 'Далее';
  deviceAll.disabled = copySource ? listedDeviceKeys.every(key => deviceSelection.has(key)) : n >= total;
  deviceAll.textContent = copySource && deviceFilter.value.trim() ? 'Все найденные' : 'Выбрать все';
  deviceClear.disabled = !n;
  $('deviceTracksHint').textContent = 'Выбрано: ' + n + ' из ' + total + (copySource ? ' · Без повторов' : '');
}
function renderDevicePicker(focus = false) {
  const tracksStep = deviceStep === 'tracks';
  $('deviceTracksTools').hidden = !tracksStep;
  deviceBack.hidden = tracksStep && !copySource;
  deviceNext.hidden = !tracksStep;
  $('deviceTracksTitle').textContent = tracksStep ? copySource?.name || 'Треки с устройства' : 'Куда добавить треки?';
  if (!tracksStep) {
    $('deviceTracksHint').textContent = 'Выбрано: ' + deviceSelection.size;
    deviceList.innerHTML = S.playlists.map((p,i) => '<button type="button" class="device-target" data-playlist-idx="'+i+'">' +
      ic('note')+'<span>'+esc(p.name)+'</span>'+ic('chev')+'</button>').join('') ||
      '<p class="device-empty">Сначала создай плейлист. Здесь появятся твои плейлисты.</p>';
    if (focus) (deviceList.querySelector('button') || deviceBack).focus();
    return;
  }
  const query = deviceFilter.value.trim().toLowerCase();
  listedDeviceTracks = (copySource?.tracks || localTracks()).filter(t => !query || [t.title,t.author].some(x => String(x || '').toLowerCase().includes(query)));
  listedDeviceKeys = listedDeviceTracks.map(keyOf);
  deviceList.innerHTML = listedDeviceTracks.map((t,i) => '<label class="device-track"><input type="checkbox" data-track-idx="' + i + '"' +
    (deviceSelection.has(listedDeviceKeys[i])?' checked':'') + '><span class="device-cover">' +
    (t.cover ? '<img src="' + esc(t.cover) + '" loading="lazy" decoding="async" alt="">' : ic('note')) +
    '</span><span class="device-meta"><b>' + esc(t.title) + '</b><small>' + esc(t.author) + '</small></span></label>').join('') ||
    '<p class="device-empty">' + (query ? 'Ничего не найдено.' : 'На устройстве пока нет треков.') + '</p>';
  deviceSummary();
  if (focus) (deviceAll.disabled ? $('deviceTracksClose') : deviceAll).focus({preventScroll:true});
}
async function openDevicePicker() {
  const nav = S.nav;
  await libraryReady;
  if (S.nav !== nav || deviceDialog.open) return;
  if (!libraryLoaded) return toast('Не удалось открыть музыку на устройстве', 'x');
  deviceDestination = nav.startsWith('pl_') ? findPlaylist(nav.slice(3)) : null;
  copySource = null;
  deviceStep = 'tracks';
  deviceSelection = new Set();
  deviceFilter.value = '';
  renderDevicePicker();
  deviceDialog.showModal();
  (deviceAll.disabled ? $('deviceTracksClose') : deviceAll).focus({preventScroll:true});
}
function applyDeviceSelection(pl) {
  if (!pl) return;
  const tracks = copySource ? copySource.tracks.filter(t => deviceSelection.has(keyOf(t)))
    : [...deviceSelection].flatMap(key => savedFiles.get(key)?.track || []);
  const result = insertPlaylistTracks(pl, tracks);
  if (result.failed) {
    $('deviceTracksHint').textContent = 'Не удалось сохранить плейлист. Выбор сохранён, попробуйте ещё раз.';
    return;
  }
  if (result.added && S.nav === 'pl_' + pl.id) {
    el.filter.value = '';
    const cover = playlistCover(pl);
    if (cover) { $('playlistHeaderCover').src = cover; $('playlistHeaderCover').hidden = false; }
    renderList();
  }
  deviceDialog.close();
  toast(result.added ? 'Добавлено: ' + result.added + (result.repeats ? ' · Уже в плейлисте: ' + result.repeats : '')
    : 'Выбранные треки уже в плейлисте');
}
$('btnDeviceTracks').onclick = openDevicePicker;
$('deviceTracksClose').onclick = () => deviceDialog.close();
deviceDialog.addEventListener('keydown', e => e.stopPropagation());
deviceFilter.oninput = () => renderDevicePicker();
function refreshDeviceChecks() {
  // Select-all and clear only change checkbox state. Retain the existing
  // rows/cover decoders/scroll position, particularly for large local playlists.
  for (const control of deviceList.querySelectorAll('[data-track-idx]')) {
    control.checked = deviceSelection.has(listedDeviceKeys[Number(control.dataset.trackIdx)]);
  }
  deviceSummary();
}
deviceAll.onclick = () => {
  if (copySource) listedDeviceKeys.forEach(key => deviceSelection.add(key));
  else deviceSelection = new Set(savedFiles.keys());
  refreshDeviceChecks();
};
deviceClear.onclick = () => { deviceSelection.clear(); refreshDeviceChecks(); };
deviceNext.onclick = () => {
  if (deviceDestination) return applyDeviceSelection(deviceDestination);
  deviceStep = 'playlists'; renderDevicePicker(true);
};
deviceBack.onclick = () => {
  if (copySource) return showPlaylistSources();
  deviceStep = 'tracks'; renderDevicePicker(true);
};
deviceList.addEventListener('change', e => {
  if (deviceStep !== 'tracks' || !e.target.matches('[data-track-idx]')) return;
  const key = listedDeviceKeys[Number(e.target.dataset.trackIdx)];
  if (!key) return;
  if (e.target.checked) deviceSelection.add(key);
  else deviceSelection.delete(key);
  deviceSummary();
});
deviceList.addEventListener('click', e => {
  const source = e.target.closest('[data-source]');
  if (source && deviceStep === 'sources') {
    copySource = copySources[Number(source.dataset.source)];
    deviceStep = 'tracks';
    renderDevicePicker(true);
    deviceList.scrollTop = 0;
    return;
  }
  const b = e.target.closest('[data-playlist-idx]');
  if (b) applyDeviceSelection(S.playlists[Number(b.dataset.playlistIdx)]);
});
deviceDialog.addEventListener('close', () => {
  if (deviceDialog.open) return;
  deviceList.replaceChildren();
  copySource = null;
  copySources = [];
  listedDeviceTracks = [];
  deviceSelection.clear();
});

function downloadedSource(track, candidate, url) {
  try {
    const host = new URL(url).hostname;
    if (/(^|\.)(sndcdn\.com|soundcloud\.cloud|soundcloud\.com)$/.test(host)) return 'soundcloud';
    if (/(^|\.)audius\.co$/.test(host)) return 'audius';
    if (host === 'rus.hitmotop.com') return 'open';
  } catch { /* No identifiable provider. */ }
  if (candidate && candidate === track.stream_url && Object.hasOwn(SRC_LABEL, track.source)) return track.source;
  return undefined;
}

async function downloadTrack(track, task) {
  const key = keyOf(track);
  if (!libraryLoaded || savedFiles.has(key) || pendingFiles.has(key) || track.localId) return;
  if (musicOffline() && !await checkMusicRoute()) return toast('Для скачивания подключитесь к интернету', 'x');
  if (pendingFiles.has(key) || savedFiles.has(key) || task?.cancelled) return;
  pendingFiles.add(key);
  refreshFiles(key);
  toast('Скачиваем «' + track.title + '»', 'download');
  const tried = new Set();
  let failure = 'Источник предоставляет только поток. Нет файла для скачивания';
  try {
    const playing = S.track && keyOf(S.track) === key && !audio.error ? S.activeUrl : '';
    const known = workingStreams.get(key);
    const urls = [playing, known && Date.now()-known.time < 300000 ? known.url : null, track.stream_url, ...(track.alternatives || [])]
      .filter(url => typeof url === 'string' && url);
    // Keep the stream that is already playing ahead of untested catalogue links.
    let backup;
    for (const candidate of [...new Set(urls), null]) {
      if(task?.cancelled)return;
      let url = candidate;
      if (!url) {
        url = await (backup || alternativeStream(track, [...tried]));
        if (backup && tried.has(url)) url = await alternativeStream(track, [...tried]);
      } else if (url.startsWith('sc_api:')) {
        url = await invoke('resolve_audio_url', {
          streamUrl: candidate, excludedUrls: [...tried], fallbackQuery: '',
          duration: Math.round(track.duration || 0)
        }).catch(err => { if (!tried.size) failure = String(err); return ''; });
      }
      if (!url || tried.has(url) || !audioLink(url)) continue;
      tried.add(url);
      const job = newJob();
      let warmup;
      if (candidate && !playing && tried.size === 1 && !navigator.connection?.saveData) {
        warmup = setTimeout(() => { if (!task?.received && !task?.cancelled) backup = alternativeStream(track, [url]); }, 1500);
      }
      try {
        if(task?.cancelled)return;
        if(task)task.job=job;
        await invoke('offline_fetch', { job, url, progress:window.studio?.progress(task) });
        if(task?.cancelled){await invoke('offline_cancel',{job});return}
        if(task)task.locked=true;
        clearTimeout(warmup);
        const info = { title: track.title, author: track.author || '', cover: track.cover,
          duration: Math.round(track.duration || 0), imported: false,
          source: downloadedSource(track, candidate, url) };
        const entry = await invoke('offline_commit', { job, info });
        const nativeDuration = window.AndroidMedia?.fileDuration?.(entry.id) || 0;
        const duration = nativeDuration || await audioDuration(window.__TAURI__.core.convertFileSrc(entry.path), 4500).catch(() => 0);
        if (!duration || (info.duration && Math.abs(duration - info.duration) > 12)) {
          if(task)task.locked=false;
          failure = duration ? 'Длительность файла не совпадает с треком' : 'Устройство не распознало формат аудио';
          await invoke('offline_remove', { id: entry.id });
          continue;
        }
        rememberFile(entry);
        toast('Сохранено на устройстве');
        return;
      } catch (err) {
        if(task)task.locked=false;
        failure = err.message || String(err);
        await invoke('offline_cancel', { job }).catch(() => {});
        if (/место|128 МБ/.test(String(err))) { toast(String(err), 'x'); return; }
      } finally { clearTimeout(warmup); }
    }
    if(task?.cancelled)return;
    if(task)task.error=failure;
    toast(failure, 'x');
  } finally {
    pendingFiles.delete(key);
    refreshFiles(key);
  }
}

function fileAction(track) {
  const key = keyOf(track), saved = savedFiles.get(key);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'menu-item file-action';
  btn.disabled = !libraryLoaded || pendingFiles.has(key) || (!!track.localId && !saved);
  const label = !libraryLoaded ? 'Проверяем файлы…' : pendingFiles.has(key) ? 'Скачивание…' :
    saved ? 'Удалить с устройства' : track.localId ? 'Файл недоступен' : 'Скачать трек';
  btn.innerHTML = '<span class="menu-thumb">' + ic(saved ? 'trash' : 'download') + '</span><span class="menu-name">' + label + '</span>';
  btn.onclick = async e => {
    e.stopPropagation();
    if (!saved) {
      ctxMenu.hidden = true;
      return window.studio ? studio.enqueue(track) : downloadTrack(track);
    }
    if (track.localId && [S.liked, ...S.playlists.map(p => p.tracks)].some(list => list.some(t => keyOf(t) === key))) {
      toast('Сначала уберите файл из плейлистов и лайкнутых', 'x');
      return;
    }
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.querySelector('.menu-name').textContent = 'Подтвердить удаление';
      return;
    }
    btn.disabled = true;
    try {
      await invoke('offline_remove', { id: saved.id });
      savedFiles.delete(key);
      ctxMenu.hidden = true;
      toast('Копия удалена', 'trash');
    } catch (error) { toast(String(error), 'x'); }
    finally { refreshFiles(key); }
  };
  return btn;
}

libraryReady.then(() => {
  if (!isIOS) warmStream(S.liked[0] || S.playlists[0]?.tracks?.[0]);
});
