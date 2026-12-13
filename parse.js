// Static reader for the boot-script subset of QNX SDP 8.0 mkifs buildfiles.
(function () {
  'use strict';

  const modifierNames = new Set(['argv0', 'cpu', 'critical', 'external', 'pri', 'session']);
  const buildNames = new Set(['script', 'type', 'include', 'optional', 'prefix', 'mount', 'virtual', 'physical']);
  const continuation = /(?:^|[^\\])(?:\\\\)*\\$/;

  function looksLikeBuild(line) {
    const s = line.trimStart();
    if (!s || s[0] === '#') return false;
    if (s[0] === '[') {
      const end = s.indexOf(']');
      const head = s.slice(1, end < 0 ? undefined : end);
      if (/(?:^|\s)\??(?:[+-](?:script|include|optional|keeplinked|compress)|(?:virtual|physical|type|image|uid|gid|perms|prefix|mount|search)=[^\s]*)(?:\s|$)/.test(head)) return true;
    }
    return /^(?:\[[^\]]*\]\s*)?(?:"[^"]+"|[^=\s]+)\s*=\s*\{/.test(s)
      || /^\/[^=\s]+\s*=/.test(s);
  }

  // Scan once. Quoted operators belong to the argument, including sh -c payloads.
  function tokenize(source, context, report) {
    const words = [];
    let word = '', quote = '', started = false, background = false, sawEquals = false;
    function finish() {
      if (started) words.push(word);
      word = '';
      started = false;
    }
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (c === '\\' && i + 1 < source.length) {
        const next = source[i + 1];
        if (context === 'script' || '\\"$]'.includes(next)) {
          word += next;
          started = true;
          i++;
          continue;
        }
      }
      if (quote) {
        if (c === quote) quote = '';
        else word += c;
      } else if (c === '"' || (c === "'" && context === 'script')) {
        quote = c;
        started = true;
      } else if (/\s/.test(c)) {
        finish();
      } else if (c === '#' && !started && context !== 'attrs') {
        break;
      } else if (context === 'build' && c === '=' && !sawEquals) {
        finish();
        words.push('=');
        sawEquals = true;
      } else if (context === 'script' && c === '&' && /^\s*(?:#.*)?$/.test(source.slice(i + 1))) {
        finish();
        background = true;
        break;
      } else if (context === 'script' && '|<>&;'.includes(c)) {
        report('SHELL_OPERATOR', 'error', 'Unsupported top-level shell operator. Check the command or use a separate shell script.');
        return null;
      } else {
        word += c;
        started = true;
      }
    }
    if (quote) {
      report('OPEN_QUOTE', 'error', 'Unclosed quote. This line was skipped.');
      return null;
    }
    finish();
    return { words, background };
  }

  // A single bracketed group modifies either this line or the defaults below it.
  function readPrefix(source, defaults, script, report) {
    const attrs = { ...defaults };
    let rest = source.trimStart();
    if (rest.startsWith('[')) {
      let quoted = false, end = 1;
      for (; end < rest.length; end++) {
        if (rest[end] === '\\') end++;
        else if (rest[end] === '"') quoted = !quoted;
        else if (rest[end] === ']' && !quoted) break;
      }
      if (end >= rest.length) {
        report('OPEN_ATTRIBUTES', 'error', 'Unclosed attribute or modifier group.');
        return null;
      }
      const group = tokenize(rest.slice(1, end), 'attrs', report);
      if (!group) return null;
      for (const token of group.words) {
        const match = /^(\??)(?:([+-])([\w-]+)|([\w-]+)=(.*))$/.exec(token);
        if (!match) {
          report('ATTRIBUTE_SYNTAX', 'error', 'Expected +flag, -flag, or key=value in brackets.');
          continue;
        }
        const [, conditional, flag, booleanName, valueName, value] = match;
        const key = booleanName || valueName;
        if (!(script ? modifierNames : buildNames).has(key)) {
          if (script) report('UNKNOWN_MODIFIER', 'warning', 'Unrecognized script modifier was ignored.');
          continue;
        }
        const isFlag = script ? ['session', 'critical', 'external'].includes(key)
          : ['script', 'include', 'optional'].includes(key);
        if (isFlag !== Boolean(flag) || (script && value && value.length > 256)) {
          report('ATTRIBUTE_VALUE', 'error', 'Invalid flag or unsupported attribute value.');
          continue;
        }
        if (!conditional || !Object.hasOwn(attrs, key)) attrs[key] = flag ? flag === '+' : value;
      }
      rest = rest.slice(end + 1).trimStart();
      if (rest.startsWith('[')) {
        report('ATTRIBUTE_GROUPS', 'error', 'Combine attributes in one set of brackets.');
        return null;
      }
    }
    return { attrs, rest };
  }

  function duration(value, poll, report) {
    if (value === undefined) return poll ? 100 : 5000;
    if (value.includes('$')) {
      report('DYNAMIC_TIME', 'warning', 'A variable prevents the wait duration from being resolved.');
      return null;
    }
    const valid = poll ? /^\d+$/.test(value) : /^(?:\d+|\d*\.\d)$/.test(value);
    const ms = Number(value) * (poll ? 1 : 1000);
    if (!valid || !Number.isSafeInteger(ms) || (poll && ms === 0)) {
      if (poll) report('POLL_MS', 'error', 'Expected a positive integer polling interval in milliseconds.');
      else report('WAIT_TIME', 'error', 'Expected nonnegative seconds with at most one decimal place.');
      return null;
    }
    return ms;
  }

  function readCommand(source, location, defaults, report) {
    const prefix = readPrefix(source, defaults, true, report);
    if (!prefix) return null;
    const { attrs: modifiers, rest } = prefix;
    const tokens = tokenize(rest, 'script', report);
    if (!tokens) return null;
    const { words, background } = tokens;
    if (!words.length) {
      if (background) report('EMPTY_COMMAND', 'error', 'No command before the background marker.');
      else Object.assign(defaults, modifiers);
      return null;
    }

    let start = 0;
    while (start < words.length && /^[A-Za-z_]\w*=/.test(words[start])) start++;
    const isEnv = start === words.length;
    const name = isEnv ? words[0] : words[start];
    const args = words.slice(isEnv ? 1 : start + 1);
    if (/^(?:if|then|else|elif|fi|for|do|done|while|until|case|esac)$/.test(name)) {
      report('SHELL_CONTROL', 'error', 'Shell control flow is unsupported. Use a separate shell script.');
      return null;
    }
    const external = modifiers.external === true || /^\/(?:proc\/boot|bin|usr\/bin)\/waitfor$/.test(name);
    let kind = 'exec';
    if (isEnv) kind = 'env';
    else if (name === 'waitfor' || (external && name.endsWith('/waitfor'))) kind = 'waitfor';
    else if (!external && name === 'reopen') kind = 'reopen';
    else if (!external && name === 'procmgr_symlink') kind = 'symlink';
    else if (!external && name === 'display_msg') kind = 'message';

    const command = { ...location, name, args, kind, background, modifiers, external };
    if (start) command.assignments = words.slice(0, start);
    if (!name) report('EMPTY_COMMAND', 'error', 'Empty executable name.');
    if (name.includes('$') && !isEnv) report('DYNAMIC_COMMAND', 'warning', 'Command name contains an unresolved variable.');
    if (kind === 'waitfor' || kind === 'reopen') {
      const canPoll = kind === 'waitfor' && external;
      command.path = args[0] ?? (kind === 'reopen' ? '/dev/console' : '');
      command.timeoutMs = duration(args[1], false, report);
      command.pollMs = canPoll ? duration(args[2], true, report) : 100;
      if (!command.path) {
        report('MISSING_PATH', 'error', 'A nonempty device or file path is required.');
        command.timeoutMs = command.pollMs = null;
      } else if (command.path.includes('$')) {
        report('DYNAMIC_PATH', 'warning', 'The path is preserved as written. No variables were expanded.');
      }
      if (args.length > (canPoll ? 3 : 2)) {
        report('WAIT_ARGUMENTS', 'error', 'Too many arguments. Only the external waitfor utility accepts a polling interval.');
        command.pollMs = null;
      }
      if (background && !external) report('INTERNAL_BACKGROUND', 'warning', 'Background behavior of this internal command is not modeled.');
    } else if (kind === 'symlink') {
      if (args.length !== 2 || args.some(arg => !arg)) report('SYMLINK_ARGUMENTS', 'error', 'Expected procmgr_symlink target alias.');
      else if (args.some(arg => arg.includes('$'))) report('DYNAMIC_PATH', 'warning', 'Unresolved variable in process-manager link.');
    }
    return command;
  }

  function parse(text, { mode = 'auto' } = {}) {
    if (typeof text !== 'string') throw new TypeError('Expected buildfile or startup script text.');
    if (!['auto', 'build', 'script'].includes(mode)) throw new TypeError('Expected auto, build, or script mode.');
    const commands = [], links = [], issues = [], blocks = [];
    const result = { mode: mode === 'auto' ? 'script' : mode, commands, links, issues, blocks };
    let line = 1;
    function report(code, severity, message) {
      if (issues.length < 256) issues.push({ code, severity, line, message });
      else if (issues.length === 256) issues.push({ code: 'ISSUE_LIMIT', severity: 'error', line, message: 'Further diagnostics omitted.' });
    }
    if (text.length > 1048576 || text.includes('\0')) {
      report('INPUT_LIMIT', 'error', 'Provide plain text up to 1,048,576 characters without NUL bytes.');
      return result;
    }
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
    if (lines.length > 30000 || lines.some(s => s.length > 16384)) {
      report('LINE_LIMIT', 'error', 'Limit the input to 30,000 lines and 16,384 characters per line.');
      return result;
    }
    if (mode === 'auto') result.mode = lines.some(looksLikeBuild) ? 'build' : 'script';
    const fragment = result.mode === 'script';
    const fileDefaults = {}, scriptDefaults = {}, scriptNames = new Set();
    if (fragment) blocks.push({ name: '', line: 1, endLine: lines.length });
    let inline = null, skipTail = false;
    for (let i = 0; i < lines.length; i++) {
      line = i + 1;
      let source = lines[i];
      if (inline && /^\s*}\s*(?:#.*)?$/.test(source)) {
        inline.endLine = line;
        inline = null;
        skipTail = false;
        continue;
      }
      if (skipTail) {
        skipTail = continuation.test(source);
        continue;
      }
      if (!source.trim() || source.trimStart().startsWith('#')) continue;
      if (inline && !inline.script) continue;
      if (commands.length + links.length + blocks.length >= 8192) {
        report('RECORD_LIMIT', 'error', 'Stopped at 8,192 commands, links and blocks. The result is partial.');
        break;
      }
      // A backslash-newline in inline content does not join physical lines.
      if (inline) {
        if (continuation.test(source)) {
          report('INLINE_CONTINUATION', 'error', 'A backslash cannot fold an inline script line. Put the command on one line.');
          skipTail = true;
          continue;
        }
        if (/(?:^|[^\\])(?:\\\\)*}/.test(source)) {
          report('INLINE_BRACE', 'warning', 'Escape a literal closing brace inside an inline file.');
        }
        source = source.replace(/\\(.)/g, '$1');
      } else {
        const parts = [];
        while (continuation.test(source)) {
          if (i + 1 === lines.length) {
            report('DANGLING_ESCAPE', 'error', 'Continuation has no following line.');
            break;
          }
          parts.push(source.slice(0, -1));
          source = lines[++i];
        }
        if (parts.length) {
          if (fragment) report('FRAGMENT_CONTINUATION', 'warning', 'Joined a pasted continuation. Inline buildfile scripts require a single physical command line.');
          source = parts.join('') + source;
          if (source.length > 16384) {
            report('LINE_LIMIT', 'error', 'A joined line exceeds 16,384 characters. The result is partial.');
            break;
          }
        }
      }

      if (fragment || inline) {
        const location = { line, endLine: i + 1, raw: lines.slice(line - 1, i + 1).join('\n') };
        const command = readCommand(source, location, scriptDefaults, report);
        if (command) commands.push(command);
        continue;
      }

      const prefix = readPrefix(source, fileDefaults, false, report);
      if (!prefix) continue;
      const { attrs, rest } = prefix;
      const tokens = tokenize(rest, 'build', report);
      if (!tokens) continue;
      const [name, eq, value, ...extra] = tokens.words;
      if (name === undefined) {
        Object.assign(fileDefaults, attrs);
        continue;
      }
      if (name === '}') {
        report('UNEXPECTED_CLOSE', 'error', 'Unexpected closing brace outside an inline file.');
        continue;
      }
      if (attrs.include) report('BUILD_INCLUDE', 'warning', 'Included buildfile was not opened. Commands or attributes may be missing.');
      if (attrs.script) {
        if (scriptNames.has(name)) report('DUPLICATE_SCRIPT', 'error', 'Each script file must have a unique name.');
        scriptNames.add(name);
      }
      if (eq === '=' && value?.startsWith('{')) {
        if (value !== '{' || extra.length) {
          report('INLINE_FORMAT', 'error', 'Inline content must start after the opening brace and end before the closing brace.');
          if (rest.includes('}')) continue;
        }
        inline = { name, line, endLine: null, script: attrs.script === true };
        if (inline.script) blocks.push(inline);
      } else if (attrs.script) {
        report('EXTERNAL_SCRIPT', 'warning', 'This script refers to a host file. Analyze its contents separately in script mode.');
      } else if (attrs.type === 'link') {
        if (!name || eq !== '=' || !value || extra.length) {
          report('LINK_SYNTAX', 'error', 'Expected [type=link] alias=target.');
        } else {
          if (name.includes('$') || value.includes('$')) report('DYNAMIC_PATH', 'warning', 'Unresolved variable in IFS link.');
          links.push({ line, alias: name, target: value });
        }
      }
    }
    if (inline) {
      line = inline.line;
      report('OPEN_INLINE', 'error', 'Unterminated inline file. The result is partial.');
    }
    if (!fragment && !scriptNames.size) {
      line = 1;
      report('NO_SCRIPT', 'warning', 'No [+script] entry found in this buildfile.');
    }
    return result;
  }

  const api = { parse };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.BootParse = api;
})();
