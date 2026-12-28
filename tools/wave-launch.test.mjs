import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/wave-screen.js',import.meta.url),'utf8');
const handlers = source.slice(source.indexOf('const launchButton ='),source.indexOf("$('waveStart').onclick"));
function fixture({mobile=true,tracks=['song'],artists=['artist']}={}) {
  const events={}, played=[], messages=[], label={};
  const button={
    addEventListener(type,fn){events[type]=fn;},
    getBoundingClientRect:()=>({left:0,top:0,right:180,bottom:44}),
    querySelector:()=>label,
    setAttribute(name,value){this[name]=value;},
    removeAttribute(name){delete this[name];}
  };
  const S={token:0,wave:tracks};
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const ctx={
    S,systemVolume:mobile,performance,launchIntent:null,$:()=>button,visible:()=>true,
    upcoming:()=>S.wave,keyOf:t=>t,playFrom:(list,index)=>played.push(list[index]),
    wavePlan:()=>({artists:new Set(artists)}),waveRun:null,generateWave:()=>pending,
    toast:text=>messages.push(text),sync:()=>{},putText:(el,text)=>el.textContent=text
  };
  runInNewContext(handlers,ctx);
  const finger={identifier:1,clientX:80,clientY:22};
  const start=()=>events.touchstart({touches:[finger]});
  const end=(clientX=80)=>events.touchend({touches:[],changedTouches:[{...finger,clientX}],cancelable:true,preventDefault(){}});
  return {start,end,events,played,button,S,messages,label,finish};
}

test('mobile wave tap starts without click, a compatibility click does not restart playback',()=>{
  const f=fixture();
  f.start(); f.end();
  assert.deepEqual(f.played,['song']);
  f.button.onclick({detail:1});
  assert.deepEqual(f.played,['song']);
});

test('cancel, multi-touch and scroll do not launch the station',()=>{
  const f=fixture();
  f.start(); f.events.touchcancel(); f.end();
  f.events.touchstart({touches:[{},{}]}); f.end();
  f.start(); f.end(112);
  assert.deepEqual(f.played,[]);
});

test('first available song starts after loading, unless another selection superseded it', async()=>{
  for (const changed of [true,false]) {
    const f=fixture({tracks:[]});
    f.start(); f.end();
    assert.equal(f.button['aria-busy'],'true');
    assert.match(f.label.textContent,/Подбираем/);
    if (changed) f.S.token++;
    f.S.wave.push('ready');
    f.finish();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.played,changed?[]:['ready']);
    assert.equal(f.button['aria-busy'],undefined);
  }
});

test('empty taste and unavailable tracks show feedback and allow a retry',async()=>{
  for (const artists of [[],['artist']]) {
    const f=fixture({tracks:[],artists});
    f.start(); f.end(); f.finish();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.messages.length,1);
    f.S.wave.push('retry');
    f.start(); f.end();
    assert.deepEqual(f.played,['retry']);
  }
});

test('desktop click and assistive activation remain available',()=>{
  for (const mobile of [false,true]) {
    const f=fixture({mobile});
    f.button.onclick({detail:mobile?0:1});
    assert.deepEqual(f.played,['song']);
  }
});
