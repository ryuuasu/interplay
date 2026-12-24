import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/lyrics-cache.js', import.meta.url), 'utf8');
function makeCache(indexedDB) {
  return runInNewContext(source + '\nlyricCache', { indexedDB, setTimeout, clearTimeout, Blob });
}
function dbWith(value, busy = false) {
  return {
    closed: false,
    close() { this.closed = true; },
    transaction() {
      const tx = { objectStore() { return { get() { return { result: value }; } }; } };
      if (!busy) queueMicrotask(() => tx.oncomplete());
      return tx;
    }
  };
}
function opened(db) {
  const request = { result: db };
  queueMicrotask(() => request.onsuccess());
  return request;
}

test('temporary indexedDB failure retries on a later lyric lookup', async () => {
  let opens = 0;
  const db = dbWith('cached');
  const cache = makeCache({ open() {
    if (++opens > 1) return opened(db);
    const request = {};
    queueMicrotask(() => request.onblocked());
    return request;
  } });
  assert.equal(await cache.get('song'), null);
  assert.equal(await cache.get('song'), 'cached');
  assert.equal(opens, 2);
});

test('a storage version change closes the old connection and opens a fresh one', async () => {
  const before = dbWith('first'), after = dbWith('second');
  let opens = 0;
  const cache = makeCache({ open() { return opened(++opens === 1 ? before : after); } });
  assert.equal(await cache.get('song'), 'first');
  before.onversionchange();
  assert.equal(before.closed, true);
  assert.equal(await cache.get('song'), 'second');
  assert.equal(opens, 2);
});

test('a busy lyric cache yields a miss instead of delaying online lookup', async () => {
  const db = dbWith('late', true);
  const cache = makeCache({ open() { return opened(db); } });
  const start = Date.now();
  assert.equal(await cache.get('song'), null);
  assert.ok(Date.now() - start < 1300);
});
