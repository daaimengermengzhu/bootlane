#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { analyze } = require('./analysis.js');
const { compare } = require('./stamps.js');
const series = require('./series.js');

const help = `Bootlane | QNX 8.0 startup checks

  node bootlane.cjs check FILE [--mode auto|build|script] [--format text|json|sarif]
      [--fail-on error|warning|never] [--max-budget-ms N]
  node bootlane.cjs compare BEFORE [AFTER] [--from LABEL] [--to LABEL]
      [--max-regression-ms N] [--format text|json]
  node bootlane.cjs repeat BEFORE_DIR AFTER_DIR --from LABEL --to LABEL
      --deadline-ms N [--format text|json]

Use - once to read UTF-8 text from stdin. No files are modified.
Check totals configured foreground wait limits in whole milliseconds.
The default fails on errors. An explicit limit always requires verifiable data.
Compare reads one QNX timestamp log per boot. A positive delta means slower.
Repeat reads 3 to 30 .log files per directory. All after runs must meet the deadline.
Regression limits and deadlines accept up to three decimal places in milliseconds.

Exit 0 passed, 1 failed check or unavailable measurement, 2 usage or input error.
See docs/cli.md for examples.`;

const clean = text => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ');
function displayName(file) {
  if (file === '-') return 'stdin';
  const relative = path.relative(process.cwd(), file);
  if (path.isAbsolute(relative) || relative.startsWith('..' + path.sep)) return path.basename(file);
  return relative.split(path.sep).join('/');
}

function options([command, ...args]) {
  if (!['check', 'compare', 'repeat'].includes(command)) throw new Error('Choose check, compare or repeat.');
  const check = command === 'check';
  const repeated = command === 'repeat';
  const allowed = check ? ['mode', 'fail-on', 'max-budget-ms'] : ['from', 'to', repeated ? 'deadline-ms' : 'max-regression-ms'];
  const values = {}, files = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { files.push(...args.slice(i + 1)); break; }
    if (arg === '-' || !arg.startsWith('-')) { files.push(arg); continue; }
    const key = arg.split('=', 1)[0].slice(2);
    if (!arg.startsWith('--') || (key !== 'format' && !allowed.includes(key))) throw new Error('Unknown option ' + arg);
    if (Object.hasOwn(values, key)) throw new Error('Repeated option --' + key);
    const value = arg.includes('=') ? arg.slice(key.length + 3) : args[++i];
    if (!value?.trim() || (!arg.includes('=') && value.startsWith('--'))) throw new Error('Missing value for --' + key);
    values[key] = value;
  }
  if (repeated && (files.length !== 2 || files.includes('-') || allowed.some(k=>!values[k])))
    throw new Error('Repeat requires two directories, --from, --to and --deadline-ms.');
  if (files.length < 1 || files.length > (check ? 1 : 2)) throw new Error(check ? 'Check accepts one file.' : 'Compare accepts one or two logs.');
  if (files.filter(file => file === '-').length > 1) throw new Error('Use stdin for only one log.');
  const format = values.format || 'text';
  if (!['text', 'json'].includes(format) && !(check && format === 'sarif')) throw new Error('Unsupported --format for ' + command);
  const mode = values.mode || 'auto', failOn = values['fail-on'] || 'error';
  if (!['auto', 'build', 'script'].includes(mode)) throw new Error('Expected --mode auto, build or script.');
  if (!['error', 'warning', 'never'].includes(failOn)) throw new Error('Expected --fail-on error, warning or never.');

  const raw = values[check ? 'max-budget-ms' : repeated ? 'deadline-ms' : 'max-regression-ms'];
  let limit = null;
  if (raw !== undefined) {
    if (!(check ? /^\d+$/ : /^\d+(?:\.\d{1,3})?$/).test(raw)) throw new Error('Invalid millisecond limit. See --help for units.');
    const [whole, fraction = ''] = raw.split('.');
    limit = Number(check ? whole : whole + fraction.padEnd(3, '0'));
    if (!Number.isSafeInteger(limit)) throw new Error('Limit exceeds the safe integer range.');
  }
  return { command, files, mode, format, failOn, limit, from: values.from, to: values.to };
}

async function read(file) {
  const name = displayName(file);
  const input = file === '-' ? process.stdin : fs.createReadStream(file);
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of input) {
      bytes += chunk.length;
      if (bytes > 3 * 1048576 + 3) throw new Error('Too large');
      chunks.push(chunk);
    }
  } catch (error) {
    throw new Error('Cannot read ' + name + ' (' + (error.code || 'input exceeds 3 MiB') + ').');
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { throw new Error('Expected UTF-8 text in ' + name + '.'); }
}

