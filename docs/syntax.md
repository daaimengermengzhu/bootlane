# Reading a QNX 8.0 startup script

Bootlane scans the text of an image buildfile before you build the image. Its parser returns source locations, startup commands, declarative links and diagnostics. It never runs a command, reads a host variable, opens a referenced file or contacts a target.

## Try it

Run this in Node 18 or newer from the repository root. The same `parse` function is available as `globalThis.BootParse.parse` after a classic browser script loads `parse.js`.

```js
const { parse } = require('./parse.js');
const source = require('node:fs').readFileSync('samples/rpi4/rpi4.build', 'utf8');
const result = parse(source, { mode: 'build' });
console.table(result.commands.filter(c => c.kind === 'waitfor' || c.kind === 'reopen'));
console.table(result.issues);
```

The pinned [Pi 4 buildfile](../samples/rpi4/rpi4.build#L15-L148) contains three direct `waitfor` calls and a `reopen`. The [Pi 5 buildfile](../samples/rpi5/rpi5.build#L15-L115) contains one of each. Both contain other inline files. A text search for `waitfor` would also pick up calls in helper scripts with their own control flow.

| Mode | What the parser reads |
| --- | --- |
| `build` | Only inline files marked `[+script]` contribute commands. Bootstrap code, inline shell helpers and configuration data stay outside the command list. |
| `script` | A pasted sequence of process-manager commands, without a buildfile wrapper. |
| `auto` | The default. Common image attributes, inline file headers and absolute target mappings suggest a buildfile. Otherwise, the parser assumes a command fragment. Choose an explicit mode for ambiguous input. |

## Understanding the result

`commands` are in source order. `line` and `endLine` are inclusive, one-based physical line numbers. `raw` retains indentation and comments, with line breaks normalized to LF and an initial file BOM removed. `name` and `args` preserve the executable and argument boundaries. `background` records an unquoted final ampersand. `modifiers` records effective explicit settings. A standalone group persists, while a group attached to a command affects that command only.

| Kind | Meaning |
| --- | --- |
| `exec` | A launch. A quoted `sh -c` or `ksh -c` payload remains a single argument. |
| `env` | An assignment-only line. `assignments` also records leading settings on an ordinary launch. Values are never substituted into later commands. |
| `waitfor` | A path check. The internal form accepts a path and optional time in seconds. `[+external] waitfor` also accepts an integer polling interval in milliseconds. |
| `reopen` | An internal wait that redirects the standard streams. The default device is `/dev/console`. |
| `symlink` | An internal `procmgr_symlink target alias` at this point in the script. |
| `message` | An internal `display_msg` checkpoint. |

The `external` flag records `+external` lookup or a recognized explicit path to the external `waitfor` utility. Bootlane recognizes `/proc/boot/waitfor`, `/bin/waitfor` and `/usr/bin/waitfor`. External commands named `reopen`, `display_msg` or `procmgr_symlink` are ordinary launches. A modifier can also set `argv0`, `cpu`, `pri`, `session` or `critical`. The parser preserves those values without simulating scheduling.

`links` contains only IFS declarations in the form `[type=link] alias=target`. Both paths are recorded as written, without applying `mount` or `prefix`. A declaration can follow the startup script in the source. It does not rewrite the paths of later buildfile entries. A process-manager link takes effect when executed and has priority over an IFS link with the same name. See [QNX process manager symbolic links](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.sys_arch/topic/proc_Procmgr_symlinks.html).

`blocks` gives the entry file name and the range from its declaration to its closing brace. An unterminated block has a null end line. A pasted fragment has one unnamed block. Multiple entry files are read in declaration order. Repeated entry names and unavailable external files produce diagnostics.

## What a wait can tell you

A successful `stat()` indicates that the path exists. A driver can still be busy initializing. The default timeout is 5,000 ms. Explicit times accept nonnegative seconds in tenths. `timeoutMs` and `pollMs` are numeric or null where a value cannot be interpreted. The model uses 100 ms as the default check interval. QNX documents this for `waitfor`. The `reopen` value is a modeling assumption. Only the external `waitfor` accepts a custom polling interval.

The [QNX Boot Optimization Guide](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.fastboot/topic/fb_consider_waitfor_placement.html) explains that a wait finishes on path availability or timeout. Treat a timeout as unresolved readiness. The sum of configured limits is a wait budget. Measure actual launch timing on the target with [timestamp](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/timestamp.html) or a kernel trace. Reordering launches can slow down a CPU-bound startup.

## Diagnostics and boundaries

Every entry in `issues` carries a code, severity, physical line and message. Review diagnostics before trusting the sequence. The reader handles a subset of [mkifs](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/m/mkifs.html) and [buildfile syntax](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/buildfiles/buildfile_syntax.html).

- An inline file starts after the opening brace and ends on a separate closing-brace line. Escape a literal closing brace with a backslash. Backslash-newline folding works outside inline files. Inside an entry block the parser reports and skips an attempted folded command. In a pasted fragment it previews the join with a warning.
- Double quotes group words. Single quotes in command fragments are a convenience for pasted text. Neither shell expansion nor globbing is performed. Unquoted shell operators and common control-flow keywords produce errors. Shell helpers and their conditional behavior are opaque.
- Missing includes, referenced host scripts and unresolved path or time variables can leave the result incomplete. Check the referenced sources separately. Only the image attributes relevant to recognizing entries and links are interpreted. This scan cannot validate host search paths, installed binaries, permissions, driver behavior or a successful boot.
- The reader accepts up to 1,048,576 UTF-16 code units, 30,000 physical lines and 16,384 code units per line. It rejects NUL characters. It reports partial results at 8,192 combined commands, blocks and links, or when a joined line exceeds its limit. Diagnostics are capped at 256 plus a truncation notice.

Run `node --test tests/parse.test.cjs` to check the parser and both pinned samples. For syntax details see the QNX references for [internal commands](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/buildfiles/nto_script.html) and the [external waitfor utility](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/w/waitfor.html).
