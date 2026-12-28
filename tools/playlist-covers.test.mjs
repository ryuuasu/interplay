import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

function section(file, start, end) {
  const src = readFileSync(new URL('../src/'+file+'.js', import.meta.url), 'utf8');
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return src.slice(a, b);
}
const library = section('main','function fillPlaylistCovers(', 'const persistArtwork') +
  section('studio','const meta = (t)', 'const allowed = t') +
  section('studio','function portableCover(', 'function backup(pl)') +
  section('offline','function insertPlaylistTracks(', 'const deviceDialog');
const row = {author:'Artist', title:'Song', duration:180};
const cover = 'https://i.scdn.co/image/abc';
function fixture() {
  return runInNewContext(library + '\n({S,backupTrack,portableCover,mergePlaylistTracks,insertPlaylistTracks})', {
    URL, savedFiles:new Map(), keyOf:t=>t.title+'|'+t.author, savePlaylists:()=>true,
    S:{liked:[],playlists:[{tracks:[{...row,cover}]}],search:[]}
  });
}
test('playlist transfer keeps the original cover and fills only a matching recording', () => {
  const api=fixture();
  for (const [source, expected] of [[row,cover],[{...row,cover:'https://i.scdn.co/image/own'},'https://i.scdn.co/image/own'],
    [{...row,duration:245},undefined],[{...row,author:'Other'},undefined]]) {
    const list={tracks:[]};
    api.S.playlists.push(list);
    api.insertPlaylistTracks(list,[source]);
    assert.equal(list.tracks[0].cover, expected);
    assert.notEqual(list.tracks[0],source);
  }
  assert.equal(row.cover,undefined);
});
test('backup preserves artwork on import into both new and existing playlists',()=>{
  const api=fixture();
  const exported=api.backupTrack({...row,cover});
  assert.equal(exported.cover,cover);
  assert.equal(api.mergePlaylistTracks([exported],[row])[0].cover,cover);
  assert.equal(api.mergePlaylistTracks([row],[exported])[0].cover,cover);
  assert.equal(api.mergePlaylistTracks([exported])[0].cover,cover);
  for (const value of ['file:///private','https://i.scdn.co.example.org/a','https://user:pass@i.scdn.co/a','data:image/svg+xml;base64,YQ==']) {
    assert.equal(api.portableCover(value),null);
  }
});
