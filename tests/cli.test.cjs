'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('../bootlane.cjs');
const bench = require('../bench.js');

const root = path.resolve(__dirname, '..');
function launch(args, input = '') {
  const child = spawnSync(process.execPath, ['bootlane.cjs', ...args], {
    cwd: root, input, encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  assert.ifError(child.error);
  return child;
}

// In-memory captures let the two-file cases use the production option parser,
// policy and formatters without creating or modifying a log on disk.
async function json(args, entries) {
  const { status, output } = await run([...args, '--format', 'json'], name => entries[name]);
  const report = JSON.parse(output);
  assert.equal(report.passed, status === 0);
  return report;
}

test('actual CLI entry point prints help, handles bad inputs, and reserves stdout for reports', () => {
  const help = launch(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--max-regression-ms/);
  for (const failure of [
    launch(['check', 'no-such-input-for-test.build']),
    launch(['compare', '-', '-']),
    launch(['check', '-', '--max-budget-ms', 'NaN']),
    launch(['check', '-'], Buffer.from([0xc3, 0x28])),
  ]) {
    assert.equal(failure.status, 2);
    assert.equal(failure.stdout, '');
    assert.match(failure.stderr, /--help/);
  }
});

test('pinned board files cross the same budget at different source lines', () => {
  const pi4 = launch(['check', 'samples/rpi4/rpi4.build', '--mode', 'build', '--max-budget-ms', '15000']);
  assert.equal(pi4.status, 1);
  assert.match(pi4.stdout, /rpi4\.build:145\s+ERROR BUDGET_EXCEEDED/);
  assert.match(pi4.stdout, /20000 ms/);
  const pi5 = launch(['check', path.join(root, 'samples/rpi5/rpi5.build'), '--max-budget-ms=10000', '--format=json']);
  assert.equal(pi5.status, 0);
  assert.equal(pi5.stderr, '');
  const report = JSON.parse(pi5.stdout);
  assert.deepEqual(report.files, ['samples/rpi5/rpi5.build']);
  assert.equal(report.budgetVerified, true);
  assert.equal(report.budgetMs, 10000);
  assert.equal(report.projectionMs, null);
  assert.equal(report.passed, true);
  assert.ok(!JSON.stringify(report).includes(JSON.stringify(root).slice(1, -1)));
});

test('stdin and severity policies preserve model findings and line numbers', async () => {
  const kiosk = launch(['check', '-', '--format', 'json'], bench.kiosk);
  assert.equal(kiosk.status, 1);
  const report = JSON.parse(kiosk.stdout);
  assert.equal(report.projectionMs, 5510);
  assert.equal(report.budgetMs, 6300);
  assert.equal(report.move.line, 9);
  assert.equal(report.issues.find(i => i.code === 'LATE_PROVIDER').relatedLine, 11);
  for (const [sample, failOn, status] of [
    ['kiosk', 'never', 0], ['network', 'warning', 1], ['network', 'error', 0],
  ]) {
    const result = await run(['check', '-', '--fail-on', failOn], () => bench[sample]);
    assert.equal(result.status, status);
  }
  const strict = await json(['check', '-', '--max-budget-ms', '6299', '--fail-on', 'never'], { '-': bench.kiosk });
  assert.equal(strict.passed, false);
  assert.equal(strict.issues.at(-1).code, 'BUDGET_EXCEEDED');
});

test('an explicit budget never allows unavailable data or ambiguous links through', async () => {
  const args = ['check', '-', '--max-budget-ms', '50000', '--fail-on', 'never'];
  for (const text of [
    '', '[+script] start=other.txt', '[+include] external.build', 'waitfor /dev/x $TIME',
    'waitfor /dev/x 1 4', 'waitfor $PATH', 'waitfor /a &',
    'procmgr_symlink /a /b\nprocmgr_symlink /b /a\nwaitfor /a',
    '[+script] boot={\nreopen /alias\n}\n[type=link] /alias=/a\n[type=link] /alias=/b',
    'waitfor /dev/x\n'.repeat(513), 'x'.repeat(16385),
  ]) {
    const result = await json(args, { '-': text });
    assert.equal(result.passed, false, text.slice(0, 30));
    assert.equal(result.budgetMs, null);
    assert.equal(result.budgetVerified, false);
    assert.equal(result.issues.at(-1).code, 'BUDGET_UNKNOWN');
  }
  const literal = await json(args, { '-': 'waitfor /some/external/path 2.4' });
  assert.equal(literal.passed, true);
  assert.equal(literal.budgetMs, 2400);
  const detached = await json(args, { '-': '[+external] waitfor /dev/x 2.5 25 &' });
  assert.equal(detached.passed, true);
  assert.equal(detached.budgetMs, 0);
});

test('SARIF includes encoded relative URIs and related source locations', async () => {
  const name = 'samples/board #1.build';
  const args = ['check', name, '--format', 'sarif', '--max-budget-ms', '30'];
  const first = await run(args, () => bench.kiosk);
  assert.equal(first.status, 1);
  assert.deepEqual(first, await run(args, () => bench.kiosk));
  const document = JSON.parse(first.output);
  assert.equal(document.version, '2.1.0');
  const [scan] = document.runs;
  assert.equal(scan.tool.driver.name, 'Bootlane');
  assert.equal(scan.properties.passed, false);
  const issue = scan.results.find(r => r.ruleId === 'LATE_PROVIDER');
  assert.equal(issue.level, 'error');
  assert.equal(issue.locations[0].physicalLocation.artifactLocation.uri, 'samples/board%20%231.build');
  assert.equal(issue.locations[0].physicalLocation.region.startLine, 9);
  assert.equal(issue.relatedLocations[0].physicalLocation.region.startLine, 11);
});

test('compare uses signed integer microseconds and includes equality at the limit', async () => {
  const entries = { old: 'TIMESTAMP: (A) at 0 seconds\nTIMESTAMP: (B) at 1 seconds',
    new: 'TIMESTAMP: (A) at 0 seconds\nTIMESTAMP: (B) at 1.000501 seconds' };
  const args = ['compare', 'old', 'new', '--from', 'A', '--to', 'B', '--max-regression-ms'];
  const equal = await json([...args, '0.501'], entries);
  assert.equal(equal.passed, true);
  assert.equal(equal.maxRegressionUs, 501);
  assert.equal(equal.span.deltaUs, 501);
  const regression = await json([...args, '0.5'], entries);
  assert.equal(regression.passed, false);
  assert.equal(regression.issues.at(-1).code, 'REGRESSION_EXCEEDED');
  assert.equal(regression.issues.at(-1).line, 2);
  const faster = await json(['compare', 'new', 'old', '--max-regression-ms', '0'], entries);
  assert.equal(faster.passed, true);
  assert.equal(faster.span.deltaUs, -501);
  const sample = launch(['compare', '-', '--from', 'Console', '--to', 'Input ready'], bench.before);
  assert.equal(sample.status, 0);
  assert.match(sample.stdout, /5459\.660 ms/);
  assert.match(sample.stdout, /n\/a/);
});

test('missing captures, missing anchors and reset counters cannot clear a regression limit', async () => {
  for (const [files, entries] of [
    [['before'], bench], [['before', 'after'], { ...bench, after: '' }],
    [['before', 'after'], { ...bench, after: bench.after + '\n' + bench.after }],
    [['before', 'after', '--from', 'Missing'], bench],
  ]) {
    const report = await json(['compare', ...files, '--max-regression-ms', '9999999'], entries);
    assert.equal(report.passed, false);
    assert.equal(report.span.deltaUs, null);
    assert.equal(report.issues.at(-1).code, 'REGRESSION_UNKNOWN');
  }
  const empty = await json(['compare', 'before', 'after'], { ...bench, after: '   ' });
  assert.equal(empty.passed, false);
  assert.equal(empty.issues.at(-1).code, 'SPAN_UNKNOWN');
});

test('invalid option combinations fail before reading input', async () => {
  for (const args of [
    [], ['check'], ['bogus'], ['check', 'one', 'two'], ['compare', '-', '--format', 'sarif'],
    ['check', '-', '--max-budget-ms', '-2'], ['check', '-', '--max-budget-ms', '2.2'],
    ['check', '-', '--max-budget-ms', '9007199254740992'], ['compare', '-', '--max-regression-ms', '1.2345'],
    ['compare', '-', '--max-regression-ms', '--help'], ['check', '-', '--mode=foo'],
    ['check', '-', '--fail-on=info'], ['compare', '-', '--mode=auto'], ['check', '-', '--format=json', '--format=text'],
  ]) {
    let reads = 0;
    await assert.rejects(run(args, () => { reads++; return ''; }));
    assert.equal(reads, 0);
  }
});
