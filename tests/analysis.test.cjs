const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {analyze, applyMove} = require('../analysis.js');
const samples = require('../bench.js');
const codes = r => r.issues.map(v => v.code);
const scan = (s) => analyze(s, {mode:'script'});
const board = n => fs.readFileSync(path.join(__dirname,'..','samples','rpi'+n,'rpi'+n+'.build'),'utf8');

test('direct BSP path checks and recognized launch sites preserve source lines', () => {
  const pi4 = analyze(board(4)), pi5 = analyze(board(5));
  const pairs = r => r.gates.map(g => [g.line,g.producer?.line,g.target]);
  assert.deepEqual(pairs(pi4), [[60,59,'/dev/pci'],[78,77,'/dev/io-spi'],[89,88,'/dev/sd0'],[145,67,'/dev/ser1']]);
  assert.deepEqual(pairs(pi5), [[76,75,'/dev/sd0'],[112,55,'/dev/ser10']]);
  assert.match(pi5.gates[0].producer.reason,/shell/);
  assert.equal(pi4.budgetMs,20000);
  assert.equal(pi5.budgetMs,10000);
  for (const report of [pi4,pi5]) {
    assert.equal(report.projectionMs,null);
    assert.deepEqual(report.issues,[]);
    assert.equal(report.move,null);
    assert.ok(report.gates.every(g=>g.state==='earlier' && g.producer.source==='inferred'));
  }
});

test('an introduced Pi 4 ordering regression is a lead, never a fabricated duration', () => {
  let lines=board(4).split('\n');
  [lines[58],lines[59]]=[lines[59],lines[58]];
  const report=analyze(lines.join('\n'));
  assert.deepEqual(codes(report),['LATE_PROVIDER']);
  assert.equal(report.issues[0].severity,'warning');
  assert.equal(report.issues[0].line,59);
  assert.equal(report.issues[0].relatedLine,60);
  assert.equal(report.gates[0].waitedMs,null);
  assert.equal(report.projectionMs,null);
  assert.equal(report.move,null);
});

test('kiosk finds both the misplaced wait and the consumer it fails to protect', () => {
  const r=analyze(samples.kiosk);
  assert.deepEqual(codes(r),['LATE_PROVIDER','EARLY_USE']);
  assert.equal(r.projectionMs,5510);
  assert.equal(r.budgetMs,6300);
  assert.equal(r.move.after,13);
  assert.equal(r.move.line,9);
  const moved=applyMove(samples.kiosk,r.move);
  const fixed=analyze(moved);
  assert.equal(fixed.projectionMs,610);
  assert.equal(fixed.budgetMs,6300);
  assert.deepEqual(fixed.issues,[]);
  assert.equal(fixed.move,null);
  assert.equal(moved.split('\n')[12].trim(),'waitfor /dev/sd0 5.0');
  assert.deepEqual(moved.split('\n').sort(),samples.kiosk.split('\n').sort());
});

test('overlap moves a wait past explicitly independent work without shortening the limit', () => {
  const r=analyze(samples.overlap);
  assert.equal(r.move.type,'overlap');
  const fixed=analyze(applyMove(samples.overlap,r.move));
  assert.deepEqual([r.projectionMs,fixed.projectionMs],[900,500]);
  assert.equal(fixed.budgetMs,r.budgetMs);
  assert.equal(analyze(samples.overlap.replace('independent ','')).move,null);
});

test('preview preserves CRLF, byte order mark and lack of a trailing newline', () => {
  const src='\uFEFF'+samples.kiosk.replace(/\n/g,'\r\n');
  const next=applyMove(src,analyze(src).move);
  assert.equal(next[0],'\uFEFF');
  assert.equal(next.endsWith('\n'),false);
  assert.equal(next.includes('\r\n'),true);
  assert.equal(next.replaceAll('\r\n','').includes('\n'),false);
  assert.equal(analyze(next).projectionMs,610);
  assert.equal(applyMove('a\r\nb',{line:1,after:2}),'b\r\na');
  assert.throws(()=>applyMove('a\nb',{line:1,after:9}), RangeError);
});

test('internal sleep granularity and external intervals remain distinct',()=>{
  const s='# @bootlane provides=/dev/item ready=101\nreader &\n';
  assert.equal(scan(s+'waitfor /dev/item 1.0').projectionMs,200);
  assert.equal(scan(s+'[+external] waitfor /dev/item 1.0 5').projectionMs,105);
  assert.equal(scan(s+'[+external] waitfor /dev/item 0.1 5').gates[0].state,'timeout');
  assert.equal(scan(s+'waitfor /dev/item 0.2').gates[0].state,'boundary');
  assert.deepEqual(codes(analyze(samples.timeout)),['TIMEOUT','EARLY_USE']);
});

