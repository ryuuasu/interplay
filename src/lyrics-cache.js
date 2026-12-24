'use strict';

// Keep recent successful lookups available offline. Opening this store is lazy
// so neither IndexedDB nor a lyric provider is on the audio startup path.
const lyricCache = (() => {
  let connection;
  let generation = 0;
  let lastSaved = 0;
  const limit = 100;
  function database() {
    if (connection) return connection;
    const attempt = new Promise((resolve, reject) => {
      const request = indexedDB.open('interplay-lyrics', 1);
      const timer = setTimeout(() => reject(new Error('Хранилище не отвечает')), 1500);
      const fail = error => { clearTimeout(timer); reject(error); };
      request.onupgradeneeded = () => {
        const songs = request.result.createObjectStore('songs', {keyPath:'key'});
        songs.createIndex('saved', 'saved');
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        if (connection !== attempt) { db.close(); return; }
        db.onversionchange = () => {
          db.close();
          if (connection === attempt) connection = null;
        };
        resolve(db);
      };
      request.onerror = () => fail(request.error);
      request.onblocked = () => fail(new Error('Хранилище занято'));
    });
    connection = attempt;
    // Temporary WebView storage problems must not poison future lookups.
    attempt.catch(() => { if (connection === attempt) connection = null; });
    return attempt;
  }
  async function transaction(mode, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('songs', mode);
      const result = run(tx.objectStore('songs'));
      tx.oncomplete = () => resolve(result?.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  function key(track, duration) {
    const field = s => String(s || '').trim().toLowerCase().replace(/\s+/gu, ' ');
    return JSON.stringify([field(track.author), field(track.title), duration || 0]);
  }
  async function get(id) {
    // Never hold a provider lookup hostage to a busy local database.
    let timer;
    try {
      return await Promise.race([
        transaction('readonly', songs => songs.get(id)).catch(() => null),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 650); })
      ]);
    } finally { clearTimeout(timer); }
  }
  function remember(id, synced, plain, revision) {
    if (revision !== generation || !(synced || plain)) return;
    // Break ties between writes in one millisecond so eviction follows insertion order.
    lastSaved = Math.max(Date.now(), lastSaved + 1);
    const entry = {key:id, synced, plain, saved:lastSaved};
    entry.bytes = new Blob([id, synced || '', plain || '']).size;
    if (entry.bytes > 256 * 1024) return;
    transaction('readwrite', songs => {
      if (revision !== generation) return;
      songs.put(entry);
      const keys = songs.index('saved').getAllKeys();
      keys.onsuccess = () => {
        for (const old of keys.result.slice(0, -limit)) songs.delete(old);
      };
    }).catch(() => {}); // Quota errors must not interrupt karaoke.
  }
  async function size() {
    const rows = await transaction('readonly', songs => songs.getAll()).catch(() => []);
    return rows.reduce((total, entry) => total + entry.bytes, 0);
  }
  async function clear() {
    generation++;
    await transaction('readwrite', songs => songs.clear());
  }
  return {key, get, remember, size, clear, get generation() { return generation; }};
})();
