# Built-in browser click baseline

The check of the whole Browser Use series, with these passes rerun on the joined
branch, a complete journey and the pilot's models, is in
[`browser-use-performance.md`](browser-use-performance.md).

## Replay

Run from the repository root on Linux with the orchestrator and desktop development
dependencies and Electron binary already installed. No login, external site or running
Timon service is needed. The test only starts loopback servers, temporary profiles and
an Electron instance using the 1920 × 1080 headless Ozone screen.

```bash
(
cd orchestrator || exit 1
for pointer in fast instant natural; do
  env -u DISPLAY -u WAYLAND_DISPLAY NODE_ENV=test TIMON_HOME="$(mktemp -d)" \
    TIMON_RESOURCE_GUARD_ENABLED=0 TIMON_ELECTRON_SMOKE_HEADLESS=1 \
    TIMON_TEST_TIMEOUT_MS=560000 TIMON_CLICK_BENCH=1 \
    TIMON_BROWSER_POINTER_MODE="$pointer" TIMON_CLICK_SAMPLES=100 \
    TIMON_CLICK_BUDGET_MS=420000 npm test -- tests/browser-click-bench.test.ts || exit 1
done
)
```

Each run admits clicks for at most 420 s including setup (configurable up to 450 s).
Allow the last gesture and verification to finish. The runner caps the file at 560 s.
For a diagnostic run, use one sample per cell with `TIMON_CLICK_SPANS=1`.
To check cancellation on a slow renderer, add `TIMON_CLICK_CHECK_EXPIRY=1`.
This mode accepts a timeout only if no press was sent and both counters stayed
unchanged. It takes a fresh snapshot after the timeout. The default benchmark
still requires one effect per call, including calls that timed out.
The baseline below used the older switch, `TIMON_BROWSER_NATURAL_POINTER=1` or `0`,
which the bench still accepts. `TIMON_CLICK_REPEAT=1` runs hidden hosts in batches of
ten, so consecutive clicks reuse a hidden renderer instead of rotating after each one.
The bench enables `TIMON_BROWSER_CLICK_TIMING=1` for its three layers internally.
Outside the bench each process must opt in. The daemon forwards the switch to its
browser MCP entry. A random UUID per click travels in the mission request header
`x-timon-click` and the private provider field `clickTimingId`. Each process writes
JSON to stderr. Join by `clickId`, then `layer` and `action`. No page data, coordinates,
target IDs, credentials or exception strings are part of the spans.

## Method

Eight concurrent mission lanes cover two virtual host window states, UID or XY
and 48 or 1,000 CSS pixels. A shown host and a hidden host simulate foreground
and background. This does not measure OS window occlusion. Each lane cycles through
static HTML, a SPA updating text on pointer movement and replacing buttons on click,
and a modal updating a contenteditable draft and file input with an in-memory file.
Shown hosts run in batches of ten. Hidden hosts rotate after each click to share the
budget. The mouse starts on the first button and travels to the second, alternating
within a batch. Snapshot references are refreshed before timed UID actions.

The interval starts before sending the stdio click and ends on the JSON-RPC reply,
including errors. It covers the MCP start request, authenticated Express routes,
the private desktop provider and Electron. Setup, snapshots and verification are
outside this interval. A trusted click must increment only the expected button once.
A queued read checks the effect even after a timeout. No click is retried.

- `CELL`, `MODE` and `ALL` report median, nearest-rank p95 and summed elapsed time
  in ms. `wallMs` includes setup and verification across concurrent lanes.
- Other durations are means in ms and overlap. `queue` combines daemon and desktop
  queue waits. `lookup` sums non-mouse CDP calls during the action, including UID
  revalidation. `moveMs` sums awaited movement calls, excluding intentional sleeps.
  `slowMoves` counts movements taking at least 500 ms per click.
- `input` covers the Electron action. `daemonMs` sums the two route durations.
  `mcpMs` covers the tool through sending its reply. Each CDP entry has an offset
  relative to its command, duration and success flag.
- The synthetic page and runner share a local wall clock. `returnMs` and `lateMs`
  are the positive and negative parts of reply time minus effect time in ms,
  with zero for a missing or ambiguous effect. `late` counts effects after replies.
  Use this only for local ordering. All latency percentiles use monotonic timers.

## Reference before changing click behaviour

Linux 6.14.0-36-generic x64, Intel Core i9-14900K, Node 22.23.2,
Electron 45.3.2 and Chromium 156.0.8078.100. The host was shared with other
checks. Treat small differences as noisy. The pointer-on run used `0333e7455`
with accessible targets. The pointer-off run and the independent effect-ordering
probe used the same engine with the fixture timestamp added in `c13365276`.
The table uses only metrics common to both revisions.

