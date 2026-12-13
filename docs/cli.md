# Bootlane on the command line

Run from the repository root with Node.js 18 or newer. No package install, QNX license or network access is needed to inspect local files. The CLI reads UTF-8, writes reports to stdout and never modifies its inputs.

## Try a 15-second budget

Run either line independently. Both inputs are pinned [QNX board buildfiles](../samples/NOTICE.md).

```sh
node bootlane.cjs check samples/rpi5/rpi5.build --mode build --max-budget-ms 15000
node bootlane.cjs check samples/rpi4/rpi4.build --mode build --max-budget-ms 15000
```

| Input | Foreground checks | Configured limits | Expected exit |
| --- | ---: | ---: | --- |
| Pi 5 | 2 | 10,000 ms | 0 |
| Pi 4 | 4 | 20,000 ms | 1 at [line 145](../samples/rpi4/rpi4.build#L145) |

The fourth Pi 4 check crosses the selected limit. This sums the configured timeouts in the entry script. A path already present can satisfy a wait immediately. The figures do not establish which board boots faster.

For a synthetic order fault, pipe the bundled kiosk example to stdin. Expect exit 1 with a late provider on line 11 for the wait at line 9. The suggested move is a preview.

```sh
node -e "process.stdout.write(require('./bench.js').kiosk)" | node bootlane.cjs check -
```

## Choose a check

```text
node bootlane.cjs check FILE [--mode auto|build|script] [--format text|json|sarif]
    [--fail-on error|warning|never] [--max-budget-ms N]
node bootlane.cjs compare BEFORE [AFTER] [--from LABEL] [--to LABEL]
    [--max-regression-ms N] [--format text|json]
node bootlane.cjs repeat BEFORE_DIR AFTER_DIR --from LABEL --to LABEL
    --deadline-ms N [--format text|json]
```

For `check` and `compare`, use `-` for one input from stdin. Quote labels containing spaces. `node bootlane.cjs --help` prints the short reference.

- **Check** defaults to automatic detection, text output and failure on errors. Use `--mode build` for a known buildfile. `--fail-on warning` also fails on warnings. `never` keeps ordinary findings visible but suppresses their exit status. An explicit budget always applies, including under `never`.
- **Budget** is a nonnegative whole number of milliseconds. Equality passes. An unverified total, a missing entry file or an ambiguous path fails an explicit limit. A literal path with a known cap can still be counted when its provider is outside the script. Detached external checks add no foreground delay. See the [parser boundaries](syntax.md).
- **Compare** measures one interval per log using the [QNX timestamp format](timestamps.md). Supply one boot per file. The default uses unique common markers in forward order. In CI select both labels explicitly to keep the same interval across builds.
- **Regression** is the second interval minus the first. A positive value means slower. A nonnegative limit accepts up to three fractional digits in milliseconds. An increase equal to the limit passes. A limit needs two reliable intervals. Missing anchors, malformed captures and suspected counter resets prevent a pass.

```sh
node bootlane.cjs compare before.log after.log --from "IFS SCRIPT START" --to "Input ready" --max-regression-ms 10.500 --format json
```

## Repeat an interval across many boots

Save one QNX timestamp log per boot, one directory per build. Use 3–30 regular `.log` files per side. The extension match is case-insensitive. Other extensions are ignored and subdirectories are never searched. The file limit is 1 MiB and the group limit is 5 MiB. Keep the hardware, board state, startup mode, readiness checks and system load consistent.

```sh
node bootlane.cjs repeat stock-build candidate-build --from Start --to Ready --deadline-ms 1300
```

The command computes the interval in every file from the named markers. For even counts the median averages the two middle values. Each run is checked separately. Passing requires usable intervals in both groups and **every** candidate duration at or below the positive deadline. Enter up to three fractional digits in milliseconds. The baseline is for comparison. A smaller median cannot compensate for a missed deadline. Malformed captures, reversed or ambiguous markers and missing endpoints appear in the report and prevent a pass. Missing data never becomes a zero-duration boot.

For a local rehearsal use this Node snippet in a scratch directory. Replace the path to `series.js` with your checkout if needed. The output is synthetic and the snippet refuses to overwrite an existing group.

```js
const fs = require('node:fs');
const { example } = require('./series.js');
for (const [key,files] of Object.entries(example())) {
  const folder = key === 'before' ? 'stock-build' : 'candidate-build';
  fs.mkdirSync(folder);
  for (const {name,text} of files) fs.writeFileSync(folder+'/'+name,text,{flag:'wx'});
}
```

The example should exit 1 for a 1,300 ms requirement. `after-04.log` lasts 1,580 ms. At 1,580 ms it should pass. These are descriptive results for observed captures. They provide no worst-case guarantee.

## Use in CI

These are example steps for a job with the project checked out and Node available. Use your own budget. The second step assumes an earlier hardware test has already supplied the two logs.

```yaml
steps:
  - name: Check the image startup script
    run: node bootlane.cjs check samples/rpi5/rpi5.build --mode build --fail-on warning --max-budget-ms 15000
  - name: Check the measured startup interval
    run: node bootlane.cjs compare before.log after.log --from "IFS SCRIPT START" --to "Input ready" --max-regression-ms 10
```

| Exit | Meaning |
| --- | --- |
| `0` | Passed the selected policy, or displayed help. |
| `1` | Findings failed the policy, a limit could not be verified, or a required interval was unavailable. The report is still on stdout. |
| `2` | Invalid arguments or unreadable input. Details go to stderr. |

JSON includes `passed`, normalized input names and line-numbered `issues`. `check` returns `budgetMs` as null when `budgetVerified` is false. `projectionMs` uses explicit model assumptions. `compare` reports `span.beforeUs`, `span.afterUs` and `span.deltaUs` in integer microseconds. Missing values stay null.

To create a [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json) report, redirect stdout in a UTF-8 shell. Preserve the command's exit status in CI. Report locations use paths relative to the working directory, a basename for outside files or `stdin` for a pipe.

```sh
node bootlane.cjs check samples/rpi5/rpi5.build --mode build --max-budget-ms 15000 --format sarif > bootlane.sarif
```
