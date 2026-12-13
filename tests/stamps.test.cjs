'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, compare } = require('../stamps.js');

function log(...entries) {
  return entries.map(([label, time]) => 'TIMESTAMP: (' + label + ') at ' + time + ' seconds').join('\n');
}
const codes = result => result.issues.map(issue => issue.code);
const unknown = { beforeUs: null, afterUs: null, deltaUs: null };
const before = log(['Start', '0.400000'], ['Storage', '0.565000'], ['Ready', '0.740000']);
const after = log(['Start', '1.100000'], ['Storage', '1.230000'], ['Ready', '1.390000']);

test('serial prefixes, noise, nested label parentheses, and exact decimal conversion', () => {
  const text = '\uFEFFstartup-board\r\n[tty 2] \x1b[32mTIMESTAMP: (A (slot 1)) at 0.000001 seconds\x1b[0m\r' +
    log(['B', '0.29'], ['C', '2'], ['D', '9007199254.740991']);
  const result = parse(text);
  assert.deepEqual(result.marks, [
    { label: 'A (slot 1)', line: 2, us: 1 },
    { label: 'B', line: 3, us: 290000 },
    { label: 'C', line: 4, us: 2000000 },
    { label: 'D', line: 5, us: Number.MAX_SAFE_INTEGER },
  ]);
  assert.deepEqual(codes(result), ['SERIAL_NOISE']);
  assert.equal(result.issues[0].severity, 'info');
  assert.equal(compare(text).span.beforeUs, Number.MAX_SAFE_INTEGER - 1);
});

test('aligns runs to their own first common mark and signs deltas after minus before', () => {
  const result = compare(before, after);
  assert.deepEqual(result.issues, []);
  assert.equal(result.from, 'Start');
  assert.equal(result.to, 'Ready');
  assert.deepEqual(result.pairs, [
    { label: 'Start', beforeUs: 0, afterUs: 0, deltaUs: 0 },
    { label: 'Storage', beforeUs: 165000, afterUs: 130000, deltaUs: -35000 },
    { label: 'Ready', beforeUs: 340000, afterUs: 290000, deltaUs: -50000 },
  ]);
  assert.deepEqual(result.span, { beforeUs: 340000, afterUs: 290000, deltaUs: -50000 });
  assert.equal(compare(after, before).span.deltaUs, 50000);
  assert.deepEqual(result.before, parse(before));
  assert.deepEqual(result.after, parse(after));
});

test('single log, one checkpoint, identical clock readings and selected anchors', () => {
  for (const second of ['', null, undefined, ' \r\n']) {
    const result = compare(before, second, { from: 'Storage' });
    assert.deepEqual(result.span, { ...unknown, beforeUs: 175000 });
    assert.equal(result.to, 'Ready');
    assert.deepEqual(result.pairs[0], { label: 'Start', ...unknown });
    assert.deepEqual(codes(result), ['PRE_START']);
  }
  assert.equal(compare(before, '', { to: 'Storage' }).span.beforeUs, 165000);
  assert.equal(compare(log(['a', '2'], ['b', '2'])).span.beforeUs, 0);
  const single = compare(log(['x', '3']));
  assert.equal(single.from, 'x');
  assert.equal(single.to, null);
  assert.deepEqual(single.span, unknown);
  assert.deepEqual(codes(single), ['NEED_ANCHORS']);
});

test('common anchors exclude duplicate and missing labels, retaining one-sided rows', () => {
  const a = log(['Setup', '0'], ['Start', '1'], ['Probe', '2'], ['Probe', '3'], ['Done', '4']);
  const b = log(['Start', '6'], ['Probe', '7'], ['Extras', '8'], ['Done', '10']);
  const result = compare(a, b);
  assert.equal(result.from, 'Start');
  assert.equal(result.to, 'Done');
  assert.deepEqual(result.span, { beforeUs: 3000000, afterUs: 4000000, deltaUs: 1000000 });
  assert.deepEqual(result.pairs.map(p => p.label), ['Setup', 'Start', 'Probe', 'Done', 'Extras']);
  assert.deepEqual(result.pairs[2], { label: 'Probe', ...unknown, afterUs: 1000000 });
  assert.deepEqual(result.pairs[4], { label: 'Extras', ...unknown, afterUs: 2000000 });
  assert.deepEqual(codes(result), ['DUPLICATE_LABEL', 'MISSING_LABEL', 'PRE_START']);
  assert.equal(result.issues[0].line, 4);
  assert.deepEqual(compare(a, b, { from: 'Probe', to: 'Done' }).span, { ...unknown, afterUs: 3000000 });
  assert.deepEqual(compare(a, b, { from: 'Start', to: 'missing' }).span, unknown);
  assert.deepEqual(compare(a, log(['x', '0'], ['y', '1'])).span, unknown);
});

