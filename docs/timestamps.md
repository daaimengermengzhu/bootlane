# Compare one boot interval on QNX 8.0

Use measured marks to check a proposed startup change. Keep the board, workload and reset method consistent. Save a separate capture for each boot.

1. Include the QNX `timestamp` utility in the image. Put `timestamp "Start"` before the work, `timestamp "Storage"` at an intermediate checkpoint and `timestamp "Ready"` after the same readiness check in both builds. Use distinct labels. A mark after a timed wait alone cannot confirm success.
2. Save `/dev/shmem/timestamp.log` after each boot. Alternatively, use `timestamp -s "Start"` and the equivalent invocations for the other labels to capture standard output. Keep labels and launch conditions identical.
3. Compare matching checkpoints. Repeat on several boots to see run-to-run variation. The command itself introduces overhead and may run slightly later than the event it marks.

## Synthetic example

These two invented captures use different counter origins. Run this example in Node from the repository root. The browser API is `globalThis.BootStamps`.

```js
const { compare } = require('./stamps.js');
const before = [
  'TIMESTAMP: (Start) at 0.400000 seconds',
  'TIMESTAMP: (Storage) at 0.565000 seconds',
  'TIMESTAMP: (Ready) at 0.740000 seconds'
].join('\n');
const after = [
  'TIMESTAMP: (Start) at 1.100000 seconds',
  'TIMESTAMP: (Storage) at 1.230000 seconds',
  'TIMESTAMP: (Ready) at 1.390000 seconds'
].join('\n');
const result = compare(before, after, { from: 'Start', to: 'Ready' });
console.table(result.pairs);
console.log(result.span, result.issues);
```

| Time from Start | Before | After | After minus before |
| --- | ---: | ---: | ---: |
| Storage | 165 ms | 130 ms | −35 ms |
| Ready | 340 ms | 290 ms | −50 ms |

`span.deltaUs` is −50000 for this example. The interval shortened by 50 ms. The counter may start at board reset, IPL or startup, so compare intervals within each log. Integer microseconds preserve the printed values without implying equal measurement accuracy.

## Reading results

- `parse(text)` preserves each valid mark's label, one-based line and absolute microseconds. It accepts whole seconds or up to six decimal places. Ordinary serial output is counted and ignored.
- `compare(before, after)` selects the first and last unique shared labels that form a forward interval in both logs. Pass just `before` to inspect one boot. `pairs` lists elapsed times relative to each log's own start. `span` covers the selected endpoints. A negative delta means a shorter interval.
- A missing, duplicated or earlier checkpoint has a null time on the affected side. Malformed records, backward counters, a repeated start or a recognized reboot separator invalidate intervals for that capture. Check `issues` before interpreting results. Never concatenate logs. A reboot with increasing values and distinct labels can escape detection.

See the QNX 8.0 [timestamp reference](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/timestamp.html) for timer origins and output format, and the [Boot Optimization Guide](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.fastboot/topic/fb_timestamp.html) for startup measurement.
