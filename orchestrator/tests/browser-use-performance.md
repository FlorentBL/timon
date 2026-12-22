# Built-in browser: performance check of the Browser Use series

Internal report of 18 December 2026, on the branch that joins the eight parts of
the series. It reuses the click bench and its reference
([`browser-click-bench.md`](browser-click-bench.md)), adds a complete journey and
compares the navigation pilot's models. Every page is synthetic and served on
loopback; no real profile, account or session data was used.

## Setup

- Branch `timon/task/20598612-a054-47d9-9723-e30f2f8744a9`, from `1405d5901`, with
  `b164e7a0` (`273f52bc6`: sequences, waits, click deadline, pilot) and
  `806dd8b9` (`6df53c955`: pointer modes, settings) merged as `6dc51e1f4` and
  `ab3e08e33`. Every other part is an ancestor of one of these two. The pointer
  path now runs on its clock inside the single gesture deadline.
- Linux 6.14.0-36-generic x64, Intel Core i9-14900K, Node 22.23.2,
  Electron 45.3.2, Chromium 156.0.8078.100, headless Ozone 1920 × 1080 without
  `DISPLAY` or `WAYLAND_DISPLAY`. The machine was shared with other work. Windows
  and macOS were not measured. The hidden host is a virtual window state, not OS
  occlusion.
- Claude Code 2.1.340 and codex-cli 0.177.3 on the host's existing sign-ins.

## Objectives

| Objective | Result |
|---|---|
| Single effect per click | 12,000 of 12,000 clicks over five passes, 360 of 360 journeys |
| Errors under 1 % | 0 errors, 0 timeouts, 0 late effects, 0 duplicate publications |
| Click median and p95 under 200 ms (Fast, default) | 58.41 ms and 84.55 ms |
| Calls and cost per success | Journey: 10 MCP calls one step at a time, 2 with `run_sequence` |
| Human reference | Keystroke-Level estimate 30.46 s; the fixture page times a person |
| Sonnet against Haiku 5.5 | Measured: see the pilot section |
| Terra | Not measured: the Codex plan was at its usage limit (reset 16:14) |
| Luna | Not measured: no backend on this install lists it |
| Late-click control in the bench | Vacuous: no click expired; covered by unit tests only |

## Clicks

Eight concurrent lanes, 2,400 clicks per pass, every cell complete (100 / 100),
420 s admission. Same command as the click bench, one pass per mode.

| Pass | Median | p95 | Sum | Wall | Single effects | Errors | Late |
|---|---:|---:|---:|---:|---:|---:|---:|
| Reference, natural pointer on (before) | 871.68 | 10471.11 | 2547098.69 | 439592.96 | 1290 / 1290 | 12 | 0 |
| Reference, natural pointer off (before) | 17.3 | 42.87 | 48912.66 | 38895.63 | 2400 / 2400 | 0 | 0 |
| Fast | 58.41 | 84.55 | 114082.61 | 40462.15 | 2400 / 2400 | 0 | 0 |
| Fast, hidden hosts repeat | 57.94 | 84.91 | 116783.36 | 32945.36 | 2400 / 2400 | 0 | 0 |
| Fast, expiry check on | 55.7 | 84.8 | 114154.3 | 40688.46 | 2400 / 2400 | 0 | 0 |
| Instant | 23.38 | 39.48 | 59564.61 | 40499.25 | 2400 / 2400 | 0 | 0 |
| Natural | 256.41 | 611.73 | 707058.63 | 189162.73 | 2400 / 2400 | 0 | 0 |

Times in ms. "Pointer off" is now Instant (`TIMON_BROWSER_NATURAL_POINTER=0`), "on" is Natural.

| Host / selector / distance | Fast median | Fast p95 | Instant median | Natural median | Natural p95 |
|---|---:|---:|---:|---:|---:|
| hidden / uid / 48 px | 22.12 | 40.34 | 22.89 | 93.31 | 123.2 |
| hidden / uid / 1000 px | 21.47 | 38.28 | 22.62 | 92.71 | 122.48 |
| hidden / xy / 48 px | 19.87 | 31.92 | 20.35 | 89.25 | 121.12 |
| hidden / xy / 1000 px | 20 | 30.46 | 20.25 | 95.89 | 121.81 |
| shown / uid / 48 px | 74.77 | 86.83 | 23.93 | 399.26 | 430 |
| shown / uid / 1000 px | 74.36 | 87.95 | 23.08 | 595.81 | 622.13 |
| shown / xy / 48 px | 66.84 | 88.43 | 29.06 | 396.63 | 426.15 |
| shown / xy / 1000 px | 67.74 | 87.45 | 28.27 | 594.26 | 621.31 |

