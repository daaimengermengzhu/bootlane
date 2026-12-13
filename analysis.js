// QNX SDP 8.0 startup order and explicitly parameterized what-if analysis.
(function () {
  'use strict';
  const parser = typeof module !== 'undefined' && module.exports ? require('./parse.js') : globalThis.BootParse;
  const supportedPath = p => typeof p === 'string' && p.startsWith('/') && p.length <= 1024 && !/[$\x00-\x1f]/.test(p);
  const join = (left, right) => (right.startsWith('/') ? right : left + '/' + right);
  const base = path => path.slice(0, path.lastIndexOf('/') + 1);
  const bare = path => path.slice(path.lastIndexOf('/') + 1);

  function normalize(path) {
    const parts = [];
    for (const part of path.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return '/' + parts.join('/');
  }

  // Bootlane notes are a host-side convention. They only apply to the immediately
  // following launch. The procmgr never receives a new command or an argument.
  function noteFor(prev, cmd, warn) {
    const match = /^\s*#\s*@bootlane\s+(.+?)\s*$/.exec(prev || '');
    if (!match) return null;
    const result = {};
    const bad = () => {
      warn('NOTE', 'error', cmd.line - 1, 'Check the note above this launch. Use a single absolute path per field and whole milliseconds.');
      return null;
    };
    if (cmd.kind !== 'exec') return bad();
    for (const item of match[1].split(/\s+/)) {
      const [key, value, extra] = item.split('=');
      if (extra !== undefined || Object.hasOwn(result, key)) return bad();
      if (key === 'provides' || key === 'needs') {
        if (!supportedPath(value)) return bad();
        result[key] = normalize(value);
      } else if (key === 'ready' || key === 'cost') {
        if (!/^[0-9]{1,7}$/.test(value) || Number(value) > 3600000) return bad();
        result[key] = Number(value);
      } else if ((key === 'independent' || key === 'resident') && value === undefined) {
        result[key] = true;
      } else return bad();
    }
    if (result.ready != null && !result.provides) return bad();
    if (result.independent && (result.needs || result.resident || result.provides || result.cost == null)) return bad();
    if (result.cost != null && (cmd.background || result.resident)) return bad();
    return result;
  }

  // Infer *candidate* resource paths from specific BSP conventions. Never infer
  // completion times or guarantee a driver successfully registered a pathname.
  function guess(cmd) {
    let exe = bare(cmd.name), args = cmd.args;
    const viaShell = ['sh', 'ksh'].includes(exe) && args[0] === '-c';
    if (viaShell) {
      if (!args[1] || /[;&|$`]/.test(args[1].split('>')[0])) return null;
      const words = args[1].trim().split(/\s+/);
      exe = bare(words.shift());
      args = words;
    }
    let path, reason;
    if (exe === 'pci-server') {
      path = '/dev/pci';
      reason = 'PCI server name in the board script';
    } else if (exe === 'spi-bcm2711') {
      path = '/dev/io-spi';
      reason = 'BCM2711 SPI manager convention';
    } else if (/^devc-ser[a-z0-9_-]+$/i.test(exe)) {
      const option = args.find(x => /^-u\d{1,4}$/.test(x));
      if (!option) return null;
      path = '/dev/ser' + Number(option.slice(2));
      reason = 'Serial driver unit ' + option;
    } else if (/^devb-sdmmc(?:-|$)/.test(exe)) {
      const disk = args.indexOf('disk');
      if (disk < 0 || !/^name=sd(?:,|$)/.test(args[disk + 1])) return null;
      path = '/dev/sd0';
      reason = 'First disk inferred from disk name=sd';
    } else if (exe === 'pipe') {
      path = '/dev/pipe';
      reason = 'Pipe manager convention';
    } else if (exe === 'slogger2') {
      path = '/dev/slog2';
      reason = 'Logging manager convention';
    } else return null;
    return { path, name: exe, source: 'inferred', line: cmd.line, reason: reason + (viaShell ? ' inside a shell string' : '') };
  }

  // Use process-manager links only after creation. Every step consumes at
  // most 1 KiB. A repeated alias or long expansion stops the proof.
  function resolve(path, dynamic, image) {
    const trail = [];
    if (!supportedPath(path)) return { target: null, trail, problem: 'unresolved' };
    if (path.split('/').includes('..')) return { target: null, trail, problem: 'unresolved' };
    let target = normalize(path);
    const visited = new Set();
    while (trail.length < 24 && target.length <= 1024) {
      let prefix = target, link;
      while (prefix) {
        link = dynamic.get(prefix) || image.get(prefix);
        if (link || prefix === '/') break;
        prefix = base(prefix).replace(/\/$/, '') || '/';
      }
      if (!link) return { target, trail };
      if (link.ambiguous) return { target: null, trail, problem: 'duplicate-link' };
      if (visited.has(prefix)) return { target: null, trail, problem: 'loop' };
      visited.add(prefix);
      trail.push(link);
      if (!link.target || link.target.includes('$')) return { target: null, trail, problem: 'unresolved' };
      target = normalize(join(base(prefix), link.target) + '/' + target.slice(prefix.length));
    }
    return { target: null, trail, problem: 'depth' };
  }

  function register(map, entry) {
    if (!supportedPath(entry.alias)) return;
    const alias = normalize(entry.alias);
    const old = map.get(alias);
    map.set(alias, { ...entry, alias, ambiguous: Boolean(old && (old.ambiguous || old.target !== entry.target)) });
  }

  function orderHint(commands, gate, launches, report, allNotes) {
    if (gate.kind !== 'waitfor' || gate.external || gate.background || gate.target !== gate.path ||
        gate.timeoutMs == null || gate.timeoutMs <= 0 || gate.pollMs == null ||
        !gate.producer || gate.producer.source !== 'declared' || !gate.producer.readyMs ||
        gate.producer.readyMs > gate.timeoutMs || report.blocks.filter(b => b.script).length > 1) return null;
    const i = gate.index;
    const current = commands[i];
    if (current.line !== current.endLine || current.assignments || Object.keys(current.modifiers).length) return null;
    const forward = gate.producer.line > current.line;
    let j = i + 1;
    if (forward) {
      // Only move across the adjacent, explicitly annotated launch. Never
      // cross a directive, another gate, a required path, or a script boundary.
      if (commands[j]?.line !== gate.producer.line || !commands[j].background ||
          !launches.has(j) || allNotes.get(j)?.needs || commands[j].line !== commands[i].line + 2) return null;
      j++;
    }
    while (allNotes.get(j)?.independent && commands[j]?.line === commands[j - 1].endLine + 2) j++;
    if (j === i + 1 || commands[j - 1].endLine !== commands[j - 1].line) return null;
    if (commands[j - 1].line - current.line > 128) return null;
    return { line: current.line, after: commands[j - 1].line, type: forward ? 'order' : 'overlap',
      message: forward ? 'Start the provider first, then check the path before its first consumer.' :
        'Move this check past the work marked independent. It can run while the device starts.' };
  }

  function applyMove(text, move) {
    const body = text.replace(/^\uFEFF/, '');
    const lines = body.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g);
    if (!move || !Number.isInteger(move.line) || !Number.isInteger(move.after) ||
        move.line < 1 || move.after <= move.line || move.after >= lines.length) throw new RangeError('Invalid move.');
    const eol = v => v.match(/(?:\r\n|\n|\r)$/)?.[0] || '';
    const line = lines[move.line - 1], end = lines[move.after - 1];
    if (!eol(line) || !end) throw new RangeError('Empty line range.');
    if (!eol(end)) {
      lines[move.after - 1] = end + eol(line);
      lines[move.line - 1] = line.slice(0, -eol(line).length);
    }
    lines.splice(move.after - 1, 0, lines.splice(move.line - 1, 1)[0]);
    return (text.startsWith('\uFEFF') ? '\uFEFF' : '') + lines.join('');
  }

  const routeLabel = path => path.length > 96 ? path.slice(0, 93) + '…' : path;

  function analyze(text, opts = {}) {
    const parsed = parser.parse(text, opts);
    const { commands, blocks, links } = parsed;
    const issues = [...parsed.issues];
    const lines = text.length <= 1048576 ? text.replace(/^\uFEFF/, '').split(/\r\n?|\n/) : [];
    const gates = [], events = [], launches = new Map(), notes = new Map();
    const sources = new Map(), image = new Map(), dynamic = new Map();
    const report = { mode: parsed.mode, blocks, commandCount: commands.length, imageLinkCount: links.length,
      notes: 0, budgetMs: 0, unknownCaps: 0, projectionMs: null, stopLine: null, gates, issues, events, move: null };

    function warn(code, severity, line, message, relatedLine) {
      if (issues.length < 512) issues.push({ code, severity, line, message, ...(relatedLine ? {relatedLine} : {}) });
      else if (issues.length === 512) issues.push({ code: 'ISSUE_LIMIT', severity: 'error', line, message: 'Further findings omitted.' });
    }
    if (!commands.length && !issues.length) warn('NO_COMMANDS', 'warning', 1, 'No executable script lines. Check the input mode.');
    // A path-expansion and timeline bound also caps JSON/DOM growth for pasted data.
    const gateCount = commands.reduce((n, c) => n + (c.kind === 'waitfor' || c.kind === 'reopen'), 0);
    if (gateCount > 512) {
      warn('GATE_LIMIT', 'error', 1, 'Select a section with at most 512 path checks.');
      report.budgetMs = null;
      return report;
    }
    for (const l of links) register(image, { ...l, source: 'image' });
    for (const [i, cmd] of commands.entries()) {
      const note = noteFor(lines[cmd.line - 2], cmd, warn);
      if (note) notes.set(i, note);
      if (cmd.kind !== 'exec') continue;
      const launch = note?.provides
        ? { path: note.provides, line: cmd.line, name: bare(cmd.name), source: 'declared',
            readyMs: note.ready ?? null, reason: 'Source note on L' + (cmd.line - 1) }
        : guess(cmd);
      if (!launch) continue;
      launches.set(i, launch);
      if (!sources.has(launch.path)) sources.set(launch.path, []);
      sources.get(launch.path).push(launch);
    }
    report.notes = notes.size;
    let time = 0, known = true, cutoff = false;
    let sourceWork = 0;
    function resolveLocal(path) {
      const result = resolve(path, dynamic, image);
      sourceWork += result.trail.reduce((sum, l) => sum + l.target.length + l.alias.length, 0);
      if (sourceWork > 1048576) {
        if (!cutoff) warn('ALIAS_LIMIT', 'error', 1, 'Alias expansion exceeds the analysis limit.');
        cutoff = true;
        return { target: null, trail: [], problem: 'depth' };
      }
      return result;
    }
    function pick(target) {
      const all = sources.get(target) || [];
      return all.length === 1 ? all[0] : null;
    }
    const candidates = [];
    for (const [i, cmd] of commands.entries()) {
      const { kind, line } = cmd;
      const note = notes.get(i);
      const stopped = report.stopLine != null;
      const startMs = known ? time : null;
      const launch = launches.get(i);
      if (kind === 'symlink' && cmd.args.length === 2 && !stopped) {
        register(dynamic, { source: 'process', line, target: cmd.args[0], alias: cmd.args[1] });
      } else if (kind === 'exec') {
        if (note?.needs && !stopped) {
          const { target } = resolveLocal(note.needs);
          const source = pick(target);
          const label = routeLabel(note.needs);
          if (!source || source.line >= line) {
            warn('NEED_UNKNOWN', 'warning', line, `No unique earlier launch for ${label}. Check external providers.`);
          } else if (known && source.atMs != null && time < source.atMs) {
            warn('EARLY_USE', 'error', line, `${label} is still ${source.atMs - time} ms away at this launch under the stated assumptions.`, source.line);
          } else if (!known || source.atMs == null) {
            warn('NEED_UNKNOWN', 'info', line, `Readiness of ${label} cannot be timed. Check the board log.`, source.line);
          }
        }
        if (launch) launch.atMs = known && launch.readyMs != null ? time + launch.readyMs : null;
        if (note?.resident && !cmd.background && !stopped) {
          report.stopLine = line;
          known = false;
          warn('RESIDENT', 'error', line, 'A declared non-returning process is in the foreground. Later lines may never execute.');
        } else if (!cmd.background) {
          if (note?.cost == null) known = false;
          else time += note.cost;
        }
        events.push({ line, kind, name: cmd.name, background: cmd.background, startMs,
          endMs: known ? time : null, ...(launch ? { path: launch.path, atMs: launch.atMs } : {}) });
      } else if (kind === 'waitfor' || kind === 'reopen') {
        const link = resolveLocal(cmd.path);
        const { target, trail } = link;
        const producer = pick(target);
        const cap = cmd.timeoutMs;
        const path = routeLabel(cmd.path);
        const name = kind + ' ' + path;
        const gate = { index: i, line, kind, path: cmd.path, external: cmd.external, target, trail,
          background: cmd.background, timeoutMs: cap, pollMs: cmd.pollMs, producer, startMs,
          waitedMs: null, state: 'review', detail: '', severity: 'info' };
        const flag = (state, severity, explanation, code) => {
          gate.state = state;
          gate.detail = explanation;
          gate.severity = severity;
          if (code) warn(code, severity, line, explanation, producer?.line);
        };
        gates.push(gate);
        if (!cmd.background) {
          if (cap == null || cmd.pollMs == null) report.unknownCaps++;
          else if (report.budgetMs !== null) {
            if (Number.isSafeInteger(report.budgetMs + cap)) report.budgetMs += cap;
            else {
              report.budgetMs = null;
              warn('CAP_SUM', 'error', line, 'The sum of the configured limits exceeds exact integer range.');
            }
          }
        }
        if (stopped) {
          flag('unreached', 'warning', `The resident process on L${report.stopLine} can keep this line from running.`);
        } else if (cmd.background) {
          flag('detached', 'warning', cmd.external ? 'A background check cannot hold the next line.' :
            'Remove & from this internal command or verify its behavior separately.', 'DETACHED');
          if (!cmd.external) known = false;
        } else if (cap == null || cmd.pollMs == null || !cmd.path) {
          flag('invalid', 'warning', 'Cannot model this duration or path. Inspect the syntax finding.');
        } else if (link.problem === 'loop' || link.problem === 'depth') {
          flag('loop', 'error', 'The link chain repeats or exceeds the expansion limit. Inspect the aliases before timing it.', 'LINK_CHAIN');
        } else if (link.problem === 'duplicate-link') {
          flag('ambiguous', 'warning', 'Conflicting link declarations make this path ambiguous.', 'LINK_AMBIGUOUS');
        } else if (!target) {
          flag('unknown', 'warning', 'Use a literal absolute path to trace a producer. Check variables and relative paths on the target.', 'PATH_UNKNOWN');
        } else if ((sources.get(target)?.length ?? 0) > 1) {
          flag('ambiguous', 'warning', 'More than one launch claims this path. Verify which instance creates it.', 'MANY_SOURCES');
        } else if (!producer && /^\/dev\/(?:en|em|igc|genet|wm|re|eth)\d+$/.test(target)) {
          flag('interface', 'warning', 'If this names a network interface, use if_up -p ' + bare(target) +
            ' for presence or if_up ' + bare(target) + ' for configuration. A network interface need not have a /dev entry.', 'INTERFACE');
        } else if (!producer) {
          flag('unknown', 'info', 'No single launch was identified. This path may exist at boot or come from another script. Verify its source.', 'UNRESOLVED');
        } else if (producer.line > line) {
          const declared = producer.source === 'declared';
          flag('forward', declared ? 'error' : 'warning',
            `${declared ? 'Declared' : 'Likely'} provider ${routeLabel(producer.name)} starts on L${producer.line}, after the check on L${line}. Another provider could change this outcome.`, 'LATE_PROVIDER');
          if (declared && known) gate.waitedMs = cap;
        } else if (known && producer.atMs != null) {
          const gap = Math.max(0, producer.atMs - time);
          const sampled = Math.ceil(gap / cmd.pollMs) * cmd.pollMs;
          gate.waitedMs = Math.min(sampled, cap);
          if (gap > cap) {
            flag('timeout', 'warning', `The source note puts this path ${gap - cap} ms beyond the limit. A timeout leaves readiness unconfirmed.`, 'TIMEOUT');
          } else if (sampled >= cap && gap > 0) {
            flag('boundary', 'warning', 'The next poll meets or crosses the limit. Check scheduling and timeout behavior on target.', 'POLL_EDGE');
          } else {
            flag('modeled', 'info', `The first modeled poll with this path present is ${sampled} ms after the check begins.`);
          }
        } else {
          flag('earlier', 'info', `${producer.source === 'declared' ? 'Declared' : 'Possible'} producer on L${producer.line}. Launch order alone cannot establish readiness.`);
        }
        if (!cmd.background) {
          if (gate.waitedMs == null || !Number.isSafeInteger(time + gate.waitedMs)) known = false;
          else time += gate.waitedMs;
        }
        events.push({ kind, name, line, startMs, endMs: known ? time : null });
        if (['forward', 'modeled'].includes(gate.state) && gate.waitedMs > 0) candidates.push(gate);
      }
    }
    if (known && report.notes && !parsed.issues.some(v => v.severity === 'error') && !issues.some(v => v.code === 'NOTE')) {
      report.projectionMs = time;
    }
    if (!parsed.issues.length && !report.stopLine && !cutoff && !issues.some(v => v.code === 'NOTE')) {
      for (const gate of candidates.sort((a,b) => (a.state !== 'forward') - (b.state !== 'forward'))) {
        const move = orderHint(commands, gate, launches, report, notes);
        if (move) { report.move = move; break; }
      }
    }
    issues.sort((a,b) => a.line - b.line);
    return report;
  }

  const api = { analyze, applyMove };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.BootAnalysis = api;
})();