async function captures(dir, load) {
  const names = [];
  let bytes = 0;
  for await (const entry of await fs.promises.opendir(dir)) {
    if (!/\.log$/i.test(entry.name)) continue;
    if (!entry.isFile()) throw new Error('Expected regular .log files only in '+displayName(dir));
    names.push(entry.name);
    if (names.length > 30) throw new Error('At most 30 .log files per directory.');
  }
  const files = [];
  for (const name of names.sort()) {
    const text = await load(path.join(dir,name));
    const size = Buffer.byteLength(text);
    bytes += size;
    if (size>1048576 || bytes>5242880) throw new Error('Limit each capture to 1 MiB and each directory to 5 MiB.');
    files.push({name,text});
  }
  return files;
}

function repeatedReport(report) {
  const {from,to,before,after,deadlineUs,passed}=report;
  const result = [`Bootlane | QNX 8.0 | ${from} -> ${to} | deadline ${deadlineUs/1000} ms`];
  for (const [side,{runs,stats}] of [['Before',before],['After',after]]) {
    result.push(stats ?
      `${side} | n=${runs.length} | median ${stats.medianUs/1000} ms | slowest ${stats.maxUs/1000} ms (${runs[stats.slowest-1].name}) | ${stats.misses} late` :
      side+' | incomplete group');
    for (const r of runs.filter(r=>r.missed)) result.push(`  ${r.name} | ${r.elapsedUs/1000} ms | missed by ${(r.elapsedUs-deadlineUs)/1000} ms`);
  }
  for (const i of report.issues) result.push(`${i.side} ${i.name} L${i.line} ${i.code} ${i.message}`);
  result.push(passed?'PASS':'FAIL');
  return result.map(clean).join('\n');
}

function checkFile(text, { mode, failOn, limit }) {
  const report = analyze(text, { mode });
  const { issues, gates, budgetMs } = report;
  const blocked = issues.some(i => failOn !== 'never' && (i.severity === 'error' || (failOn === 'warning' && i.severity === 'warning')));
  // A known literal path can have a valid cap even if its provider is external.
  // An unresolved alias or missing buildfile fragment cannot pass a numeric gate.
  const suspect = gates.find(g => !g.target || g.timeoutMs == null || g.pollMs == null ||
    g.state === 'ambiguous' || (g.background && !g.external));
  const incomplete = issues.find(i => ['NO_COMMANDS', 'NO_SCRIPT', 'EXTERNAL_SCRIPT', 'BUILD_INCLUDE',
    'DYNAMIC_PATH', 'DYNAMIC_COMMAND', 'UNKNOWN_MODIFIER', 'INLINE_BRACE', 'FRAGMENT_CONTINUATION'].includes(i.code)
    || (i.severity === 'error' && !['EARLY_USE', 'LATE_PROVIDER', 'RESIDENT', 'NOTE'].includes(i.code)));
  const verified = budgetMs !== null && !report.unknownCaps && !suspect && !incomplete;
  let violation;
  if (limit !== null) {
    if (!verified) {
      violation = { code: 'BUDGET_UNKNOWN', line: suspect?.line || incomplete?.line || 1,
        message: 'Cannot verify the configured wait budget. Resolve incomplete input, paths and timeouts first.' };
    } else if (budgetMs > limit) {
      let sum = 0;
      const crossing = gates.find(g => !g.background && (sum += g.timeoutMs) > limit);
      violation = { code: 'BUDGET_EXCEEDED', line: crossing?.line || 1,
        message: `Configured foreground waits total ${budgetMs} ms, above the ${limit} ms limit.` };
    }
  }
  if (violation) issues.push({ ...violation, severity: 'error' });
  return { ...report, budgetMs: verified ? budgetMs : null, budgetVerified: verified, failOn, maxBudgetMs: limit, passed: !blocked && !violation };
}

function compareLogs(before, after, { from, to, limit }) {
  const report = compare(before, after, { from, to });
  const { span, issues } = report;
  const line = report.after.marks.find(m => m.label === report.to)?.line || 1;
  if (limit !== null && span.deltaUs === null) {
    issues.push({ line, code: 'REGRESSION_UNKNOWN', severity: 'error', message: 'A regression limit requires a reliable interval in both logs.' });
  } else if (limit !== null && span.deltaUs > limit) {
    issues.push({ line, code: 'REGRESSION_EXCEEDED', severity: 'error',
      message: `[After] The interval grew by ${span.deltaUs} us, above the ${limit} us limit.` });
  } else if (span.beforeUs === null || (after !== undefined && span.afterUs === null)) {
    issues.push({ line: 1, code: 'SPAN_UNKNOWN', severity: 'error', message: 'Cannot measure the selected interval in every supplied log.' });
  }
  return { ...report, maxRegressionUs: limit, passed: !issues.some(i => i.severity === 'error') };
}