The Fast p95 is lower than in the pointer part's own run (187.12 ms): no
behaviour explains it, treat it as run-to-run spread on a shared machine. No move
took 500 ms or more in any pass.

### Late clicks

With `TIMON_CLICK_CHECK_EXPIRY=1` no click expired, so the bench checked nothing
about late effects. The deadline is covered on the joined branch by
`desktop/src/native-browser-concurrency.test.ts`: a gesture that expires in the
queue or during the clock-driven glide never presses, and a lost press or release
acknowledgement leaves one publication and an unknown outcome. That test needed
its fake window to answer the visibility questions the pointer mode now asks.

## Complete journey

[`browser-journey-bench.test.ts`](browser-journey-bench.test.ts) drives
[`browser-journey.fixture.html`](browser-journey.fixture.html): fill a title and
a body, open the file chooser, upload a small file, wait for the upload, wait for
Publish, publish, check. Four concurrent lanes (shown or hidden host, unit or
sequence), 30 journeys each, one pass per pointer mode. A run succeeds when the
page saw one publication, one attachment and the typed title.

- `unit`: `take_snapshot`, `fill` × 2, `click`, `list_pages`, `upload_file`,
  `wait_for` × 3, `click`: 10 MCP calls.
- `sequence`: `take_snapshot`, then one `run_sequence` of nine steps: 2 calls.

| Pointer | Host | Style | Success | Median | p95 | ms per success | Calls per success |
|---|---|---|---:|---:|---:|---:|---:|
| Fast | hidden | sequence | 30 / 30 | 344.93 | 373.42 | 344.03 | 2 |
| Fast | hidden | unit | 30 / 30 | 355.75 | 409.84 | 363.71 | 10 |
| Fast | shown | sequence | 30 / 30 | 451.93 | 468.76 | 444.57 | 2 |
| Fast | shown | unit | 30 / 30 | 453.76 | 506.2 | 452.7 | 10 |
| Instant | hidden | sequence | 30 / 30 | 340.94 | 361.4 | 342.85 | 2 |
| Instant | hidden | unit | 30 / 30 | 347.09 | 414.6 | 359.04 | 10 |
| Instant | shown | sequence | 30 / 30 | 328.32 | 376.01 | 335.42 | 2 |
| Instant | shown | unit | 30 / 30 | 336.75 | 387.6 | 343.18 | 10 |
| Natural | hidden | sequence | 30 / 30 | 491.1 | 574.33 | 495.95 | 2 |
| Natural | hidden | unit | 30 / 30 | 512.6 | 556.15 | 509.67 | 10 |
| Natural | shown | sequence | 30 / 30 | 1034.3 | 1118.54 | 1042.43 | 2 |
| Natural | shown | unit | 30 / 30 | 1065.19 | 1137.87 | 1067.88 | 10 |

The journey contains 150 ms of simulated transfer. Locally a sequence saves only
0.4 to 4 % of the browser time, because a stdio call costs a few milliseconds. What
it saves is the eight extra calls, and so eight model turns in a real agent loop;
model turn latency was not measured here, so no total in seconds is claimed.

### Human reference

A Keystroke-Level Model estimate for a skilled person (6 decisions × 1.35 s,
6 pointings with a click × 1.3 s, 52 characters × 0.28 s) gives 30.46 s for the
same journey, against 0.33 to 1.07 s of browser time for the agent. This is a
model, not a measurement. To time a real person, open
`orchestrator/tests/browser-journey.fixture.html` in any browser: its clock starts
on the first interaction and stops on Publish.

## Navigation pilot models

[`browser-pilot-models.bench.mjs`](browser-pilot-models.bench.mjs) sends twelve
synthetic link or tab decisions (synonyms, a typo, French captions, twelve
candidates, an injected caption, an ambiguous and a missing destination) to each
model with the provider's minimal, tool-free launch and the pilot's instructions
and schema. A pick counts as right only within the pilot's 8 s and under its
output threshold; every error is a hand-back to the agent in the product. Costs
are the API-equivalent figures Claude Code reports; nothing is billed per token on
a subscription.

