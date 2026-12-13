# Bootlane

A local startup review tool for QNX SDP 8.0. Trace a device wait to its likely provider, try a change in a copy and check a series of actual boot captures before accepting it.

[Open the workbench](https://daaimengermengzhu.github.io/bootlane/) · [Take the four-step codelab](https://daaimengermengzhu.github.io/bootlane/#lab) · [Review timestamp logs](https://daaimengermengzhu.github.io/bootlane/#logs) · [Use the CLI](docs/cli.md)

## The first line to investigate

A dashboard needs its first frame on time. Its startup script waits for storage before launching the driver that provides it. Lowering the timeout makes the delay shorter but leaves the dependency in the wrong order.

1. Open the default kiosk example. Select the wait on line 9 and follow `/dev/sd0` to the provider on line 11. The dependent work is on line 15.
2. Preview moving the wait past the independent cache work. The model changes from 5.51 s to 610 ms under the supplied assumptions. The configured wait limits still total 6.30 s. Inspect the diff and discard it or save a separate draft.
3. Under **Compare logs**, select **Repeated boots**. In this synthetic example the median improves by 400 ms, yet `after-04.log` misses the 1,300 ms deadline by 280 ms. Change the start or deadline and see every run recalculated. Use actual timestamps to evaluate a real change.

The script, annotations and example timestamps teach the workflow. They make no performance claim about a board.

## Build and run

| Component | Environment |
| --- | --- |
| Workbench | Windows host, recent Chromium, Firefox or WebKit. Open `index.html` directly, or serve the repository root with the command below. No build step or package install. |
| Command line | Node.js 18 or newer. Tested using Node.js 24 on Windows. Uses only built-in modules. |
| QNX target inputs | QNX SDP 8.0 `mkifs` buildfiles for Raspberry Pi 4 BCM2711 and Raspberry Pi 5 BCM2712. [Pinned sources and checksums](samples/NOTICE.md). |
| Target measurements | One QNX `timestamp` capture per boot, in UTF-8. [Collection instructions](docs/timestamps.md). |

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open [localhost](http://127.0.0.1:8000/). When opening `index.html` from disk, use the file picker for the board inputs. The browser restricts fetching adjacent files from a file URL. Built-in teaching cases, editing, log comparison and exports work offline. No cloud account, telemetry, third-party scripts or model key.

This project runs on the development host. No SDK, target image or QEMU is required for the analyzer. No hardware run or QNX image build is claimed. To produce your own captures, build and boot the corresponding BSP with its licensed QNX SDP 8.0 toolchain, required packages and board instructions. Keep reset method, hardware and workload consistent.

## Reproduce the board checks

Run these commands from the repository root. The last one deliberately returns exit code 1.

```sh
node --test
node bootlane.cjs check samples/rpi5/rpi5.build --max-budget-ms 15000
node bootlane.cjs check samples/rpi4/rpi4.build --max-budget-ms 15000
```

| Unmodified input | Check lines | Configured foreground limits | Result at 15 seconds |
| --- | --- | ---: | --- |
| [Pi 5](samples/rpi5/rpi5.build#L76) | 76, 112 | 10,000 ms | Pass |
| [Pi 4](samples/rpi4/rpi4.build#L145) | 60, 78, 89, 145 | 20,000 ms | Budget crossed on line 145 |

These totals count configured caps. A path already present can satisfy a wait immediately. The tool leaves elapsed time unknown for both unannotated files. A maintenance team can use a budget to catch new blocking dependencies in code review, then measure the result on hardware.

## How the pieces fit

- [Parser](parse.js) isolates the startup script and preserves line numbers. [Analysis](analysis.js) handles built-in `waitfor`, `reopen`, external commands, background launch, device aliases and declared dependencies. See the [supported subset](docs/syntax.md). Bootlane never executes input or follows file references.
- [Workbench](workbench.js) connects the timeline to the relevant lines and distinguishes inferred providers from explicit annotations. Timing previews depend on the annotated case. Check driver behavior and actual readiness before moving a wait. Review all warnings and build the draft with your normal tools.
- [Timestamp reader](stamps.js) aligns two explicitly named markers within each boot. [Repeated captures](series.js) report median, slowest observation, individual durations and missed deadlines. A missing, ambiguous or reversed endpoint invalidates the group. No silent outlier removal.
- [Command line](bootlane.cjs) emits text, JSON and SARIF for source findings. Measurement checks support JSON and text. Exit codes distinguish check failures from usage errors. See [examples](docs/cli.md).

## References and credits

The implementation follows the QNX 8.0 documentation on [image buildfiles](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/m/mkifs.html), [wait placement](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.fastboot/topic/fb_consider_waitfor_placement.html) and [timestamp](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/t/timestamp.html). Bootlane is an independent project.

Original code and teaching material use [MIT](LICENSE). The two unmodified buildfiles retain [Apache 2.0](samples/LICENSE.txt). Local typefaces are [Archivo](type/archivo-OFL.txt) and [IBM Plex Mono](type/ibm-plex-mono-OFL.txt) from Fontsource under the SIL Open Font License. Codex assisted with design, implementation, testing and documentation. The analyzer makes deterministic decisions locally.
