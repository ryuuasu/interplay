import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const start = main.indexOf('function fallbackUnavailableSource(');
const end = main.indexOf('async function runSearch(', start);
const body = main.slice(start,end);
function fixture(){
  const messages=[], selections=[];
  const fallback=runInNewContext(body+'\nfallbackUnavailableSource', {
    toast:(...args)=>messages.push(args), searchSourceLabel:id=>id,
    selectSearchProvider:id=>selections.push(id)
  });
  return {fallback,messages,selections};
}
test('a refused catalogue switches to the clearly labelled all-sources search',()=>{
  const {fallback,messages,selections}=fixture();
  assert.equal(fallback('mp3party','SOURCE_UNAVAILABLE'),true);
  assert.deepEqual(selections,['all']);
  assert.match(messages[0][0],/mp3party/);
});
test('all-sources errors, unrelated errors and real empty results do not auto-switch',()=>{
  const {fallback,messages,selections}=fixture();
  assert.equal(fallback('all','SOURCE_UNAVAILABLE'),false);
  assert.equal(fallback('audius','empty results'),false);
  assert.equal(fallback('soundcloud','SOURCE_UNAVAILABLE_STALE'),false);
  assert.deepEqual(selections,[]);
  assert.deepEqual(messages,[]);
});
test('a native Error wrapper is handled',()=>{
  const {fallback,selections}=fixture();
  assert.equal(fallback('hitmotop',Error('SOURCE_UNAVAILABLE')),true);
  assert.deepEqual(selections,['all']);
});
