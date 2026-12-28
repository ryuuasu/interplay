import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
function section(start, end) {
  const a = main.indexOf(start), b = main.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return main.slice(a, b);
}

function player() {
  const actions = {}, played = [], updates = [];
  const ctx = {
    S:{queue:['A','B','C'], qi:1, track:{title:'B',author:'Artist'}},
    audio:{currentTime:42, duration:180, playbackRate:1, paused:true},
    isIOS:true, window:{__TAURI__:{}}, performance, nativeArtwork:null,
    nativeNowPlayingStarted:true, nowPlayingOrder:0, iosLastSync:0,
    pausedByUser:false, keyOf:t=>t.title,
    navigator:{mediaSession:{setActionHandler:(name, fn)=>actions[name]=fn}},
    invoke:async (_, args)=>updates.push(args.state),
    pausePlayback(){}, resumePlayback(){}, canQueue:()=>true,
    startTrack:t=>played.push(t)
  };
  const api = runInNewContext([
    section('window.__INTERPLAY_MEDIA_ACTION__ =', 'window.__INTERPLAY_ANDROID_BACK__ ='),
    section('function reportPlayback(', 'function selectTrack('),
    section('function stepIndex(', 'let pausedByUser ='),
    '({playPrev,reportPlayback})'
  ].join('\n'), ctx);
  return {ctx, actions, played, updates, ...api};
}

test('iOS transport changes tracks at 42 seconds and keeps timeline seeking', () => {
  const {ctx, actions, played, playPrev} = player();
  assert.equal(actions.seekforward, null);
  assert.equal(actions.seekbackward, null);
  actions.previoustrack();
  actions.nexttrack();
  ctx.window.__INTERPLAY_MEDIA_ACTION__('next');
  ctx.window.__INTERPLAY_MEDIA_ACTION__('prev');
  assert.deepEqual(played, ['A','B','C','B']);
  actions.seekto({seekTime:73});
  assert.equal(ctx.audio.currentTime,73);
  playPrev({type:'click'});
  assert.equal(ctx.audio.currentTime,0);
});

test('only an explicit pause is flagged in the system player metadata', () => {
  const {ctx,reportPlayback,updates} = player();
  reportPlayback(false);
  ctx.pausedByUser = true;
  reportPlayback(false);
  reportPlayback(true);
  ctx.audio.ended = true;
  reportPlayback(false);
  assert.deepEqual(updates.map(s=>s.pausedByUser), [false,true,false,false]);
  assert.equal(updates[1].queueCount,3);
  assert.equal(updates[1].queueIndex,1);
});

test('actual playback reapplies track commands after WebKit source changes', () => {
  const {actions,reportPlayback} = player();
  actions.previoustrack = null;
  actions.nexttrack = null;
  actions.seekforward = () => {};
  reportPlayback(true, true);
  assert.equal(actions.seekforward,null);
  assert.equal(actions.seekbackward,null);
  assert.equal(typeof actions.nexttrack,'function');
  assert.equal(typeof actions.previoustrack,'function');
});

test('native iOS path no longer creates a parallel pause card or reactivates host audio', () => {
  const native = readFileSync(new URL('../src-tauri/src/ios_now_playing.m', import.meta.url), 'utf8');
  const swift = readFileSync(new URL('../src-tauri/ios-pause/PauseController.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(native,/setActive:YES/);
  assert.match(native,/syncTitle:@"" artist:@"" paused:NO/);
  assert.doesNotMatch(native,/syncTitle:s\[/);
  assert.doesNotMatch(swift,/Activity<PausedTrack>\.request/);
  assert.match(swift,/activity\.end\(nil, dismissalPolicy: \.immediate\)/);
});