On the hidden SPA, a separate one-click-per-cell probe reproduced a timeout with
both selectors. For each long path, 46 of 48 sequential mouse moves took at least
500 ms. Their cumulative CDP time was 46,009 ms by UID and 45,991 ms by XY.
Combined queue waits were 0.06 ms each, UID lookup took 2.23 ms and both press
and release took under 3 ms each. The provider deadline of 45 s expired before
the press. The trusted effects occurred 1,877 ms (UID) and 1,874 ms (XY) after
the error replies. Repeating an expired click can duplicate its effect.

This local delay is dominated by waiting for movement acknowledgements on a
hidden host. The fixture does not establish a Chromium scheduling mechanism or
attribute individual historical failures. Compare like-for-like cells. A global
percentile overweights fast lanes when slow cells are incomplete.

All 12 timeouts occurred in the hidden long SPA cells (5/5 UID and 7/7 XY).
Each still produced one effect. Those cells took about 45 s per reply, so even
100 replies in one lane would take about 75 minutes. The 12 hidden pointer-on
cells are descriptive samples only. Their small-sample p95 is the maximum.
The pointer-off control also removes the intentional press hold. It is a
diagnostic baseline, not a proposed change to pointer behaviour.

### Natural pointer on

1290 clicks, 1290 single effects (100%), 12 timeouts. Median 871.68 ms, p95 10471.11 ms,
2547098.69 ms summed, 439592.96 ms wall time. 12 incomplete cells.

| Host / selector / distance | Page | n / 100 | Median | p95 | Sum | Single % | Timeouts | Mean move ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| hidden/uid/long | html | 5 incomplete | 6899.94 | 6932.76 | 34444.41 | 100 | 0 | 6015.3 |
| hidden/uid/long | modal | 4 incomplete | 41914.29 | 41950.22 | 167671.3 | 100 | 0 | 41026.29 |
| hidden/uid/long | spa | 5 incomplete | 45011.56 | 45036.59 | 225079.5 | 100 | 5 | 46011.13 |
| hidden/uid/short | html | 9 incomplete | 10487.29 | 10500.48 | 94338.01 | 100 | 0 | 10104.24 |
| hidden/uid/short | modal | 9 incomplete | 14476.55 | 14495.23 | 130217.8 | 100 | 0 | 14101.92 |
| hidden/uid/short | spa | 9 incomplete | 22492.57 | 22560.44 | 202422.2 | 100 | 0 | 22112.69 |
| hidden/xy/long | html | 7 incomplete | 6891.66 | 7516.05 | 48817.75 | 100 | 0 | 6100.23 |
| hidden/xy/long | modal | 6 incomplete | 6889.46 | 6925.42 | 41365.24 | 100 | 0 | 6016.54 |
| hidden/xy/long | spa | 7 incomplete | 45010.23 | 45014.76 | 315076.74 | 100 | 7 | 46002.82 |
| hidden/xy/short | html | 10 incomplete | 10480.6 | 10559.55 | 104864.17 | 100 | 0 | 10098.78 |
| hidden/xy/short | modal | 9 incomplete | 10485.83 | 10510.96 | 94389.17 | 100 | 0 | 10098.36 |
| hidden/xy/short | spa | 10 incomplete | 22469.74 | 22526.71 | 224739.07 | 100 | 0 | 22102.35 |
| visible/uid/long | html | 100 | 905.4 | 1363.96 | 96717.04 | 100 | 0 | 86.59 |
| visible/uid/long | modal | 100 | 900.56 | 1081.37 | 92132.16 | 100 | 0 | 43.97 |
| visible/uid/long | spa | 100 | 901.32 | 946 | 91217.04 | 100 | 0 | 35.78 |
| visible/uid/short | html | 100 | 490.32 | 804.51 | 52891.24 | 100 | 0 | 144.4 |
| visible/uid/short | modal | 100 | 481.01 | 569.59 | 49664.27 | 100 | 0 | 120.48 |
| visible/uid/short | spa | 100 | 483.82 | 536.1 | 48834.62 | 100 | 0 | 109.46 |
| visible/xy/long | html | 100 | 908.64 | 1282.47 | 96128.92 | 100 | 0 | 82.14 |
| visible/xy/long | modal | 100 | 904.21 | 1028.2 | 91969.13 | 100 | 0 | 44.9 |
| visible/xy/long | spa | 100 | 904.13 | 1074.12 | 93024.86 | 100 | 0 | 53.42 |
| visible/xy/short | html | 100 | 481.71 | 698.26 | 52106.77 | 100 | 0 | 142.27 |
| visible/xy/short | modal | 100 | 480.99 | 518.74 | 48168.75 | 100 | 0 | 108.84 |
| visible/xy/short | spa | 100 | 488.91 | 660.45 | 50818.53 | 100 | 0 | 129.99 |

