# Constellation frame benchmark

Run on Linux with Node 22.18+ and the app and desktop development tools
already installed, including Electron 45. Chromium needs user namespaces for
its sandbox. From the repository root, on an otherwise quiet machine, run

```bash
cd app
TIMON_HOME=$(mktemp -d) NODE_ENV=test npm run typecheck &&
  env -u DISPLAY -u WAYLAND_DISPLAY TIMON_ELECTRON_SMOKE_HEADLESS=1 \
  TIMON_HOME=$(mktemp -d) NODE_ENV=test timeout -k 5s 230s node scripts/bench/agents-canvas-frames.mjs
```

The typecheck generates the English dictionary. The script bundles the real
Agents client, Constellation, workspace wheel and styles into a temporary
directory. Electron uses that directory as its profile and prints the path to
`report.json`. All API responses are local fixtures. No server is required.
The Electron run has a 200 s deadline and a parent watchdog at 205 s.

The 1440 × 900 virtual window shows 30 projects in 10 workspaces. Each
project has a lead and four reports. The separate main agent brings the
unfolded graph to 151 nodes. The main agent and the ten workspace leads
are roots, leaving 140 links.

Each combination of dark/light theme and normal/reduced motion runs twice.
Electron sends mouse events to the canvas for each gesture.

* **Rest** samples five seconds after settling.
* **Pan** drags the background for three seconds and returns to the start.
* **Attach** moves the lead of project 05 and its group to the lead of
  workspace 06 over 1.5 s, then holds there with 1 px movements for 2 s.
  The benchmark checks the halo, ring and motion styles before release.
  It declines the resulting confirmation to preserve the next run's graph.
* **Attach control** repeats the gesture with the SVG halo layer hidden.
  The selection and geometry logic still run. The two passes reverse the
  order of the attachment trials. Rest and pan have no lit halo by design.

The summary gives medians of the two runs for frame rate, p95 frame interval
(ms), renderer main-thread task time (%) and frame rate during the hold.
It sums intervals over 25 ms and over 33.4 ms across both runs. Individual
runs also include p50, p99, worst gap, long tasks and script/layout/style
time. These counters can overlap.

Frame rates measure `requestAnimationFrame` callbacks on a software-rendered
headless display. They cannot establish how many frames reached a physical
screen or what a particular GPU costs. Compare paired runs on the same host.
The measurement excludes server updates, active missions and the desktop shell.

## Reference run

Linux, Electron 45.3.2, Chromium 156, device pixel ratio 1. Values are
median callbacks per second across two passes. The p95 column covers
attachment with the halo visible.

| Theme | Motion | Rest | Pan | Attach | Attach control | Attach p95 (ms) |
|---|---|---:|---:|---:|---:|---:|
| Dark | Normal | 60 | 60 | 59.0 | 60 | 16.8 |
| Dark | Reduced | 60 | 59.6 | 47.7 | 47.6 | 33.4 |
| Light | Normal | 60 | 60 | 58.9 | 60 | 16.8 |
| Light | Reduced | 60 | 60 | 46.6 | 45.9 | 33.4 |

Hiding the halo layer saved about one frame per second in normal motion.
With reduced motion the slowdown persisted in both controls. Style
recalculation took 49–50% of elapsed time during reduced-motion drags,
compared with 25–27% in normal motion. These figures are observations on
one machine, unsuitable as pass/fail thresholds.