| Launch | Requested | Served | Right | Wrong picks | Hand-backs | Median | p95 | USD per right | Tokens per right |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| Plan mode, 128 tokens, 1 turn (before) | Haiku | Sonnet 5.5 | 5 / 12 | 0 | 7 | 2052.5 | 3621.06 | n/a | 4952.6 |
| dontAsk, 128 tokens, 1 turn | Sonnet | Sonnet 5.5 | 1 / 24 | 0 | 23 | 1762.94 | 2069.21 | n/a | 3126 |
| dontAsk, 128 tokens, 1 turn | Haiku | Haiku 5.5 | 5 / 24 | 0 | 19 | 5242.26 | 5906.51 | n/a | 9790 |
| dontAsk, 512 tokens, 3 turns (now) | Sonnet | Sonnet 5.5 | 24 / 24 | 0 | 0 | 2444.47 | 3525.47 | 0.00295 | 6036 |
| dontAsk, 512 tokens, 3 turns (now) | Haiku | Haiku 5.5 | 23 / 24 | 0 | 1 | 2051.26 | 2715.76 | 0.000216 | 4434 |

Times in ms. "n/a": a run with errors reports no complete cost.

Three defects came out of it, fixed on this branch:

1. `10a30ad7a`: in plan mode Claude Code answers with Sonnet whatever `--model`
   asks. A Haiku sub-agent or pilot ran on Sonnet: on one decision, 0.02326 USD
   against 0.0008 USD. The minimal launch now uses `dontAsk`.
2. `83074dfd1`: a schema is answered through the CLI's StructuredOutput tool,
   which needs turns of its own; with one turn Sonnet ended on `error_max_turns`
   23 times in 24. A schema launch now gets three turns.
3. `dce57dc0c`: thinking counts as output; at 128 tokens Haiku was cut off 16
   times in 24. The pilot now accepts 512. The remaining Haiku failure used 768
   tokens over three turns and was a safe hand-back.

No configuration produced a wrong suggestion. Haiku 5.5 answers as well as
Sonnet on these cases, 0.4 s faster at the median and about 14 times cheaper per
right answer.

Not compared: `gpt-6.1-terra` refused every call with the Codex plan's usage
limit (reset announced for 16:14), and buying credits was out of scope. No backend
lists a Luna model. Both stay to measure with the same command.

## Replay

```bash
(
cd orchestrator || exit 1
for pointer in fast instant natural; do
  env -u DISPLAY -u WAYLAND_DISPLAY NODE_ENV=test TIMON_HOME="$(mktemp -d)" \
    TIMON_RESOURCE_GUARD_ENABLED=0 TIMON_ELECTRON_SMOKE_HEADLESS=1 \
    TIMON_TEST_TIMEOUT_MS=560000 TIMON_JOURNEY_BENCH=1 TIMON_JOURNEY_RUNS=30 \
    TIMON_BROWSER_POINTER_MODE="$pointer" npm test -- tests/browser-journey-bench.test.ts || exit 1
done
TIMON_PILOT_MODEL_BENCH=1 TIMON_PILOT_CONCURRENCY=2 \
  node tests/browser-pilot-models.bench.mjs claude:sonnet claude:haiku codex:gpt-6.1-terra
)
```

The click passes use the command in `browser-click-bench.md`, with
`TIMON_CLICK_REPEAT=1` or `TIMON_CLICK_CHECK_EXPIRY=1` for the two variants.
`TIMON_PILOT_MAX_OUTPUT`, `TIMON_PILOT_MAX_TURNS` and
`TIMON_PILOT_CLAUDE_MODE=plan` reproduce the launches before the fixes.

## Limits

- Linux only, one machine shared with other work. No Windows or macOS figure.
- The journey has one shape and no network; the pilot cases are twelve, run twice.
- No real agent loop: model latency between calls is not in the journey times.
- Late clicks are covered by unit tests, not by an expiry in the bench.
- `press_key` and `fill` now share the click's single gesture deadline (and its unknown-outcome barrier);
  the bench does not time them.