### Natural pointer off

2400 clicks, 2400 single effects (100%), 0 timeouts. Median 17.3 ms, p95 42.87 ms,
48912.66 ms summed, 38895.63 ms wall time. 0 incomplete cells.

| Host / selector / distance | Page | n / 100 | Median | p95 | Sum | Single % | Timeouts | Mean move ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| hidden/uid/long | html | 100 | 15.48 | 25.29 | 1677.27 | 100 | 0 | 0 |
| hidden/uid/long | modal | 100 | 14.52 | 27.75 | 1792.02 | 100 | 0 | 0 |
| hidden/uid/long | spa | 100 | 16.13 | 42.85 | 1899.29 | 100 | 0 | 0 |
| hidden/uid/short | html | 100 | 15.01 | 28.45 | 1779.88 | 100 | 0 | 0 |
| hidden/uid/short | modal | 100 | 15.4 | 29.97 | 1875.52 | 100 | 0 | 0 |
| hidden/uid/short | spa | 100 | 16.88 | 42.42 | 2053.79 | 100 | 0 | 0 |
| hidden/xy/long | html | 100 | 13.76 | 26.73 | 1591.72 | 100 | 0 | 0 |
| hidden/xy/long | modal | 100 | 14.44 | 27.94 | 1696.24 | 100 | 0 | 0 |
| hidden/xy/long | spa | 100 | 15.65 | 38.53 | 1866.8 | 100 | 0 | 0 |
| hidden/xy/short | html | 100 | 15.01 | 26.34 | 1691.53 | 100 | 0 | 0 |
| hidden/xy/short | modal | 100 | 14.9 | 30.06 | 1734.64 | 100 | 0 | 0 |
| hidden/xy/short | spa | 100 | 15.1 | 25.12 | 1758.11 | 100 | 0 | 0 |
| visible/uid/long | html | 100 | 17.43 | 49.31 | 2184.38 | 100 | 0 | 0 |
| visible/uid/long | modal | 100 | 18.31 | 54.73 | 2264.28 | 100 | 0 | 0 |
| visible/uid/long | spa | 100 | 21.07 | 42.05 | 2287.15 | 100 | 0 | 0 |
| visible/uid/short | html | 100 | 18.29 | 42.03 | 2039.13 | 100 | 0 | 0 |
| visible/uid/short | modal | 100 | 17.9 | 54.5 | 2273.93 | 100 | 0 | 0 |
| visible/uid/short | spa | 100 | 19.85 | 43.44 | 2227.93 | 100 | 0 | 0 |
| visible/xy/long | html | 100 | 18.65 | 42.96 | 2136.2 | 100 | 0 | 0 |
| visible/xy/long | modal | 100 | 19.15 | 42.34 | 2227.1 | 100 | 0 | 0 |
| visible/xy/long | spa | 100 | 20.68 | 56.08 | 2652.61 | 100 | 0 | 0 |
| visible/xy/short | html | 100 | 19.53 | 44.33 | 2248.05 | 100 | 0 | 0 |
| visible/xy/short | modal | 100 | 19.41 | 40.96 | 2202.61 | 100 | 0 | 0 |
| visible/xy/short | spa | 100 | 21.18 | 71.78 | 2752.47 | 100 | 0 | 0 |

## After the click deadline

Measured on `8413a1e69` with natural pointer on and `TIMON_CLICK_CHECK_EXPIRY=1`,
same machine and command, 420 s admission. 1,292 clicks, 12 errors, all in the
hidden SPA cells with a 1,000 px path (7 XY, 5 UID). Each stopped at 45.00 s
after 47 of 48 moves. None sent a press, both counters stayed unchanged and no
late effect was observed. The other 1,280 clicks each had exactly one effect.
Overall median 878.41 ms, p95 10,475.49 ms, wall 431.7 s. Cell timings match
the reference within run-to-run spread: the deadline does not shorten slow
moves, it only prevents the click from landing after the error.

## After bounding pointer travel

Same machine and stack, revision `dcce86209` with the bench changes in the following
commit. The hidden slowness was not CDP lookup or queueing: each `mouseMoved` on a
hidden host waited for Chromium's next background frame, about one second, and a path
sent up to 48 of them one after another. The fix plays the path against a clock,
drops points that are already late, always sends the exact final move before the
press, moves straight to the target on a hidden host and asks that host for a 1 × 1
frame without showing it. Human commands never receive the agent pointer mode.

Fast is the default. Every cell completed 100 clicks in every mode. No run had a timeout,
a missing or duplicated effect, a late effect or a move taking 500 ms or more.

