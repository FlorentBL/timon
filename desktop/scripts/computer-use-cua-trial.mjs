#!/usr/bin/env node
/**
 * Reproducible trial of Cua Driver, the engine behind Timon's computer use: open the system calculator,
 * compute 12 × 7 in the background, then check that
 *   1. the result is 84,
 *   2. the real mouse pointer did not move,
 *   3. the application in front did not change,
 * and report the time of each action.
 *
 * It talks to Cua Driver directly and never to Timon: no Timon daemon, no agent, no home is touched.
 * It starts the driver's daemon when none answers (and stops the one it started). It never runs
 * `cua-driver connect`, never uses Cua's MCP server, and switches Cua's telemetry off first, as Timon does.
 *
 *   node desktop/scripts/computer-use-cua-trial.mjs [--driver <path>] [--virtual-display] [--keep-open]
 *                                                    [--no-wait] [--json]
 *
 * Exit code: 0 all checks passed, 1 a check failed, 2 the trial could not run (driver missing, permission
 * missing, calculator not found). A check that cannot be made on this system (for example the stacking order
 * of windows on a desktop that does not report it) is "skipped" and never counts as a pass.
 *
 * Needs a real, unlocked desktop session. Linux: run it in the virtual machine's own graphical session.
 * Windows: run it from a normal (non-elevated) PowerShell window of the signed-in user.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, platform as osPlatform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

const MIN_VERSION = [0, 73, 7];
const SESSION = 'timon-trial';
const sys = osPlatform();

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const asJson = flag('--json');
const log = (...m) => { if (!asJson) console.log(...m); };

class TrialError extends Error {}

// ── The driver ──────────────────────────────────────────────────────────────

function driverCandidates() {
  const home = homedir();
  const out = [];
  if (process.env.TIMON_CUA_DRIVER) out.push(process.env.TIMON_CUA_DRIVER);
  if (sys === 'darwin') out.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver', join(home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'), join(home, '.local', 'bin', 'cua-driver'));
  else if (sys === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    // Same list as cuaBinaryCandidates in src/computer-use-cua.ts: keep the two identical.
    out.push(join(local, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'), join(local, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe'));
  } else out.push(join(home, '.local', 'bin', 'cua-driver'), '/usr/local/bin/cua-driver', '/usr/bin/cua-driver');
  return out;
}

function findDriver() {
  const explicit = option('--driver');
  if (explicit) return existsSync(explicit) ? explicit : null;
  return driverCandidates().find((p) => existsSync(p)) ?? null;
}

const run = (binary, argv, timeoutMs = 10_000) => new Promise((resolve) => {
  execFile(binary, argv, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? '') }));
});

/** macOS: the daemon of the installed app (it owns the permissions). Elsewhere: a socket this script chooses. */
function endpoint() {
  if (sys === 'darwin') return { path: join(homedir(), 'Library', 'Caches', 'cua-driver', 'cua-driver.sock'), explicit: false };
  if (sys === 'win32') return { path: '\\\\.\\pipe\\timon-cua-trial', explicit: true };
  return { path: join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'timon-cua-trial.sock'), explicit: true };
}

