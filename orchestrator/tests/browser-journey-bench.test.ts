import '../src/test-home.js';
import './helpers/paid-license.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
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

/**
 * One complete journey on a synthetic editor, the way an agent drives it: read the page, fill two
 * fields, open the file chooser, upload, wait for the upload, wait for Publish, publish, check.
 * `unit` sends one MCP call per step; `sequence` reads once, then sends the known steps as one
 * run_sequence. Both go through the real stdio MCP, the mission routes, the private provider and
 * headless Electron. Nothing leaves loopback, no model is called.
 */
const TITLE = 'Weekly notes';
const BODY = 'Three short points for the team meeting.';

/**
 * Keystroke-Level Model reference for a skilled person doing the same journey (Card, Moran and
 * Newell): M 1.35 s per decision, P 1.1 s per pointing, B 0.1 s per button press or release,
 * K 0.28 s per character for an average typist. A model estimate, not a measurement: the fixture
 * page shows a clock for anyone who wants to time a real person.
 */
function humanReferenceMs(title = TITLE, body = BODY) {
  const M = 1350, P = 1100, B = 100, K = 280;
  const clickOn = P + 2 * B;
  const decisions = 6; // title, body, attach, pick the file, check the upload, publish
  const pointings = 6; // title, body, attach, file in the dialog, open, publish
  return decisions * M + pointings * clickOn + (title.length + body.length) * K;
}

interface Run { ms: number; calls: number; ok: boolean; errors: number; pageMs: number | null; published: number }

