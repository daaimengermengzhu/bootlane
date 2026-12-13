// Read QNX timestamp output as data. No clock alignment across separate boots.
(function () {
  'use strict';

  function issue(issues, line, severity, code, message) {
    if (issues.length < 256) issues.push({ line, severity, code, message });
    else if (issues.length === 256) {
      issues.push({ line, severity: 'error', code: 'ISSUE_LIMIT', message: 'Too many diagnostics to trust this capture.' });
    }
  }

  // Convert decimal text directly. Parsing a floating-point second first can
  // introduce a rounding error even when the source has exactly six decimals.
  function microseconds(value) {
    const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
    if (!match) return null;
    const us = Number(match[1] + (match[2] || '').padEnd(6, '0'));
    return Number.isSafeInteger(us) ? us : null;
  }

  function parse(text) {
    if (typeof text !== 'string') throw new TypeError('Expected a QNX timestamp log as text.');
    const marks = [], issues = [];
    const seen = new Set();
    let noise = 0, firstNoise = 0, restart = 0;
    if (text.length > 1048576 || text.includes('\0')) {
      issue(issues, 1, 'error', 'INPUT_LIMIT', 'Provide a plain-text log up to 1,048,576 characters without NUL bytes.');
      return { marks, issues };
    }

    const lines = text.split(/\r\n?|\n/);
    if (lines.length > 30000) {
      issue(issues, 1, 'error', 'LINE_LIMIT', 'Limit each capture to 30,000 lines.');
      return { marks, issues };
    }
    for (let i = 0; i < lines.length; i++) {
      const line = i + 1;
      if (lines[i].length > 16384) {
        issue(issues, line, 'error', 'LINE_LIMIT', 'A line exceeds 16,384 characters. Split the capture.');
        break;
      }
      const row = lines[i].replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!row) continue;
      const start = row.search(/\bTIMESTAMP:/);
      if (start < 0) {
        if (marks.length && /^(?:[-=*]+\s*)?(?:reboot(?:ing)?|(?:warm|cold) (?:boot|reset)|resetting (?:system|board)|restarting system|boot #?\d+)[\s*.=-]*$/i.test(row)) {
          restart = line;
        }
        noise++;
        if (!firstNoise) firstNoise = line;
        continue;
      }

      const record = row.slice(start);
      const match = /^TIMESTAMP:\s*\((.*)\)\s+at\s+(\S+)\s+seconds$/.exec(record);
      if (!match || !match[1].trim() || /[\x00-\x1f\x7f]/.test(match[1]) || record.indexOf('TIMESTAMP:', 1) >= 0) {
        issue(issues, line, 'error', 'INVALID_MARK', 'Expected a single TIMESTAMP record with a nonempty label and seconds.');
        continue;
      }
      const label = match[1].trim();
      const us = microseconds(match[2]);
      if (us === null) {
        issue(issues, line, 'error', 'INVALID_TIME', 'Use nonnegative seconds with up to six fractional digits, within the safe integer microsecond range.');
        continue;
      }
      if (marks.length === 4096) {
        issue(issues, line, 'error', 'MARK_LIMIT', 'More than 4,096 marks in the capture. Split the log.');
        break;
      }
      if (restart) {
        issue(issues, restart, 'error', 'RESTART', 'A restart separator appears between marks. Provide one boot per capture.');
        restart = 0;
      }
      const previous = marks.at(-1);
      if (previous && us < previous.us) {
        issue(issues, line, 'error', 'COUNTER_REVERSED', 'Time moved backwards. Check for reordered output, a reset or multiple boots.');
      }
      if (seen.has(label)) {
        if (label === 'IFS SCRIPT START' || (marks[0].label === label && previous.label !== label)) {
          issue(issues, line, 'error', 'REPEATED_START', 'A start marker occurred again. Isolate one boot before measuring.');
        } else {
          issue(issues, line, 'warning', 'DUPLICATE_LABEL', 'This label occurs more than once. Give each checkpoint a unique name.');
        }
      }
      seen.add(label);
      marks.push({ label, line, us });
    }
    if (!marks.length && noise) issue(issues, firstNoise, 'error', 'NO_MARKS', 'No QNX timestamp records found.');
    else if (noise) issue(issues, firstNoise, 'info', 'SERIAL_NOISE', 'Ignored ' + noise + ' non-timestamp ' + (noise === 1 ? 'line.' : 'lines.'));
    return { marks, issues };
  }

  function compare(beforeText, afterText = '', { from, to } = {}) {
    if ([from, to].some(label => label != null && typeof label !== 'string')) {
      throw new TypeError('Use label strings for the start and end checkpoints.');
    }
    const before = parse(beforeText), after = parse(afterText ?? '');
    const hasAfter = Boolean(after.marks.length || after.issues.length);
    const issues = [];
    if (!before.marks.length && !before.issues.length) {
      issue(issues, 1, 'error', 'NO_MARKS', 'Provide the first capture.');
    }

    // Keep duplicate labels in the table once, but discard their association
    // with any specific occurrence. Never sort a capture to hide counter resets.
    function index(log, side) {
      const labels = new Map();
      const reliable = !log.issues.some(item => item.severity === 'error');
      for (const { line, severity, code, message } of log.issues) {
        issues.push({ line, severity, code, message: '[' + side + '] ' + message });
      }
      for (const mark of log.marks) {
        labels.set(mark.label, reliable && !labels.has(mark.label) ? mark : null);
      }
      return labels;
    }
    const a = index(before, 'Before'), b = index(after, 'After');
    const labels = new Set([...a.keys(), ...b.keys()]);
    const common = [...a.keys()].filter(label => a.get(label) && (!hasAfter || b.get(label)));
    if (hasAfter) {
      const missing = [...labels].filter(label => !a.has(label) || !b.has(label)).length;
      if (missing) issue(issues, 1, 'warning', 'MISSING_LABEL', 'Unmatched labels (' + missing + ') have no delta.');
      const changed = common.find((label, i) => i && b.get(label).line < b.get(common[i - 1]).line);
      if (changed) issue(issues, b.get(changed).line, 'warning', 'ORDER_CHANGED', '[After] Checkpoint order changed. Compare each mark relative to the same start.');
    }

    // Pick an ordered interval in both captures. If an anchor is supplied,
    // constrain only the other endpoint. Never replace an explicit selection.
    function ordered(start, end) {
      return a.get(start)?.line < a.get(end)?.line && (!hasAfter || b.get(start)?.line < b.get(end)?.line);
    }
    if (!from && !to && hasAfter) {
      // Find the earliest viable start even when one former early marker
      // moved to the end. Track the latest possible successor in one pass.
      let latest = 0;
      for (let i = common.length - 1; i >= 0; i--) {
        const position = b.get(common[i]).line;
        if (position < latest) from = common[i];
        latest = Math.max(latest, position);
      }
    }
    from = from || common.find(label => !to || ordered(label, to)) || null;
    to = to || common.reverse().find(label => ordered(from, label)) || null;
    if (!from || !to) {
      issue(issues, 1, 'warning', 'NEED_ANCHORS', 'Select two unique checkpoints appearing in the same order in every capture.');
    } else if (from === to) {
      issue(issues, 1, 'error', 'SAME_ANCHOR', 'Choose distinct start and end labels.');
    }

    function elapsed(index, side) {
      const origin = index.get(from), end = index.get(to);
      if ((from && !origin) || (to && !end)) {
        issue(issues, 1, 'warning', 'ANCHOR_UNAVAILABLE', '[' + side + '] A selected anchor is missing or ambiguous.');
      }
      if (origin && end && end.line < origin.line) {
        issue(issues, end.line, 'warning', 'REVERSED_INTERVAL', '[' + side + '] The end occurs before the start.');
      }
      if (origin && origin.line > 1 && [...index.values()].some(mark => mark && mark.line < origin.line)) {
        issue(issues, origin.line, 'info', 'PRE_START', '[' + side + '] Marks before the selected start have no elapsed time.');
      }
      return label => {
        const mark = index.get(label);
        return origin && mark && mark.line >= origin.line ? mark.us - origin.us : null;
      };
    }
    const beforeElapsed = elapsed(a, 'Before');
    const afterElapsed = hasAfter ? elapsed(b, 'After') : () => null;
    function interval(label) {
      const beforeUs = beforeElapsed(label), afterUs = afterElapsed(label);
      const deltaUs = beforeUs === null || afterUs === null ? null : afterUs - beforeUs;
      return { beforeUs, afterUs, deltaUs };
    }
    const pairs = [...labels].map(label => ({ label, ...interval(label) }));
    const span = interval(from !== to ? to : null);
    return { before, after, pairs, from, to, span, issues };
  }

  const api = { parse, compare };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.BootStamps = api;
})();
