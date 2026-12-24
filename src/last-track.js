'use strict';

(function rememberLastPlayedTrack() {
  const key = 'interplay-last-played-v1';
  let committed = '';
  const field = (value, limit = 512) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  function artwork(value) {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
      url.search = url.hash = '';
      return url.href.length <= 2048 ? url.href : '';
    } catch { return ''; }
  }
  function metadata(track) {
    return {
      title: field(track.title), author: field(track.author),
      duration: Math.max(0, Math.round(Number(track.duration) || 0)),
      cover: artwork(track.cover), source: field(track.source, 80),
      ...(track.localId ? { localId: field(track.localId, 256) } : {}),
    };
  }
  onAudio('playing', () => {
    const track = S.track;
    if (!track || audio.paused || pausedByUser) return;
    // The local-blob preview cannot be replayed after its document is closed.
    if (!savedFiles.has(keyOf(track)) && !S.activeUrl) {
      if (audio.getAttribute('src')?.startsWith('blob:')) {
        store.setJson(key, null);
        committed = '';
      }
      return;
    }
    const last = metadata(track);
    if (!last.title || (track.localId && !savedFiles.has(keyOf(track)))) return;
    const serialized = JSON.stringify(last);
    if (serialized !== committed && store.setJson(key, last)) committed = serialized;
  });

  async function restore() {
    const record = store.json(key, null);
    if (!record || typeof record !== 'object') return;
    const meta = metadata(record);
    if (!meta.title) return;
    // Imported files can only be opened if they're still in the native library.
    if (meta.localId) await libraryReady;
    if (S.track || S.token) return;
    const saved = savedFiles.get(keyOf(meta));
    if (meta.localId && !saved) return;
    const track = { ...meta, ...saved?.track };
    committed = JSON.stringify(meta);
    S.track = track;
    S.queue = [track];
    S.qi = 0;
    pausedByUser = restartOnResume = true;
    paintTitle(track.title);
    setSub(track.author);
    paintCover(track.cover);
    paintDynamicColors(track);
    el.like.classList.toggle('liked', isLiked(track));
    el.dur.textContent = track.duration ? fmt(track.duration) : '0:00';
    showLocalStatus();
    markActive();
  }

  restore();
})();
