import '../src/test-home.js';
import './helpers/paid-license.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { cpus, release } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createBrowserProfile } from '../src/browser-profiles.js';
import { dbApi } from '../src/db.js';
import { missionLaneId } from '../src/native-browser-lanes.js';
import { callNativeBrowser } from '../src/native-browser-provider.js';
import { registerNativeBrowserRoutes } from '../src/plugins-bundled/browser-embedded/native-routes.js';
import { createDaemonAuthMiddleware } from '../src/plugins-bundled/http/auth.js';
import { issueMissionApiToken } from '../src/users/api-tokens.js';
import { createTestAccount } from './helpers/accounts.js';

const scenarios = ['html', 'spa', 'modal'] as const;
type Scenario = typeof scenarios[number];

function page(scenario: Scenario, distance: number) {
  const buttons = [0, distance].map((dx, i) =>
    `<button style="left:${84 + dx}px" data-index="${i}">Go ${i}</button>`).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body,dialog{margin:0;padding:0;border:0} dialog{width:100vw;height:100vh;max-width:none;max-height:none}
    button{position:fixed;top:184px;width:32px;height:32px;padding:0}
    </style><body>${scenario === 'modal' ? `<dialog>${buttons}<div contenteditable="true">Draft</div>
    <input type="file"><output></output></dialog>` : buttons}<main></main>
    <script>
    window.counts = [0,0];
    const dialog = document.querySelector('dialog');
    if(dialog) dialog.showModal();
    const main = document.querySelector('main');
    const render = () => main.replaceChildren(...Array.from({length:100}, (_,i) => {
      const row = document.createElement('div'); row.textContent = 'Row ' + i; return row;
    }));
    if('${scenario}' === 'spa') {
      render();
      document.addEventListener('pointermove', () => { main.firstChild.textContent = performance.now(); });
    }
    document.addEventListener('click', e => {
      if (!e.isTrusted || !e.target.matches('button')) return;
      const i = Number(e.target.dataset.index);
      if ('${scenario}' === 'spa') {
        history.replaceState({}, '', '#' + i); render();
        e.target.replaceWith(e.target.cloneNode(true));
      }
      if(dialog) {
        const editor = dialog.querySelector('[contenteditable]');
        editor.textContent = 'Draft ' + i;
        const transfer = new DataTransfer();
        transfer.items.add(new File([editor.textContent], 'mock.txt'));
        const upload = dialog.querySelector('input');
        upload.files = transfer.files;
        upload.dispatchEvent(new Event('change', {bubbles:true}));
        dialog.querySelector('output').value = upload.files[0].name;
      }
      window.counts[i]++;
      window.effectAt = Date.now();
    });
    window.ready = '${scenario}';
    </script>`;
}

interface Span {
  clickId: string; layer: 'electron' | 'daemon' | 'mcp'; action: string; queueMs: number; ms: number;
  cdp: { method: string; ms: number; atMs: number }[];
}
interface Sample {
  ms: number; single: boolean; error: boolean; queue: number; moves: number; moveMs: number;
  press: number; release: number; lookup: number; input: number; lateMs: number; slowMoves: number;
  startMs: number; returnMs: number; daemonMs: number; mcpMs: number;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const round = (n: number) => Math.round(n * 100) / 100;
function stats(samples: Sample[]) {
  const durations = samples.map(s => s.ms).sort((a,b) => a-b);
  const n = samples.length;
  if (!n) return { n };
  const average = (field: keyof Sample) => round(sum(samples.map(s => Number(s[field]))) / n);
  const single = samples.filter(s => s.single).length;
  return { n, median: round((durations[(n - 1) >> 1]! + durations[n >> 1]!) / 2),
    p95: round(durations[Math.ceil(.95 * n) - 1]!), total: round(sum(durations)),
    single, singlePct: round(100 * single / n),
    errors: samples.filter(s => s.error).length, late: samples.filter(s => s.lateMs > 0).length,
    queue: average('queue'), moves: average('moves'), moveMs: average('moveMs'), press: average('press'),
    release: average('release'), lookup: average('lookup'), input: average('input'), lateMs: average('lateMs'),
    slowMoves: average('slowMoves'), startMs: average('startMs'), returnMs: average('returnMs'),
    daemonMs: average('daemonMs'), mcpMs: average('mcpMs') };
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

const enabled = process.env.TIMON_CLICK_BENCH === '1' && process.platform === 'linux'
  && process.env.TIMON_ELECTRON_SMOKE_HEADLESS === '1';
test('click baseline through stdio, mission routes, private provider and real headless Electron', { skip: !enabled }, async t => {
  // A daemon-only checkout can run the normal tests without desktop dependencies.
  const { smokeArgs, smokeElectron, smokeEnv } = await import('../../desktop/src/electron-binary.fixture.js');
  const { writeEngine } = await import('../../desktop/src/native-browser-smoke.fixture.js');
  const started = performance.now();
  const target = Number(process.env.TIMON_CLICK_SAMPLES ?? 100);
  const pointer = process.env.TIMON_BROWSER_POINTER_MODE ?? process.env.TIMON_BROWSER_NATURAL_POINTER ?? 'fast';
  assert.ok(Number.isInteger(target) && target >= 1 && target <= 100);
  assert.ok(['fast', 'instant', 'natural', '1', '0'].includes(pointer));
  const budgetMs = Math.min(450_000, Number(process.env.TIMON_CLICK_BUDGET_MS ?? 420_000));
  assert.ok(budgetMs > 0);
  assert.ok(Number(process.env.TIMON_TEST_FILE_TIMEOUT_MS ?? Infinity) >= budgetMs + 100_000,
    'Allow time for an in-flight click and its effect check. Set TIMON_TEST_TIMEOUT_MS=560000.');
  const home = process.env.TIMON_HOME!;
  const spans = new Map<string, Span[]>();
  function collect(line: string) {
    if (!line.startsWith('{"clickId":')) return;
    if (process.env.TIMON_CLICK_SPANS === '1') console.log('SPAN', line);
    const span: Span = JSON.parse(line);
    const group = spans.get(span.clickId) ?? [];
    group.push(span);
    spans.set(span.clickId, group);
    return span;
  }
  const original = console.error;
  t.mock.method(console, 'error', (line: string, ...args: unknown[]) => {
    if (typeof line !== 'string' || !collect(line)) original(line, ...args);
  });
  const previous = process.env.TIMON_BROWSER_CLICK_TIMING;
  process.env.TIMON_BROWSER_CLICK_TIMING = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.TIMON_BROWSER_CLICK_TIMING;
    else process.env.TIMON_BROWSER_CLICK_TIMING = previous;
  });
  const owner = createTestAccount(dbApi, { email: 'bench@example.test', name: 'Bench', passwordHash: 'unused' });
  const profiles = ['visible', 'hidden'].map(name => createBrowserProfile({ name, owner_user_id: owner.id }));
  const site = createServer((req, res) => {
    const [, scenario, length] = req.url!.split('/');
    res.setHeader('content-type', 'text/html');
    res.end(page(scenarios.find(s => s === scenario) ?? 'html', length === 'long' ? 1000 : 48));
  });
  const url = await listen(site);
  const app = express();
  app.use(createDaemonAuthMiddleware({ required: true, token: randomUUID() }), express.json());
  registerNativeBrowserRoutes(app, { laneMode: () => 'per-mission', maxLanes: () => 5 });
  const daemon = createServer(app);
  const origin = await listen(daemon);
  t.after(() => { daemon.close(); daemon.closeAllConnections(); site.close(); site.closeAllConnections(); });
  await writeEngine(home, { entries: ['native-browser', 'native-browser-server'] });
  const script = join(home, 'click.cjs');
  await copyFile(new URL('./browser-click.fixture.cjs', import.meta.url), script);
  const env = smokeEnv({ ...process.env, HIDDEN_PROFILE: profiles[1]!.id }, true);
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = spawn(smokeElectron(), smokeArgs(script, true), { cwd: home, env, timeout: budgetMs + 95_000 });
  const exited = once(electron, 'exit');
  t.after(async () => {
    electron.stdin.end();
    const timer = setTimeout(() => electron.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
  });
  const startup: string[] = [];
  createInterface({ input: electron.stderr }).on('line', line => {
    if (!collect(line) && startup.length < 6) startup.push(line);
  });
  const ready = createInterface({ input: electron.stdout });
  const [version] = await Promise.race([once(ready, 'line', { signal: AbortSignal.timeout(15_000) }),
    exited.then(() => ['Electron exited'])]);
  assert.match(version, /^READY/, startup.join('\n'));
  console.log('BENCH', version, process.version, process.platform, release(), process.arch, cpus()[0]?.model, { pointer, target, budgetMs });
  const heartbeat = setInterval(() => console.log('elapsedMs', round(performance.now() - started)), 30_000);
  t.after(() => clearInterval(heartbeat));

  async function lane(profileId: string, visibility: string, selector: string, length: string) {
    const id = randomUUID();
    dbApi.createMission(id, 'bench', 'test', undefined, owner.id);
    dbApi.setMissionBrowserProfile(id, profileId);
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url))], {
      env: { ...process.env, TIMON_ORCH_URL: origin, TIMON_API_TOKEN: issueMissionApiToken(id) },
      timeout: budgetMs + 80_000,
    });
    t.after(() => { child.kill(); });
    const output = createInterface({ input: child.stdout });
    const clickIds: string[] = [];
    createInterface({ input: child.stderr }).on('line', line => {
      const span = collect(line);
      if (span) clickIds.push(span.clickId);
    });
    let sequence = 0;
    async function rpc(name: string, args: object = {}) {
      const reply = once(output, 'line', { signal: AbortSignal.timeout(60_000) });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }) + '\n');
      const [line] = await reply;
      const { result } = JSON.parse(line) as { result: { isError?: boolean; content: { text: string }[] } };
      if (name !== 'click') assert.ok(!result.isError, 'fixture failed at ' + name);
      return result;
    }
    const direct = (action: string, params: object) => callNativeBrowser(profileId, { action, laneId: missionLaneId(id), ...params });
    await rpc('list_pages');
    const mode = [visibility, selector, length].join('/');
    const cells = scenarios.map(scenario => ({ scenario, samples: [] as Sample[] }));
    const distance = length === 'long' ? 1000 : 48;
    const read = async () => {
      const reply = await direct('evaluate', { expression: '[window.ready, window.counts, window.effectAt]' }) as {
        result: [string, number[], number | null];
      };
      return reply.result;
    };
    return async () => {
      // Small batches give each scenario a share of the budget on a slow renderer.
      const batch = visibility === 'hidden' && process.env.TIMON_CLICK_REPEAT !== '1' ? 1 : 10;
      for (let base = 0; base < target; base += batch) {
        for (const { scenario, samples } of cells) {
          if (performance.now() - started >= budgetMs) break;
          await rpc('navigate_page', { url: `${url}/${scenario}/${length}` });
          await t.waitFor(async () => assert.equal((await read())[0], scenario), { timeout: 5000 });
          await direct('input', { event: { type: 'move', x: 100, y: 200 } });
          let before = [0, 0];
          for (let i = 0; i < Math.min(batch, target - base) && performance.now() - started < budgetMs; i++) {
            const index = (i + 1) % 2;
            const action = selector === 'uid' ? 'target' : 'input';
            let args: { uid: string } | { x: number; y: number } = { x: 100 + distance * index, y: 200 };
            if (selector === 'uid') {
              // The SPA replaces its button after every click. Resolve a fresh reference
              // before starting the clock, just as a client with the latest snapshot would.
              const snapshot = await rpc('take_snapshot', { role: 'button', name: 'Go ' + index });
              const { result } = JSON.parse(snapshot.content[0]!.text) as { result: { elements: { uid: string }[] } };
              assert.equal(result.elements.length, 1);
              assert.ok(result.elements[0]?.uid);
              args = { uid: result.elements[0].uid };
            }
            if (performance.now() - started >= budgetMs) break;
            const start = performance.now();
            const result = await rpc('click', args);
            const ms = performance.now() - start;
            const returnedAt = Date.now();
            // Read behind the gesture on the same lane, including any button cleanup.
            const [, after, effectAt] = await read();
            const single = after[index] === before[index]! + 1 && sum(after) === sum(before) + 1;
            const unchanged = after.every((count, i) => count === before[i]);
            before = after;
            await t.waitFor(() => assert.ok(clickIds.length));
            const clickId = clickIds.shift()!;
            const group = spans.get(clickId)!;
            if (result.isError) assert.match(result.content[0]!.text, /took too long|timed out/);
            await t.waitFor(() => assert.ok(group.some(s => s.layer === 'electron' && s.action === action)));
            assert.ok(group.some(s => s.layer === 'daemon' && s.action === action));
            spans.delete(clickId);
            const engine = group.filter(s => s.layer === 'electron');
            const input = engine.find(s => s.action === action)!;
            if (result.isError && process.env.TIMON_CLICK_CHECK_EXPIRY === '1') {
              assert.ok(unchanged, 'an expired gesture must not publish');
              assert.ok(!input.cdp.some(s => s.method === 'mousePressed'), 'a press escaped the deadline');
              await rpc('take_snapshot');
            }
            const moves = input.cdp.filter(s => s.method === 'mouseMoved');
            const time = (method: string) => input.cdp.find(s => s.method === method)?.ms ?? 0;
            const queue = sum(group.map(s => s.queueMs ?? 0));
            const lookup = sum(input.cdp.filter(s => !s.method.startsWith('mouse')).map(s => s.ms));
            const startMs = sum(engine.filter(s => s.action === 'start' || s.action === 'laneOpen').map(s => s.ms));
            const daemonMs = sum(group.filter(s => s.layer === 'daemon').map(s => s.ms));
            const mcpMs = group.find(s => s.layer === 'mcp')!.ms;
            // Only the synthetic page shares the runner's wall clock. Use it to
            // distinguish a late effect from slow cleanup after a timely effect.
            const delta = single && effectAt ? returnedAt - effectAt : 0;
            samples.push({ ms, single, error: !!result.isError, queue, moves: moves.length, moveMs: sum(moves.map(s => s.ms)),
              press: time('mousePressed'), release: time('mouseReleased'), lookup, input: input.ms,
              startMs, daemonMs, mcpMs, returnMs: Math.max(0, delta),
              lateMs: Math.max(0, -delta), slowMoves: moves.filter(s => s.ms >= 500).length });
          }
        }
      }
      for (const { scenario, samples } of cells) console.log('CELL', mode, scenario,
        samples.length < target ? 'incomplete' : 'complete', JSON.stringify(stats(samples)));
      console.log('MODE', mode, JSON.stringify(stats(cells.flatMap(c => c.samples))));
      return cells.flatMap(c => c.samples);
    };
  }
  const runs = [];
  for (const profile of profiles) for (const selector of ['uid', 'xy']) for (const length of ['short', 'long']) {
    runs.push(await lane(profile.id, profile.name, selector, length));
  }
  const all = (await Promise.all(runs.map(run => run()))).flat();
  console.log('ALL', JSON.stringify(stats(all)), 'wallMs', round(performance.now() - started));
  assert.ok(all.length);
  assert.ok(all.every(s => s.single || (s.error && process.env.TIMON_CLICK_CHECK_EXPIRY === '1')), 'missed or duplicate clicks');
});
