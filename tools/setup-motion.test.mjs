import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const js=readFileSync(new URL('../src/setup.js',import.meta.url),'utf8');
const start=js.indexOf('  function settleSetupMotion('),end=js.indexOf('  const reduceScrollMotion',start);
assert.ok(start>=0&&end>start);
const settle=runInNewContext(js.slice(start,end)+'\nsettleSetupMotion',{setTimeout,clearTimeout,Promise});
test('a stuck animation releases the wizard lock within its deadline',async()=>{
  let cancelled=0;
  let finished=new Promise(()=>{});
  await settle({finished,cancel(){cancelled++}},25);
  assert.equal(cancelled,1);
});
test('finished animation preserves the normal transition without cancellation',async()=>{
  let cancelled=0;
  await settle({finished:Promise.resolve(),cancel(){cancelled++}},100);
  assert.equal(cancelled,0);
});
test('a cancelled animation settles without hanging on navigation',async()=>{
  let cancelled=0;
  await settle({finished:Promise.reject(Error('cancelled')),cancel(){cancelled++}},100);
  assert.equal(cancelled,0);
});