test('changed checkpoint order picks a forward interval and never creates negative spans', () => {
  const a = log(['a', '0'], ['b', '1'], ['c', '2']);
  const b = log(['b', '1'], ['c', '1.3'], ['a', '4']);
  const automatic = compare(a, b);
  assert.equal(automatic.from, 'b');
  assert.equal(automatic.to, 'c');
  assert.deepEqual(automatic.span, { beforeUs: 1000000, afterUs: 300000, deltaUs: -700000 });
  assert.ok(codes(automatic).includes('ORDER_CHANGED'));
  const selected = compare(a, b, { from: 'a', to: 'b' });
  assert.deepEqual(selected.span, { ...unknown, beforeUs: 1000000 });
  assert.ok(codes(selected).includes('REVERSED_INTERVAL'));
  const same = compare(a, b, { from: 'b', to: 'b' });
  assert.deepEqual(same.span, unknown);
  assert.ok(codes(same).includes('SAME_ANCHOR'));
  assert.deepEqual(compare(a, log(['c', '0'], ['b', '1'], ['a', '2'])).span, unknown);
});

test('counter reversals, repeated starts and explicit reboot boundaries quarantine the affected log', () => {
  for (const [bad, code] of [
    [log(['Start', '1'], ['Storage', '0.9'], ['Ready', '2']), 'COUNTER_REVERSED'],
    [log(['Start', '1'], ['Storage', '2'], ['Start', '3'], ['Ready', '4']), 'REPEATED_START'],
    [log(['IFS SCRIPT START', '1'], ['IFS SCRIPT START', '1.2'], ['Ready', '2']), 'REPEATED_START'],
    [log(['Start', '1']) + '\n--- reboot ---\n' + log(['Ready', '3']), 'RESTART'],
  ]) {
    const result = compare(before, bad, { from: 'Start', to: 'Ready' });
    assert.ok(codes(result).includes(code));
    assert.ok(result.after.marks.length >= 2);
    assert.deepEqual(result.span, { ...unknown, beforeUs: 340000 });
    assert.ok(result.pairs.every(row => row.afterUs === null && row.deltaUs === null));
    assert.deepEqual(compare(bad).span, unknown);
  }
});

test('bad records and excessive precision cannot turn into zero or be silently rounded', () => {
  for (const value of ['-1', '0.0000001', '9007199254.740992', '1e-3', 'NaN', 'Infinity', '1.']) {
    const invalid = log(['bad', value]);
    assert.deepEqual(codes(parse(invalid)), ['INVALID_TIME']);
    assert.deepEqual(compare(before + '\n' + invalid).span, unknown);
  }
  assert.deepEqual(codes(parse(log([' ', '2']))), ['INVALID_MARK']);
  assert.deepEqual(codes(parse('TIMESTAMP: truncated')), ['INVALID_MARK']);
  assert.deepEqual(codes(parse('random chatter')), ['NO_MARKS']);
  assert.deepEqual(compare(before, 'random chatter').span, unknown);
  assert.ok(codes(compare('')).includes('NO_MARKS'));
  assert.deepEqual(parse(''), { marks: [], issues: [] });
});

test('labels are inert and bounded input yields plain serializable results', () => {
  const text = log(['__proto__', '0'], ['<marker>', '1'], ['constructor', '2']);
  const result = compare(text, text);
  assert.equal(result.pairs.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(codes(parse('\0')), ['INPUT_LIMIT']);
  assert.deepEqual(codes(parse('x'.repeat(1048577))), ['INPUT_LIMIT']);
  assert.deepEqual(codes(parse('x'.repeat(16385))), ['LINE_LIMIT']);
  assert.deepEqual(codes(parse('\n'.repeat(30000))), ['LINE_LIMIT']);
  const huge = Array.from({ length: 4097 }, (_, i) => 'TIMESTAMP: (' + i + ') at 1 seconds').join('\n');
  assert.deepEqual(codes(parse(huge)), ['MARK_LIMIT']);
  assert.deepEqual(compare(huge).span, unknown);
  assert.throws(() => parse({}), TypeError);
  assert.throws(() => compare(before, after, { from: 2 }), TypeError);
});

test('classic browser entry point matches CommonJS', () => {
  const browser = {};
  const source = require('node:fs').readFileSync(require.resolve('../stamps.js'), 'utf8');
  require('node:vm').runInNewContext(source, browser);
  assert.deepEqual(JSON.parse(JSON.stringify(browser.BootStamps.compare(before, after))), compare(before, after));
});
