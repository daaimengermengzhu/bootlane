'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('../parse.js');

const waits = result => result.commands.filter(c => c.kind === 'waitfor' || c.kind === 'reopen');
const codes = result => result.issues.map(issue => issue.code);

test('build mode reads startup blocks only, in source order, even with other inline files', () => {
  const text = [
    '\uFEFF[virtual=aarch64le,raw] boot = {',
    '  startup-example',
    '  procnto-smp-instr',
    '}',
    '# [+script] abandoned=host.txt',
    '[+script] stage-one = {',
    '    display_msg "Hello #1"',
    '    pci-server -c &  # may return later',
    '    waitfor /dev/pci',
    '}',
    '[perms=0755] helper.sh={',
    '#!/bin/ksh',
    'waitfor /dev/inside-shell',
    '\\}',
    'reopen /dev/ignored',
    '}',
    '[+script] "stage two" = {',
    '    reopen',
    '    [+session] ksh &',
    '}',
    '[type=link] /dev/console = /dev/ser1',
    '/dev/console/child=host-file',
  ].join('\r\n');
  const result = parse(text);
  assert.equal(result.mode, 'build');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.blocks.map(b => [b.name, b.line, b.endLine]), [['stage-one', 6, 10], ['stage two', 17, 20]]);
  assert.deepEqual(result.commands.map(c => [c.line, c.kind]), [[7, 'message'], [8, 'exec'], [9, 'waitfor'], [18, 'reopen'], [19, 'exec']]);
  assert.equal(result.commands[0].args[0], 'Hello #1');
  assert.equal(result.commands[1].raw, '    pci-server -c &  # may return later');
  assert.equal(result.commands[1].background, true);
  assert.equal(result.commands[4].modifiers.session, true);
  assert.deepEqual(waits(result).map(c => [c.path, c.timeoutMs, c.pollMs]), [['/dev/pci', 5000, 100], ['/dev/console', 5000, 100]]);
  assert.deepEqual(result.links, [{ line: 21, alias: '/dev/console', target: '/dev/ser1' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('standalone buildfile attributes persist and per-file overrides stay local', () => {
  const result = parse([
    '[+script]',
    'one={',
    'waitfor /dev/a 2.5',
    '}',
    '[-script] helper={',
    'waitfor /dev/b',
    '}',
    'two={',
    'reopen /dev/c 1',
    '}',
    '[-script type=link]',
    '"/alias with space" = "a path"',
    '[type=file] /bin/demo=demo',
    '/next=../somewhere',
  ].join('\n'));
  assert.deepEqual(result.issues, []);
  assert.deepEqual(waits(result).map(c => [c.line, c.path, c.timeoutMs]), [[3, '/dev/a', 2500], [9, '/dev/c', 1000]]);
  assert.deepEqual(result.links.map(l => [l.alias, l.target]), [['/alias with space', 'a path'], ['/next', '../somewhere']]);
});

test('external lookup obeys local and persistent modifier scope', () => {
  const result = parse([
    '[+external] waitfor /a 1.2 30',
    'waitfor /b .5',
    '[+external cpu=0]',
    'waitfor /c 2 8 &',
    '[-external pri=20r] reopen /d 0',
    'display_msg hi',
    '[-external]',
    'display_msg done',
    '/proc/boot/waitfor /e 1 25',
  ].join('\n'));
  assert.equal(result.mode, 'script');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(waits(result).map(c => [c.external, c.timeoutMs, c.pollMs]), [
    [true, 1200, 30], [false, 500, 100], [true, 2000, 8], [false, 0, 100], [true, 1000, 25],
  ]);
  assert.deepEqual(result.commands[3].modifiers, { external: false, cpu: '0', pri: '20r' });
  assert.equal(result.commands[2].background, true);
  assert.equal(result.commands[4].kind, 'exec');
  assert.equal(result.commands[5].kind, 'message');
  assert.equal(result.commands[5].modifiers.cpu, '0');
});

test('environment assignments and sh -c remain inert, quoted material keeps argv boundaries', () => {
  const result = parse([
    'TERM=qansi',
    'A="x y" B=2 ksh -c "waitfor /dev/x > /dev/null 2>&1" &',
    'display_msg "" " # " "&" "#literal" # comment',
    "run 'space here' hi#there",
    'procmgr_symlink ../../proc/boot/lib.so /usr/lib/lib.so',
    'waitfor /dev/$PORT ' + '$' + '{WAIT}',
  ].join('\n'));
  const [env, sh, message, run, link, wait] = result.commands;
  assert.equal(env.kind, 'env');
  assert.deepEqual(sh.assignments, ['A=x y', 'B=2']);
  assert.deepEqual(sh.args, ['-c', 'waitfor /dev/x > /dev/null 2>&1']);
  assert.equal(sh.background, true);
  assert.deepEqual(message.args, ['', ' # ', '&', '#literal']);
  assert.equal(message.background, false);
  assert.deepEqual(run.args, ['space here', 'hi#there']);
  assert.equal(link.kind, 'symlink');
  assert.deepEqual(link.args, ['../../proc/boot/lib.so', '/usr/lib/lib.so']);
  assert.deepEqual(result.links, []);
  assert.equal(wait.path, '/dev/$PORT');
  assert.equal(wait.timeoutMs, null);
  assert.deepEqual(codes(result), ['DYNAMIC_TIME', 'DYNAMIC_PATH']);
});

test('invalid wait parameters remain visible and never silently turn into a default', () => {
  const result = parse([
    'waitfor', 'waitfor /a 1.23', 'reopen /b -1', 'waitfor /c 4 12',
    '[+external] waitfor /d 1 0', 'waitfor /e 1e2', 'waitfor /f 999999999999999999',
    'procmgr_symlink /a',
  ].join('\n'));
  assert.deepEqual(codes(result), ['MISSING_PATH', 'WAIT_TIME', 'WAIT_TIME', 'WAIT_ARGUMENTS', 'POLL_MS', 'WAIT_TIME', 'WAIT_TIME', 'SYMLINK_ARGUMENTS']);
  assert.deepEqual(waits(result).map(c => c.timeoutMs), [null, null, null, 4000, 1000, null, null]);
  assert.equal(result.commands[3].pollMs, null);
  assert.equal(result.commands[4].pollMs, null);
  assert.ok(result.issues.every((issue, i) => issue.line === i + 1 && issue.severity === 'error'));
});

test('continuations preserve physical line numbers and flag invalid inline joins', () => {
  const result = parse('[+script] entry = \\\n{\n  waitfor /a \\\n  3\n  reopen /dev/x\n}\n[type=link] /alias=\\\n/real');
  assert.deepEqual(codes(result), ['INLINE_CONTINUATION']);
  assert.equal(result.issues[0].line, 3);
  assert.deepEqual(result.links, [{ line: 7, alias: '/alias', target: '/real' }]);
  assert.equal(waits(result)[0].line, 5);
  assert.equal(result.commands.length, 1);
  const fragment = parse('waitfor /dev/x \\\n 2.3\nnext', { mode: 'script' });
  assert.deepEqual(codes(fragment), ['FRAGMENT_CONTINUATION']);
  assert.deepEqual(fragment.commands.map(c => [c.line, c.endLine]), [[1, 2], [3, 3]]);
  assert.equal(fragment.commands[0].timeoutMs, 2300);
  assert.equal(fragment.commands[0].raw, 'waitfor /dev/x \\\n 2.3');
});

test('unread external files and malformed structures produce actionable diagnostics', () => {
  assert.deepEqual(codes(parse('[+include] common.build\n[+script] entry=boot.txt')), ['BUILD_INCLUDE', 'EXTERNAL_SCRIPT']);
  assert.deepEqual(codes(parse('[+script] entry={\nwaitfor /dev/y')), ['OPEN_INLINE']);
  assert.deepEqual(codes(parse('[+script] entry={ waitfor /dev/y }')), ['INLINE_FORMAT']);
  assert.deepEqual(codes(parse('[+script] x=a\n[+script] x=b')), ['EXTERNAL_SCRIPT', 'DUPLICATE_SCRIPT', 'EXTERNAL_SCRIPT']);
  assert.deepEqual(codes(parse('[type=link] /alias')), ['LINK_SYNTAX', 'NO_SCRIPT']);
  assert.deepEqual(codes(parse('foo', { mode: 'build' })), ['NO_SCRIPT']);
  assert.deepEqual(codes(parse('if x\nfi')), ['SHELL_CONTROL', 'SHELL_CONTROL']);
  assert.deepEqual(codes(parse('[cpu=0] [+session] foo\nwaitfor "/bad\nfoo | bar\n[+external')), ['ATTRIBUTE_GROUPS', 'OPEN_QUOTE', 'SHELL_OPERATOR', 'OPEN_ATTRIBUTES']);
});

test('input limits and invalid types are explicit, untrusted modifiers cannot alter object prototypes', () => {
  assert.deepEqual(codes(parse('x'.repeat(1048577))), ['INPUT_LIMIT']);
  assert.deepEqual(codes(parse('x\0y')), ['INPUT_LIMIT']);
  assert.deepEqual(codes(parse('\n'.repeat(30000))), ['LINE_LIMIT']);
  assert.deepEqual(codes(parse('x'.repeat(16385))), ['LINE_LIMIT']);
  assert.deepEqual(codes(parse('x\n'.repeat(8193))), ['RECORD_LIMIT']);
  assert.equal(codes(parse('waitfor\n'.repeat(300))).at(-1), 'ISSUE_LIMIT');
  assert.throws(() => parse(null), TypeError);
  assert.throws(() => parse('', { mode: 'shell' }), TypeError);
  const result = parse('[__proto__=value constructor=bad]\nwaitfor /x');
  assert.deepEqual(result.commands[0].modifiers, {});
  assert.deepEqual(codes(result), ['UNKNOWN_MODIFIER', 'UNKNOWN_MODIFIER']);
});

test('classic browser script exposes the same JSON API without a module loader', () => {
  const vm = require('node:vm');
  const browser = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../parse.js'), 'utf8'), browser);
  const text = 'reopen /dev/example';
  assert.deepEqual(JSON.parse(JSON.stringify(browser.BootParse.parse(text))), parse(text));
});

{
  const samples = process.env.BOOTLANE_BSP_DIR || path.join(__dirname, '..', 'samples');
  for (const [board, count, last, lines] of [
    ['rpi4', 46, 148, [[60, '/dev/pci'], [78, '/dev/io-spi'], [89, '/dev/sd0'], [145, '/dev/ser1']]],
    ['rpi5', 33, 115, [[76, '/dev/sd0'], [112, '/dev/ser10']]],
  ]) {
    test('pinned QNX ' + board + ' BSP keeps entry points separate from shell helpers', () => {
      const file = path.join(samples, board, board + '.build');
      const result = parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(result.issues, []);
      assert.deepEqual(result.blocks.map(b => [b.line, b.endLine]), [[15, last]]);
      assert.equal(result.commands.length, count);
      assert.equal(result.links.length, 101);
      assert.deepEqual(waits(result).map(c => [c.line, c.path]), lines);
      assert.ok(waits(result).every(c => c.timeoutMs === 5000 && c.pollMs === 100));
      if (board === 'rpi5') assert.match(result.commands.find(c => c.line === 75).args[1], /2>&1$/);
    });
  }
}
