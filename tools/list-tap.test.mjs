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
function surface() {
  const listeners = new Map(), captures = [];
  return {
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    emit(name, event) {
      for (const fn of listeners.get(name) || []) fn(event);
    },
    setPointerCapture(id) { captures.push(id); },
    getBoundingClientRect() { return {left:0,top:0,right:200,bottom:400}; },
    captures,
  };
}
function fixture() {
  const document = surface(), container = surface(), calls = [];
  const bind = runInNewContext(section('let listTapClick = null;', 'bindListTap(el.list,') + '\nbindListTap', {
    document, performance:{now:()=>1000},
  });
  bind(container, target => target?.track ? () => calls.push(target.track) : null);
  const event = (extra={}) => ({
    pointerId:1, pointerType:'touch', isPrimary:true, button:0, clientX:20,clientY:20,detail:1,
    target:{track:'first'}, preventDefault(){this.prevented=true;},
    stopImmediatePropagation(){this.stopped=true;}, ...extra,
  });
  const start = extra => {
    const e=event(extra); document.emit('pointerdown',e);container.emit('pointerdown',e);
  };
  return {document,container,calls,event,start};
}

test('replacing a tapped child does not lose its action or trigger a synthetic click twice', () => {
  const {container,document,calls,event,start} = fixture();
  start();
  assert.deepEqual(container.captures,[1]);
  container.emit('pointerup',event({target:{track:'replacement'}}));
  assert.deepEqual(calls,['first']);
  const duplicate=event();
  document.emit('click',duplicate);
  assert.ok(duplicate.stopped && duplicate.prevented);
  start({target:{track:'second'}});
  container.emit('pointerup',event());
  assert.deepEqual(calls,['first','second']);
  const keyboard=event({detail:0}); document.emit('click',keyboard);
  assert.equal(keyboard.stopped,undefined);
});

test('scroll, cancellation, multi-touch, mouse and unrelated controls never activate a captured tap', () => {
  const {container,document,calls,event,start} = fixture();
  start(); container.emit('pointermove',event({clientY:75}));
  container.emit('pointerup',event());
  start(); container.emit('pointercancel',event());container.emit('pointerup',event());
  start(); document.emit('pointerdown',event({pointerId:2,isPrimary:false}));container.emit('pointerup',event());
  start({pointerType:'mouse'});container.emit('pointerup',event({pointerType:'mouse'}));
  start({target:{}});container.emit('pointerup',event());
  assert.deepEqual(calls,[]);
});

function selection(overrides={}) {
  const track={title:'Fixture',author:'Test',duration:12}, list=[track,{title:'Next'}], calls=[];
  const ctx={
    S:{track,token:0,failedToken:-1,wave:[],daily:[]},
    audio:{paused:true,currentSrc:'',getAttribute:()=>null},
    pausedByUser:true,restartOnResume:true,
    el:{play:{classList:{contains:()=>false}}},
    keyOf:t=>t.title,isStrictRecommendation:()=>false,
    document:{dispatchEvent:()=>calls.push('open')},Event:class {},
    playFrom:(rows,idx)=>{assert.equal(rows,list);assert.equal(idx,0);calls.push('start');},
    resumePlayback:()=>calls.push('resume'),...overrides,
  };
  const select=runInNewContext(section('function selectTrack(', 'function playFrom(')+'\nselectTrack',ctx);
  select(list,0);
  return calls;
}

test('selecting restored card starts the original playlist rather than only opening the player', () => {
  assert.deepEqual(selection(),['start']);
});
test('selecting a paused loaded song resumes without an unnecessary restart', () => {
  assert.deepEqual(selection({restartOnResume:false,audio:{paused:true,currentSrc:'blob:fixture'}}),['resume','open']);
});
test('selecting a song that is already playing or connecting does not replay it', () => {
  assert.deepEqual(selection({audio:{paused:false}}),['open']);
  assert.deepEqual(selection({pausedByUser:false,restartOnResume:false,el:{play:{classList:{contains:()=>true}}}}),['open']);
});