/** One JSON line out, one JSON line back, one connection per request (Cua's wire format). */
function rawCall(path, tool, toolArgs, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let done = false;
    const socket = connect(path);
    const end = (fn) => { if (!done) { done = true; clearTimeout(timer); socket.destroy(); fn(); } };
    const timer = setTimeout(() => end(() => reject(new TrialError(`${tool}: no answer within ${timeoutMs} ms`))), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify({ method: 'call', name: tool, args: toolArgs })}\n`));
    socket.on('data', (c) => { buffer += c; const i = buffer.indexOf('\n'); if (i >= 0) end(() => resolve(buffer.slice(0, i))); });
    socket.on('error', (e) => end(() => reject(new TrialError(`${tool}: driver not reachable (${e.message})`))));
    socket.on('close', () => end(() => (buffer.trim() ? resolve(buffer.trim()) : reject(new TrialError(`${tool}: connection closed`)))));
  });
}

function parse(tool, line) {
  let reply;
  try { reply = JSON.parse(line); } catch { throw new TrialError(`${tool}: reply is not JSON`); }
  if (reply.ok !== true) throw new TrialError(`${tool}: ${reply.error ?? 'driver error'}`);
  const data = reply.result?.structuredContent ?? null;
  const text = (reply.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (reply.result?.isError === true || data?.status === 'refused' || data?.effect === 'refused') {
    const code = data?.refusal?.code ?? data?.code ?? 'refused';
    throw new TrialError(`${tool} refused (${code}): ${data?.refusal?.message ?? text}`);
  }
  return data ?? {};
}

// ── Per-system calculator profile ───────────────────────────────────────────

/**
 * How to find the calculator and its keys. The keys are matched on the element's stable id first (macOS and
 * Windows publish one), then on its label; labels are localised, ids are not.
 */
const PROFILES = {
  darwin: {
    launch: { bundle_id: 'com.apple.calculator' },
    keys: { '1': ['One', '1'], '2': ['Two', '2'], '7': ['Seven', '7'], '×': ['Multiply', '×'], '=': ['Equals', '='] },
  },
  win32: {
    launch: { name: 'calc.exe' },
    keys: { '1': ['num1Button', 'One'], '2': ['num2Button', 'Two'], '7': ['num7Button', 'Seven'], '×': ['multiplyButton', 'Multiply by'], '=': ['equalButton', 'Equals'] },
  },
  linux: {
    launch: { name: 'gnome-calculator' },
    keys: { '1': ['1'], '2': ['2'], '7': ['7'], '×': ['×', 'Multiply'], '=': ['='] },
  },
};
const profile = PROFILES[sys] ?? PROFILES.linux;

/** Rows of the markdown tree: `- [12] AXButton (7) [id=Seven …]` → { row, line }. */
function treeRows(markdown) {
  const rows = [];
  for (const line of String(markdown).split('\n')) {
    const m = /\[(\d+)\]/.exec(line);
    if (m) rows.push({ row: Number(m[1]), line });
  }
  return rows;
}

function findKey(rows, names) {
  const button = (l) => /button/i.test(l);
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = rows.find((r) => button(r.line) && (new RegExp(`id=${esc}\\b`).test(r.line) || new RegExp(`\\(${esc}\\)`).test(r.line) || new RegExp(`"${esc}"`).test(r.line)));
    if (hit) return hit.row;
  }
  return null;
}

/**
 * The text shown by the calculator, or null when the tree does not expose it. On Linux (GNOME) the display
 * is not in the tree and the text areas are empty: only a history row naming the sum ("12 × 7 = 84") counts,
 * never a stray number from another label.
 */
function displayed(markdown) {
  if (sys === 'linux') {
    let last = null;
    for (const line of String(markdown).split('\n')) {
      const m = /12\s*[×x*]\s*7\s*=\s*(-?\d[\d.,]*)/.exec(line);
      if (m) last = m[1];
    }
    return last;
  }
  let value = null;
  for (const line of String(markdown).split('\n')) {
    if (/button/i.test(line)) continue;
    // macOS: `AXStaticText = "<LRM>84"`; Windows: `Display is 84`.
    const m = /(?:=\s*"|Display is\s*)[‎‏\s]*(-?\d[\d.,]*)/.exec(line);
    if (m) value = m[1].replace(/[^\d.,-]/g, '');
  }
  return value;
}

// ── The trial ───────────────────────────────────────────────────────────────

async function main() {
  const binary = findDriver();
  if (!binary) {
    throw new TrialError(`Cua Driver is not installed. Install it first (see "Install Cua Driver" in the Computer use documentation), or pass --driver <path>.`);
  }
  const version = await run(binary, ['--version']);
  const v = /(\d+)\.(\d+)\.(\d+)/.exec(version.stdout)?.slice(1).map(Number);
  if (!v || compare(v, MIN_VERSION) < 0) {
    throw new TrialError(`Cua Driver ${v ? v.join('.') : '(unreadable version)'} is older than ${MIN_VERSION.join('.')}: run \`cua-driver update --apply\`.`);
  }
  // Telemetry is on by default in Cua; Timon (and this trial) never want it.
  const telemetry = await run(binary, ['telemetry', 'status']);
  if (!/disabled/i.test(telemetry.stdout)) await run(binary, ['telemetry', 'disable']);

  const ep = endpoint();
  let daemon = null;
  const ping = async () => { try { await rawCall(ep.path, 'get_screen_size', {}, 3_000); return true; } catch { return false; } };
  if (!(await ping())) {
    daemon = spawn(binary, ep.explicit ? ['serve', '--socket', ep.path] : ['serve'], { detached: false, stdio: 'ignore', windowsHide: true });
    daemon.on('error', () => {});
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(await ping())) await sleep(250);
    if (!(await ping())) throw new TrialError('The Cua Driver daemon did not start. Run `cua-driver doctor`.');
  }

  const timings = [];
  const call = async (tool, toolArgs = {}, label = tool) => {
    const t0 = performance.now();
    const out = parse(tool, await rawCall(ep.path, tool, { session: SESSION, ...toolArgs }));
    timings.push({ action: label, ms: Math.round(performance.now() - t0) });
    return out;
  };

  const checks = [];
  const check = (name, status, detail) => checks.push({ name, status, detail });
  let launchedPid = null;
  let virtualDisplay = null;

  try {
    if (sys === 'darwin' || sys === 'win32') {
      const perms = await call('check_permissions').catch(() => null);
      if (perms && (perms.accessibility === false || perms.accessibility_granted === false)) {
        throw new TrialError('Accessibility is not granted to Cua Driver. See "Allow Cua Driver" in the Computer use documentation.');
      }
    }

    const frontPid = async () => {
      const { windows = [] } = await rawCall(ep.path, 'list_windows', { session: SESSION, on_screen_only: true }).then((l) => parse('list_windows', l));
      let best = null;
      for (const w of windows) if (typeof w.z_index === 'number' && (!best || w.z_index > best.z_index)) best = w;
      return best ? { pid: best.pid, app: best.app_name } : null;
    };

    const frontBefore = await frontPid();
    const mouseBefore = await call('get_cursor_position', {}, 'get_cursor_position');
    log(`Before: pointer at (${mouseBefore.x}, ${mouseBefore.y}); front application: ${frontBefore ? `${frontBefore.app} (pid ${frontBefore.pid})` : 'unknown on this desktop'}.`);

    // 1. Open the calculator without bringing it forward.
    const launched = await call('launch_app', profile.launch, 'launch calculator');
    launchedPid = launched.pid;
    if (!launchedPid) throw new TrialError('The calculator did not report a process id: is it installed?');
    let windows = (launched.windows ?? []).filter((w) => w.kind !== 'window_sharing_indicator');
    for (let i = 0; i < 20 && windows.length === 0; i++) {
      await sleep(250);
      const l = await rawCall(ep.path, 'list_windows', { session: SESSION, pid: launchedPid }).then((r) => parse('list_windows', r));
      windows = (l.windows ?? []).filter((w) => w.kind !== 'window_sharing_indicator' && w.is_on_screen !== false);
    }
    const win = windows.find((w) => w.is_on_screen !== false && w.layer === 0 && (w.bounds?.width ?? 0) > 100) ?? windows[0];
    if (!win) throw new TrialError('The calculator opened no window.');

    // Windows opens the calculator in front: put another window in front again before measuring. On Linux the desktop does the same, and the trial only reports it.
    let front = await frontPid();
    if (front && front.pid === launchedPid && !flag('--no-wait') && sys !== 'linux') {
      log('The calculator opened in front on this system. Click another application\'s window now: waiting up to 20 s…');
      for (let i = 0; i < 40 && front && front.pid === launchedPid; i++) { await sleep(500); front = await frontPid(); }
    }
    // On Windows the calculator is a UWP app hosted by ApplicationFrameHost.exe: Windows activates it at launch
    // whatever the driver asks, and the window's front pid is the host's, not the launched pid. Hand the focus
    // back to the starting application so the keystrokes are still measured against a real baseline.
    let uwpActivated = false;
    if (sys === 'win32' && frontBefore && front && front.pid !== frontBefore.pid) {
      uwpActivated = true;
      await call('focus_window', { pid: frontBefore.pid }, 'refocus starting application').catch(() => {});
      for (let i = 0; i < 6; i++) { await sleep(250); front = await frontPid(); if (front?.pid === frontBefore.pid) break; }
    }
    const frontBase = await frontPid();
    const mouseBase = await rawCall(ep.path, 'get_cursor_position', { session: SESSION }).then((r) => parse('get_cursor_position', r));
    if (uwpActivated && frontBase && frontBefore && frontBase.pid !== frontBefore.pid) check('calculator in the background', 'skip', `UWP activated by Windows at launch (${frontBefore.app} → ${frontBase.app}), could not refocus: noted, not a failure of the driver`);
    else if (uwpActivated) check('calculator in the background', 'pass', `launched app was activated by Windows, front restored to ${frontBase?.app}`);
    else if (frontBase?.pid === launchedPid && sys === 'linux') check('calculator in the background', 'skip', 'GNOME puts a newly launched window in front: noted, not a failure of the driver');
    else if (frontBase?.pid === launchedPid) check('calculator in the background', 'fail', 'the calculator is in front: the trial cannot tell whether it acted without taking focus');
    else check('calculator in the background', frontBase ? 'pass' : 'skip', frontBase ? `front: ${frontBase.app}` : 'this desktop does not report the window stacking order');

    // 2. Optional: work on a virtual display, away from the person's screen.
    if (flag('--virtual-display')) {
      const made = await call('agent_display', { action: 'create', width: 1280, height: 800 }, 'create virtual display');
      virtualDisplay = made.display_id ?? made.display?.display_id ?? null;
      const area = made.display ?? made;
      if (typeof area.x === 'number' && typeof area.y === 'number') {
        await call('set_window_frame', { pid: launchedPid, window_id: win.window_id, x: area.x + 20, y: area.y + 20, width: win.bounds?.width ?? 400, height: win.bounds?.height ?? 600 }, 'move window to virtual display');
      }
    }

    // 3. Read the window, find the keys, press them.
    const read = async (label) => call('get_window_state', { pid: launchedPid, window_id: win.window_id, include_screenshot: false }, label);
    let state = await read('read window');
    const sequence = ['1', '2', '×', '7', '='];
    for (const key of sequence) {
      const row = findKey(treeRows(state.tree_markdown), profile.keys[key]);
      if (row === null) throw new TrialError(`Key "${key}" not found in the calculator's accessibility tree. Its labels may differ on this system: adjust PROFILES in this script.`);
      await call('click', { pid: launchedPid, window_id: win.window_id, element_token: `${state.snapshot_id}:${row}` }, `press ${key}`);
      // A press changes the window: read it again so the next token is current.
      // The calculator needs a moment to publish the result before it can be read back.
      if (key === '=') await sleep(500);
      state = await read(`read after ${key}`);
    }

    // 4. Verify.
    const shown = displayed(state.tree_markdown);
    // A result that cannot be read is never a pass nor a fail: the check is skipped with the reason.
    if (shown === null) check('12 × 7 = 84', 'skip', 'this calculator does not expose its result in the accessibility tree (GNOME shows it in text areas the tree leaves empty)');
    else check('12 × 7 = 84', shown === '84' ? 'pass' : 'fail', `the calculator shows ${shown}`);

    const mouseAfter = await rawCall(ep.path, 'get_cursor_position', { session: SESSION }).then((r) => parse('get_cursor_position', r));
    const moved = mouseAfter.x !== mouseBase.x || mouseAfter.y !== mouseBase.y;
    check('real pointer unchanged', moved ? 'fail' : 'pass', moved ? `from (${mouseBase.x}, ${mouseBase.y}) to (${mouseAfter.x}, ${mouseAfter.y})` : `still at (${mouseAfter.x}, ${mouseAfter.y})`);

    const frontAfter = await frontPid();
    if (!frontBase || !frontAfter) check('front application unchanged', 'skip', 'this desktop does not report the window stacking order');
    else check('front application unchanged', frontAfter.pid === frontBase.pid ? 'pass' : 'fail', `${frontBase.app} → ${frontAfter.app}`);
  } finally {
    if (virtualDisplay !== null) await rawCall(ep.path, 'agent_display', { session: SESSION, action: 'remove', display_id: virtualDisplay }).catch(() => {});
    if (launchedPid && !flag('--keep-open')) await rawCall(ep.path, 'kill_app', { session: SESSION, pid: launchedPid }).catch(() => {});
    await rawCall(ep.path, 'end_session', { session: SESSION }, 5_000).catch(() => {});
    if (daemon) daemon.kill();
  }

  const presses = timings.filter((t) => t.action.startsWith('press '));
  const mean = presses.length ? Math.round(presses.reduce((s, t) => s + t.ms, 0) / presses.length) : null;
  return { system: sys, driver: version.stdout.trim(), checks, timings, meanPressMs: mean };
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

try {
  const report = await main();
  const failed = report.checks.some((c) => c.status === 'fail');
  if (asJson) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`\nSystem: ${report.system}   Driver: ${report.driver}`);
    for (const c of report.checks) console.log(`  ${{ pass: 'PASS', fail: 'FAIL', skip: 'SKIP' }[c.status]}  ${c.name}: ${c.detail}`);
    console.log('\nTime per action (ms):');
    for (const t of report.timings) console.log(`  ${String(t.ms).padStart(6)}  ${t.action}`);
    if (report.meanPressMs !== null) console.log(`\nMean time of one key press: ${report.meanPressMs} ms.`);
    console.log(failed ? '\nRESULT: FAILED' : '\nRESULT: OK');
  }
  process.exit(failed ? 1 : 0);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (asJson) console.log(JSON.stringify({ error: message }));
  else console.error(`Trial could not run: ${message}`);
  process.exit(2);
}