| Mode | Hidden batches | Clicks | Single effects | Median | p95 | Sum | Wall |
|---|---|---:|---:|---:|---:|---:|---:|
| Natural pointer on (before) | rotate | 1290 | 100% | 871.68 | 10471.11 | 2547098.69 | 439592.96 |
| Natural pointer off (before) | rotate | 2400 | 100% | 17.3 | 42.87 | 48912.66 | 38895.63 |
| Fast | rotate | 2400 | 100% | 61.89 | 187.12 | 149772.81 | 50761.07 |
| Fast | repeat | 2400 | 100% | 57.31 | 84.75 | 116245.51 | 33255.7 |
| Instant | rotate | 2400 | 100% | 22.59 | 38.1 | 58083.82 | 40526.06 |
| Natural | rotate | 2400 | 100% | 325.5 | 610.5 | 707063.15 | 189051.93 |
| Natural | repeat | 2400 | 100% | 254.41 | 611.65 | 706291.99 | 189017.76 |

Natural keeps its curve only on a shown host: 396–399 ms median for 48 px and
590–594 ms for 1,000 px, including the 40–100 ms hold. On a hidden host it moves
straight but still holds the press, 89–96 ms median. Hidden fast clicks keep a p95
of 80–112 ms when lanes rotate because a renderer that has just woken takes longer to
paint its first frame. With repeated clicks it falls to 36–38 ms.

### Fast

| Host / selector / distance | Page | n / 100 | Median | p95 | Sum | Single % | Timeouts | Mean move ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| hidden/uid/long | html | 100 | 23.61 | 81.34 | 3084.23 | 100 | 0 | 6.37 |
| hidden/uid/long | modal | 100 | 24.61 | 86.45 | 3553.94 | 100 | 0 | 5.12 |
| hidden/uid/long | spa | 100 | 20.12 | 93.76 | 3087 | 100 | 0 | 3.34 |
| hidden/uid/short | html | 100 | 24.81 | 92.57 | 3466.1 | 100 | 0 | 5.73 |
| hidden/uid/short | modal | 100 | 24.37 | 93.29 | 3930.54 | 100 | 0 | 6.2 |
| hidden/uid/short | spa | 100 | 22.1 | 78.82 | 3382.23 | 100 | 0 | 4.41 |
| hidden/xy/long | html | 100 | 19.31 | 98.91 | 3187.97 | 100 | 0 | 5.33 |
| hidden/xy/long | modal | 100 | 19.9 | 94.53 | 3306.08 | 100 | 0 | 5.87 |
| hidden/xy/long | spa | 100 | 20.75 | 100.05 | 3195.42 | 100 | 0 | 5.02 |
| hidden/xy/short | html | 100 | 19.59 | 99.46 | 2959.61 | 100 | 0 | 3.9 |
| hidden/xy/short | modal | 100 | 20.55 | 112.02 | 3412.42 | 100 | 0 | 6.23 |
| hidden/xy/short | spa | 100 | 20.47 | 102.03 | 3647.81 | 100 | 0 | 4.82 |
| visible/uid/long | html | 100 | 73.31 | 156.8 | 7956.21 | 100 | 0 | 17.91 |
| visible/uid/long | modal | 100 | 76.65 | 293.11 | 10411.77 | 100 | 0 | 23.69 |
| visible/uid/long | spa | 100 | 76.51 | 178.65 | 9279.63 | 100 | 0 | 24.72 |
| visible/uid/short | html | 100 | 73.69 | 160.55 | 8209.53 | 100 | 0 | 18.99 |
| visible/uid/short | modal | 100 | 76.44 | 294.03 | 10232.6 | 100 | 0 | 22.98 |
| visible/uid/short | spa | 100 | 77.33 | 183.54 | 9125.18 | 100 | 0 | 25.98 |
| visible/xy/long | html | 100 | 67.21 | 218.89 | 8803.77 | 100 | 0 | 15.61 |
| visible/xy/long | modal | 100 | 69.58 | 208.24 | 9413.58 | 100 | 0 | 23.02 |
| visible/xy/long | spa | 100 | 70.07 | 200.65 | 8851.82 | 100 | 0 | 17.91 |
| visible/xy/short | html | 100 | 66.99 | 297.08 | 9551.1 | 100 | 0 | 17.34 |
| visible/xy/short | modal | 100 | 66.88 | 194.79 | 9056.88 | 100 | 0 | 20.58 |
| visible/xy/short | spa | 100 | 68.06 | 178.91 | 8667.41 | 100 | 0 | 15.93 |

### Limits

The hidden host is a virtual window state on the headless Ozone screen, not OS
occlusion. Windows and macOS were not measured. A Natural pointer on a hidden host
loses its curve by design: a curve there costs about a second per point.