function sarif(report) {
  const uri = report.files[0].split('/').map(encodeURIComponent).join('/');
  const location = startLine => ({ physicalLocation: { artifactLocation: { uri }, region: { startLine } } });
  const rules = [...new Set(report.issues.map(i => i.code))].map(id => ({ id }));
  const results = report.issues.map(i => ({
    ruleId: i.code, level: i.severity === 'info' ? 'note' : i.severity,
    message: { text: i.message }, locations: [location(i.line)],
    ...(i.relatedLine ? { relatedLocations: [{ id: 1, ...location(i.relatedLine) }] } : {})
  }));
  return {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'Bootlane', rules } }, results,
      properties: { passed: report.passed, budgetMs: report.budgetMs, budgetVerified: report.budgetVerified,
        maxBudgetMs: report.maxBudgetMs, failOn: report.failOn } }]
  };
}

function human(report) {
  const { command, files, issues } = report;
  const out = ['Bootlane | QNX 8.0 | ' + command + ' | ' + files.join(' -> ')];
  const ms = value => value == null ? 'unknown' : value + ' ms';
  function elapsed(value) {
    if (value === null) return 'n/a';
    const digits = String(Math.abs(value)).padStart(4, '0');
    return (value < 0 ? '-' : '') + digits.slice(0, -3) + '.' + digits.slice(-3) + ' ms';
  }
  if (command === 'check') {
    out.push(`${report.mode} | ${report.commandCount} commands | ${report.gates.length} path checks`);
    for (const g of report.gates) {
      out.push(`L${g.line}  ${g.kind} ${g.path}  ${ms(g.timeoutMs)}  ${g.state}` + (g.producer ? '  provider L' + g.producer.line : ''));
    }
    out.push('Configured foreground wait budget  ' + (report.budgetVerified ? ms(report.budgetMs) : 'unverified') +
      (report.maxBudgetMs === null ? '' : '  |  limit ' + ms(report.maxBudgetMs)));
    if (report.projectionMs !== null) out.push('Modeled elapsed time under source assumptions  ' + ms(report.projectionMs));
    if (report.move) out.push(`Review L${report.move.line} after L${report.move.after}. ${report.move.message}`);
  } else {
    out.push('Checkpoint | Before | After | Change (after minus before)');
    const row = p => [p.beforeUs, p.afterUs, p.deltaUs].map(elapsed).join(' | ');
    for (const p of report.pairs) out.push(p.label + ' | ' + row(p));
    out.push(`Measured interval  ${report.from ?? "?"} -> ${report.to ?? "?"} | ` + row(report.span));
    if (report.maxRegressionUs !== null) out.push('Allowed increase  ' + elapsed(report.maxRegressionUs));
  }
  for (const i of issues) {
    const file = i.message.startsWith('[After]') ? files[1] : files[0];
    out.push(`${file}:${i.line}  ${i.severity.toUpperCase()} ${i.code}  ${i.message}` + (i.relatedLine ? '  (see L' + i.relatedLine + ')' : ''));
  }
  out.push(report.passed ? 'PASS' : 'FAIL');
  return out.map(clean).join('\n');
}

async function run(args, load = read) {
  if ((args.length === 1 || (args.length === 2 && ['check', 'compare', 'repeat'].includes(args[0]))) &&
      ['--help', '-h'].includes(args.at(-1))) return { status: 0, output: help };
  const opts = options(args);
  if (opts.command==='repeat') {
    const [before,after] = opts.files;
    const report = { command: opts.command, files: opts.files.map(displayName),
      ...series.evaluate(await captures(before,load), await captures(after,load),
        {from:opts.from,to:opts.to,deadlineUs:opts.limit}) };
    return {status:report.passed ? 0 : 1,output:opts.format==='json' ? JSON.stringify(report,null,2) : repeatedReport(report)};
  }
  const first = await load(opts.files[0]);
  const second = opts.files.length === 2 ? await load(opts.files[1]) : undefined;
  const report = { command: opts.command, files: opts.files.map(displayName),
    ...(opts.command === 'check' ? checkFile(first, opts) : compareLogs(first, second, opts)) };
  const output = opts.format === 'text' ? human(report) : JSON.stringify(opts.format === 'sarif' ? sarif(report) : report, null, 2);
  return { status: report.passed ? 0 : 1, output };
}

module.exports = { run };
if (require.main === module) {
  run(process.argv.slice(2)).then(({ status, output }) => {
    process.stdout.write(output + '\n');
    process.exitCode = status;
  }).catch(error => {
    process.stderr.write('Bootlane | ' + clean(error.message) + ' Use --help for usage.\n');
    process.exitCode = 2;
  });
}
