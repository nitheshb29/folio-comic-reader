import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFrame } from '../src/reader/frame.ts';
const panels = [0,1,2,3].map(i => ({x:i/4,y:0,width:0.25,height:1}));

test('guided page stays hidden until image and scan finish in either order', () => {
  const last = {uri:'A', panel:panels[3]};
  for (const [loaded,scanning] of [[false,true],[true,true],[false,false]]) {
    for (const prev of [last,null]) {
      assert.equal(resolveFrame(prev,'B',loaded,true,scanning,[],0),prev);
    }
  }
  assert.deepEqual(resolveFrame(last,'B',true,true,false,panels,0),{uri:'B',panel:panels[0]});
});

test('four direct crops, reverse entry, and completed full-page fallback', () => {
  let frame = null;
  for (const i of [0,1,2,3,2,1,0]) {
    frame = resolveFrame(frame,'B',true,true,false,panels,i);
    assert.equal(frame.panel,panels[i]);
  }
  assert.equal(resolveFrame(frame,'A',true,true,false,panels,3).panel,panels[3]);
  assert.equal(resolveFrame(frame,'C',true,true,false,[],0).panel,undefined);
});
