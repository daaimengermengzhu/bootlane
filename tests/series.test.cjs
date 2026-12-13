'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {evaluate,example} = require('../series.js');
const {run} = require('../bootlane.cjs');
const measure = ({before,after},opts={})=>evaluate(before,after,{from:'Start',to:'Ready',deadlineUs:1300000,...opts});

test('a better median cannot hide a late boot',()=>{
  const r=measure(example());
  assert.deepEqual(r.before.stats,{medianUs:1100000,maxUs:1260000,slowest:4,misses:0});
  assert.deepEqual(r.after.stats,{medianUs:700000,maxUs:1580000,slowest:4,misses:1});
  assert.equal(r.after.runs[3].name,'after-04.log');
  assert.ok(r.after.runs[3].missed);
  assert.equal(r.passed,false);
  assert.ok(measure(example(),{deadlineUs:1580000}).passed);
});
test('only candidate lateness fails, changing the anchors recomputes both sides',()=>{
  const {before,after}=example();
  const r=measure({before:after,after:before});
  assert.ok(r.passed);
  assert.equal(r.before.stats.misses,1);
  const partial=measure({before,after},{to:'Storage'});
  assert.ok(partial.passed);
  assert.equal(partial.after.stats.maxUs,442000);
  assert.equal(partial.after.stats.medianUs,196000);
});
test('even samples retain half a microsecond and all original ids',()=>{
  const data=example();
  data.before=[100,102,101,103].map((v,i)=>({name:String(i),text:
    'TIMESTAMP: (Start) at 1 seconds\nTIMESTAMP: (Ready) at 1.'+String(v).padStart(6,'0')+' seconds'}));
  const r=measure(data);
  assert.equal(r.before.stats.medianUs,101.5);
  assert.deepEqual(r.before.runs.map(r=>r.elapsedUs),[100,102,101,103]);
});
test('a bad boot never disappears into valid aggregate statistics',()=>{
  for(const [mutate,code] of [
    [s=>s.replace('Ready','Done'),'ANCHOR_UNAVAILABLE'],
    [s=>s+'\nTIMESTAMP: (Ready) at 2.200 seconds','ANCHOR_UNAVAILABLE'],
    [s=>s.replace('seconds','ticks'),'INVALID_MARK'],
    [s=>s.replace(/at \d+\.\d+ seconds$/,'at 0 seconds'),'COUNTER_REVERSED'],
    [s=>s.replace('\n','\nRebooting\n'),'RESTART'],
    [s=>'','NO_MARKS'],
  ]) {
    const data=example();
    data.before[3].text=mutate(data.before[3].text);
    const r=measure(data,{deadlineUs:9999999});
    assert.equal(r.issues[0].code,code);
    assert.equal(r.issues[0].name,'before-04.log');
    assert.equal(r.before.stats,null);
    assert.equal(r.before.runs[3].missed,null);
    assert.equal(r.passed,false);
  }
});
test('mixed origins, reversed intervals, missing groups and malformed limits',()=>{
  const d=example();
  assert.equal(measure(d,{from:'Ready',to:'Start'}).issues[0].code,'REVERSED_INTERVAL');
  assert.throws(()=>measure(d,{from:'Ready'}),/different/);
  assert.throws(()=>measure(d,{deadlineUs:1.5}),/positive/);
  assert.throws(()=>measure(d,{deadlineUs:0}),/positive/);
  assert.throws(()=>measure({...d,after:Array(31).fill(d.after[0])}),/3 to 30/);
  assert.throws(()=>measure({...d,before:d.before.slice(0,2)}),/3 to 30/);
});
test('repeat CLI requires a deadline and two specific anchors',async()=>{
  const args=['repeat','x','y','--from','Start','--to','Ready'];
  await assert.rejects(run(args),/requires/);
  await assert.rejects(run([...args,'--deadline-ms','0.0001']),/millisecond/);
  await assert.rejects(run([...args,'--deadline-ms','1','--format','sarif']),/Unsupported/);
  await assert.rejects(run([...args,'--deadline-ms','1','--max-regression-ms','5']),/Unknown/);
});
