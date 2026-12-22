/** Driven by agents-canvas-frames.mjs. Only run inside a headless Electron child. */
import { writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { busyShare, median, summariseFrames } from './canvas-witness.mjs';

const cfg = JSON.parse(process.env.TIMON_BENCH_CONFIG ?? '{}');
if (!cfg.out || app.commandLine.getSwitchValue('ozone-platform') !== 'headless') app.exit(2);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SCENARIO_MS = { rest: 5000, pan: 3000, moveIn: 1500, hold: 2000 };
const startup = setTimeout(() => { console.error('bench: canvas did not start'); app.exit(3); }, 20000);
const deadline = setTimeout(() => { console.error('bench: total time exceeded'); app.exit(3); }, cfg.timeoutMs);

app.disableHardwareAcceleration();
app.setPath('userData', cfg.out);
app.commandLine.appendSwitch('lang', 'en-US');
// Electron waits for its ESM entry point to finish loading before emitting ready.
app.whenReady().then(benchmark).catch((error) => {
  console.error(error);
  app.exit(1);
});

async function benchmark() {
  const win = new BrowserWindow({
    width: cfg.width, height: cfg.height, show: true, useContentSize: true,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  const wc = win.webContents;
  wc.on('render-process-gone', (_event, details) => { console.error(`bench: renderer gone (${details.reason})`); app.exit(4); });
  wc.on('console-message', (details) => {
    console.error('renderer:', details.level, details.message.slice(0, 400));
  });
  const run = (js) => wc.executeJavaScript(js, true);
  await wc.loadFile(join(cfg.out, 'index.html'));
  const dbg = wc.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Performance.enable');
  const metrics = async () => Object.fromEntries((await dbg.sendCommand('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

  async function waitFor(label, js, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await run(js)) return;
      await sleep(250);
    }
    console.error(await run('document.body.innerText.slice(0, 150)'));
    throw new Error(`bench: timed out waiting for ${label}`);
  }

  await waitFor('the canvas nodes', "document.querySelectorAll('#nodes g.node').length > 20");
  await run('window.unfold()');
  await waitFor('151 unfolded nodes', "document.querySelectorAll('#nodes g.node').length === 151");
  clearTimeout(startup);
  await sleep(6000);

  const mouse = (type, x, y, extra = {}) => wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), ...extra });
  const drag = { modifiers: ['leftButtonDown'] };
  const STEP_MS = 16;

  /** Runs `step(progress)` about every frame for `ms`. */
  async function over(ms, step) {
    const t0 = performance.now();
    for (let now = t0; now - t0 < ms; now = performance.now()) {
      await step((now - t0) / ms);
      await sleep(STEP_MS);
    }
  }

  const gestures = {
    rest: async () => { await sleep(SCENARIO_MS.rest); return {}; },
    async pan() {
      const from = await run('window.__benchEmpty()');
      if (!from) throw new Error('bench: no empty spot on the canvas to pan from');
      const before = await run("document.getElementById('viewport').getScreenCTM().e");
      mouse('mouseMove', from.x, from.y);
      mouse('mouseDown', from.x, from.y, { button: 'left', clickCount: 1 });
      // A round trip: the view ends where it began, so the scenarios stay comparable.
      let travel = 0;
      await over(SCENARIO_MS.pan, async (p) => {
        mouse('mouseMove', from.x + 220 * Math.sin(p * 2 * Math.PI), from.y + 140 * Math.sin(p * 4 * Math.PI), drag);
        if (!travel && p > 0.25) travel = Math.abs(await run("document.getElementById('viewport').getScreenCTM().e") - before);
      });
      mouse('mouseMove', from.x, from.y, drag);
      mouse('mouseUp', from.x, from.y, { button: 'left', clickCount: 1 });
      if (travel < 100) throw new Error('bench: viewport did not pan');
      return { panPx: Math.round(travel) };
    },
    async attach() {
      const from = await run(`window.__benchCenter(${JSON.stringify(cfg.dragged)})`);
      const to = await run(`window.__benchCenter(${JSON.stringify(cfg.hub)})`);
      if (!from || !to) throw new Error(`bench: ${cfg.dragged} or ${cfg.hub} is not on the canvas`);
      mouse('mouseMove', from.x, from.y);
      mouse('mouseDown', from.x, from.y, { button: 'left', clickCount: 1 });
      // The app freezes the target positions at pointer-down, even during a push.
      const where = (p) => ({ x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p });
      await over(SCENARIO_MS.moveIn, async (p) => { const at = where(p); mouse('mouseMove', at.x, at.y, drag); });
      const holdStart = await run('performance.now()');
      let last = to;
      let jitter = 0;
      await over(SCENARIO_MS.hold, async () => {
        jitter = (jitter + 1) % 4;
        last = { x: to.x + (jitter < 2 ? 1 : -1), y: to.y };
        mouse('mouseMove', last.x, last.y, drag);
      });
      const state = await run('window.__bench.target()');
      mouse('mouseUp', last.x, last.y, { button: 'left', clickCount: 1 });
      if (state.count !== 1 || state.workspace !== 'ws-06' || !state.ring) {
        throw new Error('bench: wrong drop target ' + JSON.stringify(state));
      }
      return { ...state, holdStart };
    },
  };

  async function emulate({ dark, reduced }) {
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await run(`document.documentElement.className = '${dark ? 'dark' : 'light'}'; true`);
    if (await run("matchMedia('(prefers-reduced-motion: reduce)').matches") !== reduced) throw new Error('bench: motion emulation failed');
    await sleep(500);
  }

  async function measure(scenario, halos, dark, reduced) {
    await run(`document.getElementById('halos').style.display = '${halos ? '' : 'none'}'`);
    const before = await metrics();
    await run('window.__bench.start()');
    const { holdStart, ...extra } = await gestures[scenario]();
    const data = await run('window.__bench.stop()');
    const after = await metrics();
    const frames = summariseFrames(data.stamps);
    const duration = SCENARIO_MS[scenario] ?? SCENARIO_MS.moveIn + SCENARIO_MS.hold;
    if (frames.seconds * 1000 < duration * 0.9) throw new Error('bench: incomplete frame sample');
    if (scenario === 'attach') {
      extra.hold = summariseFrames(data.stamps.filter((stamp) => stamp >= holdStart));
      // globals.css caps transitions at 0.01 ms, serialized by Chromium as 1e-05s.
      const transitionSeconds = parseFloat(extra.transition);
      if (extra.visible !== halos || extra.blend !== (dark ? 'screen' : 'multiply')
        || !Number.isFinite(transitionSeconds) || (transitionSeconds <= 0.00001) !== reduced
        || extra.animation !== (reduced ? 'none' : 'attach-pulse')) {
        throw new Error('bench: unexpected rendering ' + JSON.stringify(extra));
      }
      await waitFor('the drop confirmation', `window.drops === ${extra.drops + 1}`, 1500);
    } else if (await run('window.__bench.target().count')) {
      throw new Error('bench: unexpected active halo outside a drag');
    }
    return {
      scenario, halos, ...frames,
      busy: busyShare(before, after, after.Timestamp - before.Timestamp),
      longTasks: { count: data.tasks.length, totalMs: Math.round(data.tasks.reduce((a, b) => a + b, 0)), maxMs: Math.round(Math.max(0, ...data.tasks)) },
      ...extra,
    };
  }

  const fixture = await run(`({
    nodes: document.querySelectorAll('#nodes g.node').length,
    links: document.querySelectorAll('#links .link').length,
    haloItems: document.querySelectorAll('#halos .ws-halo').length,
    haloElements: document.querySelectorAll('#halos *').length,
    window: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
  })`);
  console.log(fixture);
  // The main agent and the ten workspace leads are independent roots.
  if (fixture.nodes !== 151 || fixture.links !== 140 || fixture.haloItems !== 10 || fixture.window.width !== cfg.width || fixture.window.height !== cfg.height) {
    throw new Error('bench: unexpected canvas dimensions or topology');
  }

  const runs = [];
  for (const dark of [true, false]) {
    for (const reduced of [false, true]) {
      await emulate({ dark, reduced });
      const theme = dark ? 'dark' : 'light';
      const motion = reduced ? 'reduced' : 'normal';
      for (let i = 0; i < cfg.repeat; i++) {
        // Reverse the control order on the second pass to limit warm-up bias.
        for (const [scenario, halos] of [['rest', true], ['pan', true], ['attach', i % 2 === 0], ['attach', i % 2 !== 0]]) {
          const result = { theme, motion, ...(await measure(scenario, halos, dark, reduced)), repeat: i + 1 };
          runs.push(result);
          console.log(`  ${theme}/${motion} ${scenario}${halos ? '' : '-no-halos'}#${i + 1}: ${result.fps} fps, p95 ${result.p95} ms, max ${result.max} ms, ${result.long} long`);
          await sleep(scenario === 'attach' ? 2500 : 400);
        }
      }
    }
  }

  const gpu = await app.getGPUInfo('basic').catch(() => null);
  const summary = [];
  for (const { theme, motion, scenario, halos } of runs.filter((run) => run.repeat === 1)) {
    const samples = runs.filter((r) => r.theme === theme && r.motion === motion && r.scenario === scenario && r.halos === halos);
    summary.push({
      theme, motion, scenario, halos,
      fps: median(samples.map((s) => s.fps)),
      p95: median(samples.map((s) => s.p95)),
      stallsTotal: samples.reduce((sum, s) => sum + s.stalls, 0),
      longTotal: samples.reduce((sum, s) => sum + s.long, 0),
      busyPct: median(samples.map((s) => s.busy.task)),
      holdFps: scenario === 'attach' ? median(samples.map((s) => s.hold.fps)) : null,
    });
  }
  console.table(summary);
  const report = {
    when: new Date().toISOString(),
    env: {
      electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform,
      cpus: cpus().length, loadBefore: cfg.loadBefore, loadAfter: loadavg()[0],
      gpu: gpu?.auxAttributes?.glRenderer ?? gpu?.gpuDevice?.[0]?.deviceString ?? 'unknown',
      gpuStatus: app.getGPUFeatureStatus(),
      headless: true,
    },
    fixture, durationsMs: SCENARIO_MS,
    summary, runs,
  };
  writeFileSync(join(cfg.out, 'report.json'), JSON.stringify(report, null, 2));
  clearTimeout(deadline);
  app.exit(0);
}