const round = (n: number) => Math.round(n * 100) / 100;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
function stats(runs: Run[]) {
  const n = runs.length;
  if (!n) return { n };
  const durations = runs.map(r => r.ms).sort((a, b) => a - b);
  const ok = runs.filter(r => r.ok);
  const page = runs.map(r => r.pageMs).filter((ms): ms is number => ms !== null).sort((a, b) => a - b);
  return {
    n, ok: ok.length, okPct: round(100 * ok.length / n), errors: sum(runs.map(r => r.errors)),
    duplicates: runs.filter(r => r.published > 1).length,
    median: round((durations[(n - 1) >> 1]! + durations[n >> 1]!) / 2), p95: round(durations[Math.ceil(.95 * n) - 1]!),
    total: round(sum(durations)), calls: round(sum(runs.map(r => r.calls)) / n),
    // What one successful journey costs: every run's time and calls, failures included, over the successes.
    msPerSuccess: ok.length ? round(sum(durations) / ok.length) : null,
    callsPerSuccess: ok.length ? round(sum(runs.map(r => r.calls)) / ok.length) : null,
    pageMedian: page.length ? round((page[(page.length - 1) >> 1]! + page[page.length >> 1]!) / 2) : null,
  };
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

interface Element { role?: string; label?: string; uid?: string }
interface ToolResult { isError?: boolean; content: { text: string }[] }

test('the Keystroke-Level reference of the journey stays fixed', () => {
  assert.equal(humanReferenceMs(), 6 * 1350 + 6 * 1300 + (12 + 40) * 280);
});

const enabled = process.env.TIMON_JOURNEY_BENCH === '1' && process.platform === 'linux'
  && process.env.TIMON_ELECTRON_SMOKE_HEADLESS === '1';
test('journey bench: unit calls against one run_sequence, shown and hidden hosts, real headless Electron', { skip: !enabled }, async t => {
  const { smokeArgs, smokeElectron, smokeEnv } = await import('../../desktop/src/electron-binary.fixture.js');
  const { writeEngine } = await import('../../desktop/src/native-browser-smoke.fixture.js');
  const started = performance.now();
  const runsPerLane = Number(process.env.TIMON_JOURNEY_RUNS ?? 20);
  assert.ok(Number.isInteger(runsPerLane) && runsPerLane >= 1 && runsPerLane <= 100);
  const pointer = process.env.TIMON_BROWSER_POINTER_MODE ?? 'fast';
  const budgetMs = Math.min(450_000, Number(process.env.TIMON_JOURNEY_BUDGET_MS ?? 300_000));
  const home = process.env.TIMON_HOME!;
  const owner = createTestAccount(dbApi, { email: 'journey@example.test', name: 'Journey', passwordHash: 'unused' });
  const profiles = ['visible', 'hidden'].map(name => createBrowserProfile({ name, owner_user_id: owner.id }));
  const html = await readFile(new URL('./browser-journey.fixture.html', import.meta.url), 'utf8');
  const site = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(html); });
  const url = await listen(site);
  const attachment = join(home, 'notes.txt');
  await writeFile(attachment, 'Synthetic attachment for the journey bench.\n');
  const app = express();
  app.use(createDaemonAuthMiddleware({ required: true, token: randomUUID() }), express.json());
  registerNativeBrowserRoutes(app, { laneMode: () => 'per-mission', maxLanes: () => 5 });
  const daemon = createServer(app);
  const origin = await listen(daemon);
  t.after(() => { daemon.close(); daemon.closeAllConnections(); site.close(); site.closeAllConnections(); });
  await writeEngine(home, { entries: ['native-browser', 'native-browser-server'] });
  const script = join(home, 'journey.cjs');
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
  createInterface({ input: electron.stderr }).on('line', line => { if (startup.length < 6) startup.push(line); });
  const ready = createInterface({ input: electron.stdout });
  const [version] = await Promise.race([once(ready, 'line', { signal: AbortSignal.timeout(15_000) }),
    exited.then(() => ['Electron exited'])]);
  assert.match(version, /^READY/, startup.join('\n'));
  console.log('BENCH', version, process.version, process.platform, release(), process.arch, cpus()[0]?.model,
    { pointer, runsPerLane, budgetMs, humanReferenceMs: humanReferenceMs() });

  async function lane(profileId: string, visibility: string, style: 'unit' | 'sequence') {
    const id = randomUUID();
    dbApi.createMission(id, 'journey', 'test', undefined, owner.id);
    dbApi.setMissionBrowserProfile(id, profileId);
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url))], {
      env: { ...process.env, TIMON_ORCH_URL: origin, TIMON_API_TOKEN: issueMissionApiToken(id) },
      timeout: budgetMs + 80_000,
    });
    t.after(() => { child.kill(); });
    const output = createInterface({ input: child.stdout });
    let sequence = 0;
    let calls = 0;
    let errors = 0;
    async function rpc(name: string, args: object = {}) {
      calls++;
      const reply = once(output, 'line', { signal: AbortSignal.timeout(90_000) });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }) + '\n');
      const [line] = await reply;
      const { result } = JSON.parse(line) as { result: ToolResult };
      if (result.isError) errors++;
      const body = JSON.parse(result.content[0]!.text) as { result?: unknown };
      return { error: !!result.isError, text: result.content[0]!.text, value: (body && typeof body === 'object' && 'result' in body ? body.result : body) as Record<string, unknown> };
    }
    const direct = (action: string, params: object) => callNativeBrowser(profileId, { action, laneId: missionLaneId(id), ...params });
    const read = async () => (await direct('evaluate', { expression: '[window.ready, window.journey, document.querySelector("input[name=title]").value]' }) as {
      result: [string, { published: number; attachments: number; ms: number | null }, string];
    }).result;
    await rpc('list_pages');
    const mode = `${visibility}/${style}`;
    const runs: Run[] = [];
    return async () => {
      for (let i = 0; i < runsPerLane && performance.now() - started < budgetMs; i++) {
        await rpc('navigate_page', { url: `${url}/journey?run=${i}` });
        await t.waitFor(async () => assert.equal((await read())[0], 'journey'), { timeout: 5000 });
        calls = 0;
        errors = 0;
        const begin = performance.now();
        let ok = true;
        try {
          const snapshot = await rpc('take_snapshot');
          const elements = (snapshot.value.elements ?? []) as Element[];
          const uid = (role: string, label: string) => {
            const found = elements.find(e => e.role === role && e.label === label)?.uid;
            assert.ok(found, `no ${role} ${label} in the snapshot`);
            return found;
          };
          const title = uid('textbox', 'Title');
          const body = uid('textbox', 'Body');
          const attach = uid('button', 'Attach file');
          const publish = uid('button', 'Publish');
          if (style === 'unit') {
            for (const [name, args] of [
              ['fill', { uid: title, value: TITLE }],
              ['fill', { uid: body, value: BODY }],
              ['click', { uid: attach }],
            ] as const) if ((await rpc(name, args)).error) throw new Error(name);
            const pages = await rpc('list_pages');
            const chooser = (pages.value.fileChooser as { id?: string } | null)?.id;
            assert.ok(chooser, 'the file chooser did not open');
            for (const [name, args] of [
              ['upload_file', { chooserId: chooser, filePaths: [attachment] }],
              ['wait_for', { condition: 'upload', selector: '#upload' }],
              ['wait_for', { condition: 'enabled', uid: publish }],
              ['click', { uid: publish }],
              ['wait_for', { text: 'Published' }],
            ] as const) if ((await rpc(name, args)).error) throw new Error(name);
          } else {
            const run = await rpc('run_sequence', { steps: [
              { op: 'expect', origin: new URL(url).origin },
              { op: 'fill', uid: title, value: TITLE },
              { op: 'fill', uid: body, value: BODY },
              { op: 'click', uid: attach },
              { op: 'upload', files: [attachment] },
              { op: 'wait', condition: 'upload', selector: '#upload' },
              { op: 'wait', condition: 'enabled', uid: publish },
              { op: 'click', uid: publish },
              { op: 'wait', condition: 'text', text: 'Published' },
            ] });
            if (run.error || run.value.stopped) throw new Error('sequence stopped: ' + run.text.slice(0, 300));
          }
        } catch (error) {
          ok = false;
          console.log('FAIL', mode, i, error instanceof Error ? error.message : String(error));
        }
        const ms = performance.now() - begin;
        const [, journey, typed] = await read();
        const single = journey.published === 1 && journey.attachments === 1 && typed === TITLE;
        runs.push({ ms, calls, ok: ok && single, errors, pageMs: journey.ms, published: journey.published });
      }
      console.log('JOURNEY', mode, runs.length < runsPerLane ? 'incomplete' : 'complete', JSON.stringify(stats(runs)));
      return runs;
    };
  }
  const lanes = [];
  for (const profile of profiles) for (const style of ['unit', 'sequence'] as const) lanes.push(await lane(profile.id, profile.name, style));
  const all = (await Promise.all(lanes.map(run => run()))).flat();
  console.log('ALL', JSON.stringify(stats(all)), 'wallMs', round(performance.now() - started));
  assert.ok(all.length);
  assert.ok(all.every(r => r.published <= 1), 'a journey published twice');
});