test('time already spent in a foreground command counts toward readiness',()=>{
  const s='# @bootlane provides=/dev/item ready=236 cost=250\nmanager\nwaitfor /dev/item';
  const r=scan(s);
  assert.equal(r.gates[0].waitedMs,0);
  assert.equal(r.projectionMs,250);
  assert.equal(scan('other\n'+s).projectionMs,null);
});

test('process aliases apply at execution and take precedence over image links',()=>{
  const src='[+script] start = {\nwaitfor /log/sd\nprocmgr_symlink /new /log\nwaitfor /log/sd\n}\n[type=link] /log=/old';
  const r=analyze(src);
  assert.deepEqual(r.gates.map(g=>g.target),['/old/sd','/new/sd']);
  assert.deepEqual(r.gates.map(g=>g.trail[0].source),['image','process']);
  const t=scan('procmgr_symlink ../ser1 /dev/terminal/main\nwaitfor /dev/terminal/main');
  assert.equal(t.gates[0].target,'/dev/ser1');
});

test('ambiguous sources, cycles and dynamic paths are never called resolved',()=>{
  assert.ok(codes(scan('procmgr_symlink /a /b\nprocmgr_symlink /b /a\nwaitfor /b')).includes('LINK_CHAIN'));
  assert.equal(scan('procmgr_symlink /a /p\nprocmgr_symlink /b /p\nwaitfor /p').gates[0].state,'ambiguous');
  assert.ok(codes(scan('pci-server &\npci-server &\nwaitfor /dev/pci')).includes('MANY_SOURCES'));
  assert.equal(scan('waitfor $ROOT/log').gates[0].target,null);
  assert.equal(scan('waitfor /dev/ser1 $TIME').unknownCaps,1);
  assert.equal(scan('waitfor /dev/ser1 1.0 5').gates[0].state,'invalid');
});

test('unknown providers stay unknown even when the name is present in an echo',()=>{
  const r=scan('sh -c "echo devb-sdmmc disk name=sd"\nwaitfor /dev/sd0');
  assert.equal(r.gates[0].producer,null);
  assert.equal(r.projectionMs,null);
  assert.equal(analyze(samples.network).gates[0].state,'interface');
});

test('detached checks are excluded and explicitly resident launches stop the projection',()=>{
  const r=scan('[+external] waitfor /dev/foo 2.0 10 &\n# @bootlane resident\nprocess\nreopen');
  assert.equal(r.budgetMs,5000);
  assert.equal(r.stopLine,3);
  assert.deepEqual(r.gates.map(g=>g.state),['detached','unreached']);
  assert.equal(r.projectionMs,null);
});

test('a note is never interpreted as executable code and malformed notes stop suggestions',()=>{
  for(const note of ['ready=x','provides=abc','needs=/x independent','cost=23 cost=3','__proto__=bad','ready=0','resident cost=45']){
    const r=scan('# @bootlane '+note+'\nmanager\nwaitfor /x');
    assert.ok(codes(r).includes('NOTE'),note);
    assert.equal(r.projectionMs,null);
    assert.equal(r.move,null);
  }
  assert.equal(Object.prototype.bad,undefined);
});

test('no move across a script boundary, unknown action, override or opaque include',()=>{
  for (const src of [
    samples.kiosk.replace('waitfor /dev/sd0','[cpu=1] waitfor /dev/sd0'),
    samples.kiosk.replace('    # @bootlane provides=/dev/sd0','    calibrate\n    # @bootlane provides=/dev/sd0'),
    samples.kiosk.replace('    # @bootlane provides=/dev/sd0','}\n[+script] second = {\n    # @bootlane provides=/dev/sd0'),
    '[+include] :shared.build\n'+samples.kiosk
  ]) assert.equal(analyze(src).move,null);
});

test('impossible times, counts and expansion remain bounded',()=>{
  assert.equal(scan('waitfor /foo 9007199254740\nwaitfor /bar 9007199254740').budgetMs,null);
  assert.ok(codes(scan('waitfor /x\n'.repeat(513))).includes('GATE_LIMIT'));
  assert.ok(codes(scan('procmgr_symlink /dest/more /dest\nwaitfor /dest')).includes('LINK_CHAIN'));
  assert.doesNotThrow(()=>JSON.stringify(scan('__proto__ &\nwaitfor /dev/__proto__')));
});

test('sample log excerpts contain only comparable synthetic intervals',()=>{
  const {compare}=require('../stamps.js');
  const {span,issues}=compare(samples.before,samples.after);
  assert.deepEqual(issues,[]);
  assert.deepEqual(span,{beforeUs:5564469,afterUs:652671,deltaUs:-4911798});
});
