import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../src/fullscreen-player.css',import.meta.url),'utf8');
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const start=main.indexOf('function shouldDismissPlayer(');
const end=main.indexOf('(function initMobilePlayer()',start);
assert.ok(start>=0&&end>start);
const {shouldDismissPlayer,playerExitDuration}=runInNewContext(main.slice(start,end)+'\n({shouldDismissPlayer,playerExitDuration})',{clamp});
test('short and upward swipes settle; distance scales for landscape and tall phones',()=>{
  assert.equal(shouldDismissPlayer(35,852,.2,30),false);
  assert.equal(shouldDismissPlayer(-80,852,1,20),false);
  assert.equal(shouldDismissPlayer(149,852,.2,200),false);
  assert.equal(shouldDismissPlayer(150,852,.1,200),true);
  assert.equal(shouldDismissPlayer(86,390,.1,200),true);
  assert.equal(shouldDismissPlayer(65,390,.1,200),false);
});
test('only a substantial recent flick dismisses the sheet',()=>{
  assert.equal(shouldDismissPlayer(54,852,2,10),false);
  assert.equal(shouldDismissPlayer(65,852,.8,20),true);
  assert.equal(shouldDismissPlayer(65,852,.8,110),false);
  assert.equal(shouldDismissPlayer(65,852,.3,20),false);
  assert.equal(playerExitDuration(700,0),340);
  assert.equal(playerExitDuration(20,5),180);
});
test('render budget scales across mobile/tablet and desktop without losing animation',()=>{
  const a=main.indexOf('function visualFrameInterval('),b=main.indexOf('function vizTick(',a);
  for(const [efficientRender,active,idle] of [[true,60,20],[false,90,30]]){
    const interval=runInNewContext(main.slice(a,b)+'\nvisualFrameInterval',{efficientRender});
    assert.equal(interval(true),1000/active);
    assert.equal(interval(false),1000/idle);
  }
  assert.doesNotMatch(main,/fullNextCard|syncNextCard|watchNextCard/);
  assert.doesNotMatch(css,/full-next-card|grid-template-areas:[^;]*"next"/);
  assert.match(css,/gesture-sheet\.mob-expanded\.dock-expanded:not\(\.inline-karaoke\)[\s\S]*?touch-action: none/);
});
