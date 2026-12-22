/**
 * The Antigravity quota gauge (`provider-acp/lib/antigravity-usage.js`): a throwaway `agy acp` started
 * through the daemon's REAL `ctx.provider.binary.converse`, its session opened, the HTTP port of its
 * language server read from the log file the probe named, one `RetrieveUserQuotaSummary` request, then
 * the process killed and the log removed — on every path.
 *
 * A stand-in `agy` on the PATH plays the real one: it speaks ACP on its pipes, writes the port line to
 * `--log-file`, and serves a fake Connect server on 127.0.0.1. No network call leaves the machine.
 * Each run records its pid, the paths it was asked for and what it saw of its environment and folder.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const posix = process.platform !== 'win32';
// agy's folder is found from the home: never the real one, where the person's conversations live.
process.env.HOME = mkdtempSync(join(tmpdir(), 'timon-agy-home-'));
process.env.USERPROFILE = process.env.HOME;
// Never under the probe's own prefix (`timon-agy-usage-`): its sweep would remove the stand-in once a long suite passes a minute.
const BIN = mkdtempSync(join(tmpdir(), 'timon-agyfake-'));
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const CONFIG = join(BIN, 'fake-agy.json');
const QUOTA_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';

/* The stand-in, driven by `fake-agy.json` next to it:
   mode     ok | auth | hang | noport | old (the server answers 404 to everything)
            | orphan: the server is a child of agy, and agy exits once the session is open, leaving it
              listening; it answers only after agy is gone, so the probe meets an agy already exited
            | orphan-nopid: the same, but the log never names the server's pid
   csrf     true: like agy 1.6: the server answers 401 unless the header carries the token of its environment
   answers  what the quota method returns, one per request, the last one repeated
   refuse   ids `conversations clean` answers "not found" for (agy then refuses the whole call)
   record   folder where it writes `pid`, `children`, `seen.json`, `requests`, `sessions`, `closed`
            and `cleaned` (one JSON line per `agy conversations clean`: its ids, and whether agy acp still ran) */
if (posix) {
  const script = join(BIN, 'agy');
  writeFileSync(script, [
    '#!/usr/bin/env node',
    "const fs = require('node:fs'); const path = require('node:path'); const http = require('node:http');",
    "const cfg = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), 'fake-agy.json'), 'utf8'));",
    'const args = process.argv.slice(2);',
    // The orphan's server, started by agy below as `agy --serve <log>`.
    "if (args[0] === '--serve') {",
    "  fs.appendFileSync(path.join(cfg.record, 'children'), process.pid + '\\n');",
    '  const parent = process.ppid; let served = 0;',
    "  const answer = (res) => { const a = cfg.answers[Math.min(served++, cfg.answers.length - 1)]; res.setHeader('content-type', 'application/json'); res.end(typeof a === 'string' ? a : JSON.stringify(a)); };",
    '  const whenOrphaned = (res, tries = 0) => (process.ppid !== parent || tries > 150 ? answer(res) : setTimeout(() => whenOrphaned(res, tries + 1), 20));',
    '  const child = http.createServer((req, res) => {',
    "    fs.appendFileSync(path.join(cfg.record, 'requests'), req.method + ' ' + req.url + '\\n');",
    "    req.resume(); req.on('end', () => whenOrphaned(res));",
    '  });',
    "  child.listen(0, '127.0.0.1', () => {",
    "    if (cfg.mode !== 'orphan-nopid') fs.appendFileSync(args[1], 'Starting language server process with pid ' + process.pid + '\\n');",
    "    fs.appendFileSync(args[1], 'Language server listening on random port at ' + child.address().port + ' for HTTP\\n');",
    '  });',
    '  setInterval(() => {}, 1000);',
    '  return;',
    '}',
    // `agy conversations clean --yes <id>…`: recorded, never a file touched.
    "if (args[0] === 'conversations') {",
    "  const pidFile = path.join(cfg.record, 'pid');",
    "  const pids = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\\n').filter(Boolean).map(Number) : [];",
    '  const agyAlive = pids.some((p) => { try { process.kill(p, 0); return true; } catch { return false; } });',
    "  fs.appendFileSync(path.join(cfg.record, 'cleaned'), JSON.stringify({ args, agyAlive }) + '\\n');",
    "  const refuse = cfg.refuse ?? []; process.exit(refuse.includes('*') || args.some((a) => refuse.includes(a)) ? 1 : 0);",
    '}',
    "const log = args[args.indexOf('--log-file') + 1];",
    "if (args.indexOf('--log-file') !== 0 || args[2] !== 'acp') process.exit(3);",
    "fs.appendFileSync(path.join(cfg.record, 'pid'), process.pid + '\\n');",
    "fs.writeFileSync(path.join(cfg.record, 'seen.json'), JSON.stringify({ log, cwd: process.cwd(), dirMode: fs.statSync(path.dirname(log)).mode & 0o777,",
    "  csrfEnv: process.env.ANTIGRAVITY_SERVER_CSRF_TOKEN ?? null, AGY_ADC_AUTH: process.env.AGY_ADC_AUTH, GEMINI_API_KEY: process.env.GEMINI_API_KEY, keys: Object.keys(process.env) }));",
    "fs.writeFileSync(log, 'I starting agy\\nLanguage server listening on random port at 1 for HTTPS\\n');",
    'setInterval(() => {}, 1000);',
    'let served = 0;',
    'const server = http.createServer((req, res) => {',
    "  fs.appendFileSync(path.join(cfg.record, 'requests'), req.method + ' ' + req.url + '\\n');",
    "  req.resume(); req.on('end', () => {",
    `    if (cfg.mode === 'old' || req.url !== '${QUOTA_PATH}') { res.statusCode = 404; res.end(); return; }`,
    // agy >= 1.6.0: the server accepts only the token it was started with, sent back in the header.
    "    fs.appendFileSync(path.join(cfg.record, 'csrf-headers'), JSON.stringify(req.headers['x-codeium-csrf-token'] ?? null) + '\\n');",
    "    const token = process.env.ANTIGRAVITY_SERVER_CSRF_TOKEN;",
    "    if (cfg.csrf && (cfg.csrf === 'always' || !token || req.headers['x-codeium-csrf-token'] !== token)) { res.statusCode = 401; res.end('{\"code\":\"unauthenticated\",\"message\":\"unauthenticated: missing CSRF token\"}'); return; }",
    '    const a = cfg.answers[Math.min(served++, cfg.answers.length - 1)];',
    "    res.setHeader('content-type', 'application/json'); res.end(typeof a === 'string' ? a : JSON.stringify(a));",
    '  });',
    '});',
    "const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');",
    // Like agy 1.5.25: a fresh conversation id per session, and `session/close` announced.
    "const sessionId = require('node:crypto').randomUUID();",
    "require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);",
    "  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } }, authMethods: [{ id: 'oauth-personal', name: 'Google' }] } });",
    // A real agy opens the Google sign-in page in the browser here: the stand-in only records the call.
    "  else if (m.method === 'authenticate') { fs.appendFileSync(path.join(cfg.record, 'authenticate'), m.params.methodId + '\\n'); send({ id: m.id, result: {} }); }",
    "  else if (m.method === 'session/close') { fs.appendFileSync(path.join(cfg.record, 'closed'), m.params.sessionId + '\\n'); send({ id: m.id, result: {} }); }",
    "  else if (m.method === 'session/new') {",
    "    if (cfg.mode !== 'auth' && cfg.mode !== 'hang') fs.appendFileSync(path.join(cfg.record, 'sessions'), sessionId + '\\n');",
    "    if (cfg.mode === 'auth') send({ id: m.id, error: { code: -32000, message: 'Authentication required for someone@example.test' } });",
    "    else if (cfg.mode === 'hang') { /* never answers */ }",
    "    else if (cfg.mode.startsWith('orphan')) {",
    "      require('node:child_process').spawn(process.execPath, [process.argv[1], '--serve', log], { stdio: 'ignore' }).unref();",
    "      const ready = () => (/for HTTP\\n/.test(fs.readFileSync(log, 'utf8')) ? (send({ id: m.id, result: { sessionId } }), setTimeout(() => process.exit(0), 50)) : setTimeout(ready, 20));",
    '      ready();',
    '    }',
    "    else server.listen(0, '127.0.0.1', () => {",
    "      if (cfg.mode !== 'noport') fs.appendFileSync(log, 'Language server listening on random port at ' + server.address().port + ' for HTTP\\n');",
    "      send({ id: m.id, result: { sessionId, ...(cfg.models ? { models: { currentModelId: 'x', availableModels: cfg.models } } : {}) } });",
    '    });',
    '  }',
    '});',
  ].join('\n'));
  chmodSync(script, 0o755);
}

const { officialContext } = await import('../../tests/helpers/official-providers.js');
const { ctx } = await officialContext('provider-acp');
const usageModule = await import('../../official-providers/provider-acp/lib/antigravity-usage.js') as {
  QUOTA_METHOD_PATH: string;
  parseQuotaSummary(payload: unknown, models?: { id: string; name: string }[]): { state: 'ok'; usage: { windows: Record<string, { utilization: number; resets_at: string; group?: string } | null>; extra: null; modelGroups?: Record<string, string> } } | { state: 'pending' } | { state: 'invalid'; reason: string };
  sessionModels(result: unknown): { id: string; name: string }[];
  portFromLog(file: string): number | null;
  readCapped(response: Response, max: number): Promise<string | null>;
  agyDataDir(env?: Record<string, string>, platform?: NodeJS.Platform): string;
  uriNamesFolder(uri: unknown, folder: string): boolean;
  probeLeftovers(dataDir: string, workspace: string, now?: number): Promise<string[]>;
  createAntigravityUsage(opts: {
    services: typeof ctx.provider; names: readonly string[]; env: Record<string, string>;
    signIn: string; timeoutMs?: number; dataDir?: string;
  }): {
    getUsage(profile?: { cmd?: string; env?: Record<string, string> }, options?: { force?: boolean; now?: number }): Promise<{ windows: Record<string, { utilization: number; resets_at: string; group?: string } | null>; extra: null; modelGroups?: Record<string, string> }>;
    signedIn(profile?: { cmd?: string; env?: Record<string, string> }, options?: { read?: boolean }): Promise<boolean | null>;
    forget(): void;
    leftoverSweep(): Promise<number> | null;
  };
};
const { isUsageNotSignedInError } = await import('../backends/usage-error.js');
const { parseQuotaSummary, sessionModels, portFromLog, readCapped, createAntigravityUsage, QUOTA_METHOD_PATH, agyDataDir, uriNamesFolder, probeLeftovers } = usageModule;

/** The answer captured from agy 1.5.9 on a Pro account (research of 14/11/2026), descriptions trimmed. */
const SUMMARY = {
  response: {
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 3.8 Flash',
        buckets: [{ bucketId: 'gemini-weekly', displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.9705752, resetTime: '2026-11-21T09:11:45Z' }],
      },
      {
        displayName: 'Claude and GPT models',
        description: 'Models within this group: Claude Sonnet 4.6, Claude Opus 4.6, GPT-OSS 120B',
        buckets: [{ bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: '2026-11-21T14:19:20Z' }],
      },
    ],
    description: 'Within each group, models share a weekly limit.',
  },
};
const EXPECTED = {
  'Gemini Models': { utilization: 2.9, resets_at: '2026-11-21T09:11:45.000Z', group: 'Gemini Models' },
  'Claude and GPT models': { utilization: 0, resets_at: '2026-11-21T14:19:20.000Z', group: 'Claude and GPT models' },
};
const SIGN_IN = 'run `agy` once in a terminal on this machine, then retry';
const SWITCHES = { AGY_ADC_AUTH: '', GEMINI_API_KEY: '' };

/* ── Pure ─────────────────────────────────────────────────────────────────── */

test('the summary becomes one weekly window per model group, named as agy names it', () => {
  assert.equal(QUOTA_METHOD_PATH, QUOTA_PATH);
  assert.deepEqual(parseQuotaSummary(SUMMARY), { state: 'ok', usage: { windows: EXPECTED, extra: null } });
});

test('a model is placed in the group whose description lists it, by its name or by its id', () => {
  const reading = parseQuotaSummary(SUMMARY, [
    { id: 'claude-sonnet-4-6', name: '' },
    { id: 'm-2', name: 'Claude Opus 4.6' },
    { id: 'gpt-oss-120b', name: 'GPT-OSS 120B' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    // Listed by no group, and not guessed from the family it looks like.
    { id: 'gemini-9-pro', name: 'Gemini 9 Pro' },
  ]);
  assert.equal(reading.state, 'ok');
  if (reading.state !== 'ok') return;
  assert.deepEqual(reading.usage.modelGroups, {
    'claude-sonnet-4-6': 'Claude and GPT models',
    'm-2': 'Claude and GPT models',
    'gpt-oss-120b': 'Claude and GPT models',
    'gemini-3.8-flash': 'Gemini Models',
  });
});

test('a model two groups list, or an answer with no model, leaves modelGroups out: the whole backend stays the unit', () => {
  const twice = parseQuotaSummary({ response: { groups: [
    { displayName: 'A', description: 'Models: Shared One', buckets: [{ remainingFraction: 1, resetTime: '2026-11-21T09:11:45Z' }] },
    { displayName: 'B', description: 'Models: Shared One', buckets: [{ remainingFraction: 1, resetTime: '2026-11-21T09:11:45Z' }] },
  ] } }, [{ id: 'shared-one', name: 'Shared One' }]);
  assert.equal(twice.state === 'ok' && 'modelGroups' in twice.usage, false);
  const none = parseQuotaSummary(SUMMARY, []);
  assert.equal(none.state === 'ok' && 'modelGroups' in none.usage, false);
  // A description with no colon names nothing.
  const bare = parseQuotaSummary({ response: { groups: [{ displayName: 'A', description: 'Claude Sonnet 4.6', buckets: [{ remainingFraction: 1, resetTime: '2026-11-21T09:11:45Z' }] }] } }, [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }]);
  assert.equal(bare.state === 'ok' && 'modelGroups' in bare.usage, false);
});

test('the session models are read from availableModels, or from the model select of configOptions', () => {
  assert.deepEqual(sessionModels({ models: { availableModels: [{ modelId: 'a', name: 'Alpha\u0000' }, { modelId: 'b' }, { name: 'no id' }, 3] } }), [{ id: 'a', name: 'Alpha' }, { id: 'b', name: '' }]);
  assert.deepEqual(sessionModels({ configOptions: [
    { id: 'mode', options: [{ value: 'plan' }] },
    { category: 'model', options: [{ value: 'x', name: 'X' }, { group: 'g', options: [{ value: 'y', name: 'Y' }] }] },
  ] }), [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }]);
  assert.deepEqual(sessionModels(null), []);
});

test('an answer given before the account is loaded is asked again, not read as empty', () => {
  for (const early of [{}, { response: {} }, { response: { groups: [] } }, { response: { groups: [{ displayName: 'Gemini Models' }] } }, { response: { groups: [{ displayName: 'G', buckets: [] }] } }]) {
    assert.deepEqual(parseQuotaSummary(early), { state: 'pending' }, JSON.stringify(early));
  }
});

test('a field of the wrong type is a changed shape: the probe fails rather than guess', () => {
  const bucket = (over: Record<string, unknown>) => ({ response: { groups: [{ displayName: 'G', buckets: [{ resetTime: '2026-11-21T09:11:45Z', ...over }] }] } });
  for (const changed of [
    null, [], 'text', { response: [] }, { response: { groups: {} } }, { response: { groups: ['x'] } },
    { response: { groups: [{ displayName: 3, buckets: [] }] } }, { response: { groups: [{ buckets: {} }] } },
    bucket({ remainingFraction: '0.5' }), bucket({ remainingFraction: 1.5 }), bucket({ remainingFraction: -0.1 }),
    bucket({ remainingFraction: Number.NaN }), bucket({ resetTime: 12 }),
  ]) {
    assert.equal(parseQuotaSummary(changed).state, 'invalid', JSON.stringify(changed));
  }
});

test('an exhausted bucket (proto3 leaves the zero out) is full; a bucket without a reset time is unavailable, never zero', () => {
  const reading = parseQuotaSummary({ response: { groups: [
    { displayName: 'Gemini Models', buckets: [{ window: 'weekly', resetTime: '2026-11-21T09:11:45Z' }] },
    { displayName: 'Claude and GPT models', buckets: [{ window: 'weekly', remainingFraction: 0.5 }] },
  ] } });
  assert.deepEqual(reading, { state: 'ok', usage: { windows: {
    'Gemini Models': { utilization: 100, resets_at: '2026-11-21T09:11:45.000Z', group: 'Gemini Models' },
    'Claude and GPT models': null,
  }, extra: null } });
});

test('labels are cleaned and bounded, several buckets of a group are told apart, and twins never overwrite each other', () => {
  const reset = '2026-11-21T09:11:45Z';
  const reading = parseQuotaSummary({ response: { groups: [
    { displayName: 'Gemini\u0000 Models\n', buckets: [{ window: 'weekly', remainingFraction: 0.5, resetTime: reset }, { window: 'daily', remainingFraction: 0.25, resetTime: reset }] },
    { displayName: 'Same', buckets: [{ remainingFraction: 1, resetTime: reset }] },
    { displayName: 'Same', buckets: [{ remainingFraction: 1, resetTime: reset }] },
    { buckets: [{ remainingFraction: 1, resetTime: reset }] },
    { displayName: 'x'.repeat(500), buckets: [{ remainingFraction: 1, resetTime: reset }] },
  ] } });
  assert.equal(reading.state, 'ok');
  if (reading.state !== 'ok') return;
  assert.deepEqual(Object.keys(reading.usage.windows), ['Gemini Models (daily)', 'Gemini Models (weekly)', 'Same', 'Same 2', 'Model group 4', 'x'.repeat(60)]);
  assert.equal(reading.usage.windows['Gemini Models (daily)']?.utilization, 75);
});

test('buckets within a group are ordered shortest window first (5h above weekly, regardless of server order or reset time)', () => {
  const reading = parseQuotaSummary({ response: { groups: [
    {
      displayName: 'Gemini Models',
      buckets: [
        // Weekly resets sooner than 5h here (e.g. just before weekly reset): duration label still wins.
        { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.15, resetTime: '2026-11-17T10:00:00Z' },
        { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.7, resetTime: '2026-11-17T11:33:00Z' },
      ],
    },
    {
      displayName: 'Custom Windows',
      buckets: [
        { bucketId: 'quota-later', remainingFraction: 0.5, resetTime: '2026-11-22T00:00:00Z' },
        { bucketId: 'quota-sooner', remainingFraction: 0.8, resetTime: '2026-11-17T12:00:00Z' },
      ],
    },
  ] } });
  assert.equal(reading.state, 'ok');
  if (reading.state !== 'ok') return;
  assert.deepEqual(Object.keys(reading.usage.windows), [
    'Gemini Models (5h)',
    'Gemini Models (weekly)',
    'Custom Windows (quota-sooner)',
    'Custom Windows (quota-later)',
  ]);
  assert.equal(reading.usage.windows['Gemini Models (5h)']?.utilization, 30);
  assert.equal(reading.usage.windows['Gemini Models (weekly)']?.utilization, 85);
});

test('the port is the HTTP one of the log, and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'timon-agy-port-'));
  try {
    const log = join(dir, 'agy.log');
    assert.equal(portFromLog(log), null, 'no log yet');
    writeFileSync(log, 'Language server listening on random port at 41234 for HTTPS\n');
    assert.equal(portFromLog(log), null, 'the gRPC port is not the one');
    writeFileSync(log, 'Language server listening on random port at 41234 for HTTPS\nLanguage server listening on random port at 41235 for HTTP\n');
    assert.equal(portFromLog(log), 41235);
    writeFileSync(log, 'Language server listening on random port at 70000 for HTTP\n');
    assert.equal(portFromLog(log), null, 'not a port');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an answer is read in a stream and abandoned past its ceiling, never held whole', async () => {
  assert.equal(await readCapped(new Response('{"a":1}'), 16), '{"a":1}');
  assert.equal(await readCapped(new Response(null), 16), '');
  assert.equal(await readCapped(new Response('x'.repeat(17)), 16), null, 'the declared length is enough to refuse');
  // No length declared, and an endless source: the read stops at the first chunk past the ceiling.
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(10)); },
    cancel() { cancelled = true; },
  });
  assert.equal(await readCapped(new Response(endless), 25), null);
  assert.equal(pulled <= 4, true, `pulled ${pulled} chunks`);
  assert.equal(cancelled, true, 'the rest of the body is cancelled');
});

/* ── Through the daemon's process: a stand-in agy ─────────────────────────── */

let unique = 0;
type Cleaned = { args: string[]; agyAlive: boolean };
type Run = {
  record: string; pids(): number[]; children(): number[]; requests(): string[]; authenticated(): string[];
  sessions(): string[]; closed(): string[]; cleaned(): Cleaned[];
  csrfHeaders(): (string | null)[];
  seen(): { log: string; csrfEnv: string | null; cwd: string; dirMode: number; AGY_ADC_AUTH?: string; GEMINI_API_KEY?: string; keys: string[] };
};

function scenario(mode: string, answers: unknown[] = [SUMMARY], refuse: string[] = [], models?: unknown[], csrf = false): Run {
  // One record folder per scenario, the stand-in writes into it.
  const dir = mkdtempSync(join(BIN, `run-${++unique}-`));
  writeFileSync(CONFIG, JSON.stringify({ mode, answers, record: dir, refuse, models, csrf }));
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
  const lines = (name: string) => read(name).split('\n').filter(Boolean);
  return {
    record: dir,
    pids: () => lines('pid').map(Number),
    children: () => lines('children').map(Number),
    requests: () => lines('requests'),
    csrfHeaders: () => lines('csrf-headers').map((line) => JSON.parse(line) as string | null),
    authenticated: () => lines('authenticate'),
    sessions: () => lines('sessions'),
    closed: () => lines('closed'),
    cleaned: () => lines('cleaned').map((line) => JSON.parse(line) as Cleaned),
    seen: () => JSON.parse(read('seen.json')) as ReturnType<Run['seen']>,
  };
}

/** An agy folder of the test's own, empty unless a test fills it: never the person's. */
function emptyAgyDir(): string {
  return mkdtempSync(join(tmpdir(), 'timon-agy-data-'));
}

function probe(timeoutMs?: number, dataDir: string = emptyAgyDir()) {
  return createAntigravityUsage({
    services: ctx.provider, names: ['agy'], env: SWITCHES, signIn: SIGN_IN, dataDir,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
}

/** Only the ids of each `agy conversations clean` call, after checking its fixed head. */
function cleanedIds(run: Run): string[][] {
  return run.cleaned().map(({ args }) => {
    assert.deepEqual(args.slice(0, 3), ['conversations', 'clean', '--yes'], 'no other flag, ever');
    return args.slice(3);
  });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** A process left by agy is reparented and reaped by whoever adopts it: `kill(pid, 0)` sees the zombie until then. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  return !alive(pid);
}

/** Whatever a scenario left, so a failed assertion does not leave a listening server behind the suite. */
function killChildren(run: Run): void {
  for (const pid of run.children()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

/** The process is gone and its log folder with it: the server lived for the probe only. */
function assertCleanedUp(run: Run): void {
  const pids = run.pids();
  assert.ok(pids.length > 0, 'the stand-in ran');
  for (const pid of pids) assert.equal(alive(pid), false, `agy ${pid} was killed`);
  const { log } = run.seen();
  assert.equal(existsSync(join(log, '..')), false, 'the private log folder is removed');
}

test('the stand-in is the agy the daemon resolves: no real agy, no network', { skip: !posix }, async () => {
  assert.equal(await ctx.provider.binary.resolve('agy'), join(BIN, 'agy'));
});

test('the models agy offers at session/new are placed in their groups by the same reading', { skip: !posix }, async () => {
  const run = scenario('ok', [SUMMARY], [], [
    { modelId: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { modelId: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
  ]);
  const usage = await probe().getUsage({ cmd: 'agy' });
  assert.deepEqual(usage, {
    windows: EXPECTED,
    extra: null,
    modelGroups: { 'gemini-3.8-flash': 'Gemini Models', 'claude-opus-4-6': 'Claude and GPT models' },
  });
  assertCleanedUp(run);
});

test('agy 1.6: the probe gives its own agy a fresh CSRF token and sends the same one, else the server answers 401', { skip: !posix }, async () => {
  const first = scenario('ok', [SUMMARY], [], undefined, true);
  assert.deepEqual(await probe().getUsage({ cmd: 'agy' }), { windows: EXPECTED, extra: null });
  const token = first.seen().csrfEnv;
  assert.match(token ?? '', /^[0-9a-f-]{36}$/, 'a random token reaches the server through its environment');
  assert.deepEqual(first.csrfHeaders(), [token], 'the request carries that very token');
  assertCleanedUp(first);
  const second = scenario('ok', [SUMMARY], [], undefined, true);
  await probe().getUsage({ cmd: 'agy' }, { force: true });
  assert.notEqual(second.seen().csrfEnv, token, 'a new token per probe');
  assert.equal(second.seen().csrfEnv, second.csrfHeaders()[0]);
});

test('the CSRF token is the probe\'s own: a profile that sets the variable cannot replace it', { skip: !posix }, async () => {
  const run = scenario('ok', [SUMMARY], [], undefined, true);
  const usage = await probe().getUsage({ cmd: 'agy', env: { ANTIGRAVITY_SERVER_CSRF_TOKEN: 'profile-chosen' } });
  assert.deepEqual(usage, { windows: EXPECTED, extra: null });
  assert.notEqual(run.seen().csrfEnv, 'profile-chosen');
});

test('a server that refuses the token fails with its status only, never the token', { skip: !posix }, async () => {
  // The stand-in expects its token; a mismatch is simulated by a server that always refuses.
  const run = scenario('ok', [SUMMARY], [], undefined, true);
  writeFileSync(CONFIG, JSON.stringify({ mode: 'ok', answers: [SUMMARY], record: run.record, refuse: [], csrf: 'always' }));
  await assert.rejects(
    probe().getUsage({ cmd: 'agy' }),
    (err: Error) => /HTTP 401/.test(err.message) && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(err.message),
  );
  assertCleanedUp(run);
});

test('nominal: the quota of each group, from a throwaway agy that is gone afterwards', { skip: !posix }, async () => {
  const run = scenario('ok');
  const usage = await probe().getUsage({ cmd: 'agy', env: { GEMINI_API_KEY: 'AIza-vault-witness', AGY_ADC_AUTH: '1', SOME_PATH: '/x' } });
  assert.deepEqual(usage, { windows: EXPECTED, extra: null });
  assertCleanedUp(run);
  const seen = run.seen();
  assert.equal(seen.AGY_ADC_AUTH, '', 'never the Application Default Credentials');
  assert.equal(seen.GEMINI_API_KEY, '', 'never the billed API key');
  assert.ok(seen.keys.includes('SOME_PATH'), 'the profile\'s own variables, as for a mission');
  assert.equal(seen.keys.includes('TIMON_API_TOKEN'), false);
  assert.equal(seen.dirMode, 0o700, 'the log lives in a folder only the daemon\'s account reads');
  assert.deepEqual(run.requests(), [`POST ${QUOTA_PATH}`], 'one method, never GetUserStatus');
  const [session] = run.sessions();
  assert.ok(session, 'agy opened a session');
  assert.deepEqual(run.closed(), [session], 'the session is closed before agy is stopped');
  assert.deepEqual(cleanedIds(run), [[session]], 'agy is asked to delete that one conversation, by its id');
  assert.equal(run.cleaned()[0]?.agyAlive, false, 'once the agy that held it is gone');
});

test('no session, nothing to delete: agy is never asked to clean', { skip: !posix }, async () => {
  const auth = scenario('auth');
  await assert.rejects(probe().getUsage());
  assert.deepEqual(auth.cleaned(), []);
  const hang = scenario('hang');
  await assert.rejects(probe(1_000).getUsage(), /in time/);
  assert.deepEqual(hang.cleaned(), []);
});

test('a conversation agy would not delete leaves the reading as it was', { skip: !posix }, async () => {
  const run = scenario('ok', [SUMMARY], ['*']);
  assert.deepEqual((await probe().getUsage()).windows, EXPECTED);
  assert.equal(run.cleaned().length, 1, 'asked once, not in a loop');
  assertCleanedUp(run);
});

test('an answer given while the account loads is asked again', { skip: !posix }, async () => {
  const run = scenario('ok', [{ response: {} }, { response: { groups: [] } }, SUMMARY]);
  assert.deepEqual((await probe().getUsage()).windows, EXPECTED);
  assert.equal(run.requests().length, 3);
  assertCleanedUp(run);
});

test('auth_required at session/new is "not signed in", with the sign-in step and nothing agy wrote', { skip: !posix }, async () => {
  const run = scenario('auth');
  await assert.rejects(probe().getUsage(), (err: Error) => {
    assert.ok(isUsageNotSignedInError(err));
    assert.match(err.message, /run `agy` once/);
    assert.doesNotMatch(err.message, /someone@example/);
    return true;
  });
  assert.deepEqual(run.authenticated(), [], 'never `authenticate`: agy would open a sign-in page in the browser');
  assert.deepEqual(run.requests(), [], 'no server, no request');
  assertCleanedUp(run);
});

test('an agy that never answers is an error at the deadline, and is killed', { skip: !posix }, async () => {
  const run = scenario('hang');
  const started = Date.now();
  await assert.rejects(probe(1_500).getUsage(), (err: Error) => !isUsageNotSignedInError(err) && /in time/.test(err.message));
  assert.ok(Date.now() - started < 8_000, 'the probe\'s own deadline, not the daemon\'s backstop');
  assertCleanedUp(run);
});

test('a log without the HTTP port is an error, never a port guessed elsewhere', { skip: !posix }, async () => {
  const run = scenario('noport');
  await assert.rejects(probe(1_500).getUsage(), /port/);
  assert.deepEqual(run.requests(), []);
  assertCleanedUp(run);
});

test('a changed answer is an error without the answer in it', { skip: !posix }, async () => {
  const secret = { response: { groups: [{ displayName: 'someone@example.test', buckets: [{ remainingFraction: 'lots', resetTime: '2026-11-21T09:11:45Z' }] }] } };
  const run = scenario('ok', [secret]);
  await assert.rejects(probe().getUsage(), (err: Error) => {
    assert.match(err.message, /does not recognise/);
    assert.doesNotMatch(err.message, /someone@example|lots/);
    return true;
  });
  assertCleanedUp(run);
  const run2 = scenario('ok', ['not json at all']);
  await assert.rejects(probe().getUsage(), /not JSON/);
  assertCleanedUp(run2);
});

test('an oversized answer is an error, and agy is still gone', { skip: !posix }, async () => {
  const run = scenario('ok', ['x'.repeat(300 * 1024)]);
  await assert.rejects(probe().getUsage(), /unexpected size/);
  assertCleanedUp(run);
});

test('a server agy leaves behind when it exits first is killed by the pid its log gives', { skip: !posix }, async () => {
  const run = scenario('orphan');
  try {
    const usage = probe();
    assert.deepEqual((await usage.getUsage()).windows, EXPECTED, 'answered once agy had exited');
    const [server] = run.children();
    assert.ok(server, 'agy left a child listening');
    assert.equal(await gone(server), true, `the server ${server} agy left is killed`);
    assertCleanedUp(run);
    assert.deepEqual(run.requests(), [`POST ${QUOTA_PATH}`], 'the check of the port sends no request');
  } finally {
    killChildren(run);
  }
});

test('a server that cannot be killed fails the reading and holds it until a person retries', { skip: !posix }, async () => {
  const run = scenario('orphan-nopid');
  try {
    const usage = probe();
    await assert.rejects(usage.getUsage(), (err: Error) => {
      assert.equal(err.name, 'LeftoverServerError');
      assert.match(err.message, /left its local language server running/);
      assert.doesNotMatch(err.message, /\d{4,5}/, 'no port in the message');
      return true;
    });
    const [server] = run.children();
    assert.ok(server && alive(server), 'without its pid, the server is not guessed: it is reported');
    await assert.rejects(usage.getUsage(undefined, { now: Date.now() + 10 * 60_000 }), /left its local language server/);
    assert.equal(run.pids().length, 1, 'no automatic reading starts agy again while a server is left');
    killChildren(run);
    assert.equal(await gone(server), true);
    const next = scenario('ok');
    assert.deepEqual((await usage.getUsage(undefined, { force: true })).windows, EXPECTED, 'the ↻ reads again');
    assertCleanedUp(next);
  } finally {
    killChildren(run);
  }
});

test('an agy without the method says to update it', { skip: !posix }, async () => {
  const run = scenario('old');
  await assert.rejects(probe().getUsage(), /update agy/);
  assertCleanedUp(run);
});

test('a reading is reused for 15 minutes; ↻ asks again; two callers share one process', { skip: !posix }, async () => {
  const run = scenario('ok');
  const usage = probe();
  const [a, b] = await Promise.all([usage.getUsage(), usage.getUsage()]);
  assert.deepEqual(a, b);
  assert.equal(run.pids().length, 1, 'one process for two simultaneous callers');
  await usage.getUsage(undefined, { now: Date.now() + 14 * 60_000 });
  assert.equal(run.pids().length, 1, 'the cache answers within 15 minutes');
  await usage.getUsage(undefined, { force: true });
  assert.equal(run.pids().length, 2, 'the ↻ skips the cache');
  await usage.getUsage(undefined, { now: Date.now() + 16 * 60_000 });
  assert.equal(run.pids().length, 3, 'a stale reading is asked again');
  assertCleanedUp(run);
});

test('a failure is cached too, so polling does not start agy every 30 s', { skip: !posix }, async () => {
  const run = scenario('auth');
  const usage = probe();
  const now = Date.now();
  await assert.rejects(usage.getUsage(undefined, { now }), (err: Error) => isUsageNotSignedInError(err));
  await assert.rejects(usage.getUsage(undefined, { now }), (err: Error) => isUsageNotSignedInError(err));
  // Not signed in is kept like a reading (15 min), not like a passing failure (1 min).
  await assert.rejects(usage.getUsage(undefined, { now: now + 2 * 60_000 }), (err: Error) => isUsageNotSignedInError(err));
  assert.equal(run.pids().length, 1);
  await assert.rejects(usage.getUsage(undefined, { force: true }));
  assert.equal(run.pids().length, 2);
});

/* ── The conversations earlier versions left ──────────────────────────────── */

const HOUR = 60 * 60_000;
/** One conversation of a fake agy folder, shaped like agy 1.5.25's (measured 10/12/2026). */
type Conversation = {
  id: string;
  /** Folders of its history row (`workspace_uris`), or raw strings when `rawUris`. */
  workspaces?: string[];
  rawUris?: string[];
  title?: string;
  preview?: string;
  parent?: string;
  /** `step_count` of the history row. */
  stepCount?: number;
  /** Rows of the file's `steps` and `gen_metadata`. */
  steps?: number;
  gen?: number;
  cascade?: string;
  ageMs?: number;
  wal?: boolean;
  /** `none`: a history row without its file; `link`: the file is a symbolic link; `other`: not agy's tables. */
  file?: 'agy' | 'none' | 'link' | 'other';
  /** false: a file without a history row. */
  row?: boolean;
};

function agyFolder(workspace: string, conversations: Conversation[], now = Date.now()): string {
  const dir = emptyAgyDir();
  const folder = join(dir, 'conversations');
  mkdirSync(folder);
  const index = new DatabaseSync(join(dir, 'conversation_summaries.db'));
  index.exec("CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', "
    + "step_count integer NOT NULL DEFAULT 0, workspace_uris text NOT NULL, parent_conversation_id text NOT NULL DEFAULT '', PRIMARY KEY (conversation_id))");
  const insert = index.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, workspace_uris, parent_conversation_id) VALUES (?, ?, ?, ?, ?, ?)');
  for (const c of conversations) {
    const uris = c.rawUris ?? (c.workspaces ?? [workspace]).map((p) => pathToFileURL(p).href);
    if (c.row !== false) insert.run(c.id, c.title ?? '', c.preview ?? '', c.stepCount ?? 0, JSON.stringify(uris), c.parent ?? '');
    if (c.file === 'none') continue;
    const target = c.file === 'link' ? join(dir, `${c.id}.real`) : join(folder, `${c.id}.db`);
    const db = new DatabaseSync(target);
    if (c.file === 'other') {
      db.exec('CREATE TABLE notes (body text)');
    } else {
      db.exec('CREATE TABLE trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer, source integer, PRIMARY KEY (trajectory_id))');
      db.exec('CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, step_payload blob, PRIMARY KEY (idx))');
      db.exec('CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))');
      db.prepare('INSERT INTO trajectory_meta VALUES (?, ?, 4, 17)').run(`t-${c.id}`, c.cascade ?? c.id);
      for (let i = 0; i < (c.steps ?? 0); i += 1) db.prepare('INSERT INTO steps (idx, step_payload) VALUES (?, ?)').run(i, Buffer.from('Fix the build'));
      for (let i = 0; i < (c.gen ?? 0); i += 1) db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(i, Buffer.from('model call'));
    }
    db.close();
    if (c.file === 'link') symlinkSync(target, join(folder, `${c.id}.db`));
    if (c.wal) writeFileSync(join(folder, `${c.id}.db-wal`), 'pending writes');
    const at = new Date(now - (c.ageMs ?? 2 * HOUR));
    utimesSync(target, at, at);
  }
  index.close();
  return dir;
}

/** Every file of a folder with its bytes' hash and its time: to prove a conversation was not touched. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name);
    const stat = statSync(file);
    out[name] = stat.isFile() ? `${createHash('sha256').update(readFileSync(file)).digest('hex')} ${stat.mtimeMs}` : 'dir';
  }
  return out;
}

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const LEFTOVER = uuid(1);
const LEFTOVER_2 = uuid(2);
const PERSON = uuid(3);

/** The probe's leftovers, next to every look-alike a person's conversation could have: one change each. */
function mixedConversations(workspace: string, project: string): Conversation[] {
  return [
    { id: LEFTOVER },
    { id: LEFTOVER_2 },
    // A person's real conversation, in the very folder the probe runs in.
    { id: PERSON, title: 'Fix the build', preview: 'the build fails on Windows', stepCount: 3, steps: 3, gen: 2 },
    { id: uuid(4), workspaces: [project] },
    { id: uuid(5), workspaces: [workspace, project] },
    { id: uuid(6), title: 'Untitled draft' },
    { id: uuid(7), preview: 'hello' },
    { id: uuid(8), stepCount: 1 },
    { id: uuid(9), parent: uuid(3) },
    { id: uuid(10), steps: 1 },
    { id: uuid(11), gen: 1 },
    { id: uuid(12), ageMs: 5 * 60_000 },
    { id: uuid(13), wal: true },
    { id: uuid(14), cascade: uuid(99) },
    { id: uuid(15), file: 'none' },
    { id: uuid(16), file: 'link' },
    { id: uuid(17), file: 'other' },
    { id: uuid(18), row: false },
    { id: 'not-a-conversation-id' },
    { id: uuid(19), rawUris: ['http://127.0.0.1/'] },
    { id: uuid(20), rawUris: [`${pathToFileURL(workspace).href}/sub`] },
  ];
}

test('a workspace is a local folder of this system, compared as a path', () => {
  const folder = mkdtempSync(join(tmpdir(), 'timon-agy-ws-'));
  assert.equal(uriNamesFolder(pathToFileURL(folder).href, folder), true);
  assert.equal(uriNamesFolder(`${pathToFileURL(folder).href}/`, folder), true, 'a trailing slash is the same folder');
  assert.equal(uriNamesFolder(pathToFileURL(join(folder, 'project')).href, folder), false);
  assert.equal(uriNamesFolder(pathToFileURL(join(folder, '..')).href, folder), false);
  for (const odd of ['http://127.0.0.1/', folder, '', null, 3, ['file:///']]) assert.equal(uriNamesFolder(odd, folder), false, String(odd));
  rmSync(folder, { recursive: true, force: true });
});

test('agy\'s folder follows the home its process gets', () => {
  const home = mkdtempSync(join(tmpdir(), 'timon-agy-profile-home-'));
  const key = posix ? 'HOME' : 'USERPROFILE';
  assert.equal(agyDataDir({ [key]: home }), join(home, '.gemini', 'antigravity-cli'));
  assert.equal(agyDataDir({ [key]: 'relative/home' }), join(process.env.HOME ?? '', '.gemini', 'antigravity-cli'), 'never a relative home');
  assert.equal(agyDataDir(), join(process.env.HOME ?? '', '.gemini', 'antigravity-cli'));
  rmSync(home, { recursive: true, force: true });
});

test('on Windows agy\'s folder is under USERPROFILE, joined with Windows rules whatever system runs the check', () => {
  const env = { USERPROFILE: 'C:\\Users\\Ada Lovelace', HOME: '/home/ada' };
  assert.equal(agyDataDir(env, 'win32'), 'C:\\Users\\Ada Lovelace\\.gemini\\antigravity-cli');
  assert.equal(agyDataDir(env, 'linux'), '/home/ada/.gemini/antigravity-cli');
  assert.equal(agyDataDir({ USERPROFILE: 'D:/Users/ada' }, 'win32'), 'D:\\Users\\ada\\.gemini\\antigravity-cli', 'forward slashes are a Windows path too');
  assert.notEqual(agyDataDir({ USERPROFILE: 'Users\\ada' }, 'win32'), 'Users\\ada\\.gemini\\antigravity-cli', 'never a relative home');
});

/* ── The sign-in check (issue: Windows keeps agy's sign-in in the Credential Manager) ── */

type AuthStatus = { ok: boolean; detail: string; signInCommand: string | null; path?: string; source?: 'file' | 'environment' | null };
const { antigravityAuthStatus, ANTIGRAVITY_TOKEN_FILE } = await import('../../official-providers/provider-acp/lib/agents.js') as unknown as {
  ANTIGRAVITY_TOKEN_FILE: string;
  antigravityAuthStatus(deps: {
    signedIn: (profile: undefined, options: { read: boolean }) => Promise<boolean | null>;
    readAllowed: () => boolean;
    platform?: NodeJS.Platform;
    exists?: (path: string) => boolean;
  }): (env: Record<string, string>) => AuthStatus | Promise<AuthStatus>;
};

const WIN_ENV = { USERPROFILE: 'C:\\Users\\ada', APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' };
const WIN_TOKEN = 'C:\\Users\\ada\\.gemini\\antigravity-cli\\antigravity-oauth-token';

test('the token file, where agy wrote one, answers at once: the Windows path is the one checked', () => {
  const asked: string[] = [];
  const check = antigravityAuthStatus({
    platform: 'win32',
    exists: (path) => { asked.push(path); return path === WIN_TOKEN; },
    signedIn: () => assert.fail('no agy started when the file answers'),
    readAllowed: () => true,
  });
  const status = check(WIN_ENV);
  assert.ok(!(status instanceof Promise), 'synchronous: the doctor and the first-run screen read it too');
  assert.deepEqual(status, { ok: true, detail: 'agy keeps its sign-in in its own folder', signInCommand: null, path: WIN_TOKEN, source: 'file' });
  assert.deepEqual(asked, [WIN_TOKEN]);
  assert.equal(ANTIGRAVITY_TOKEN_FILE, 'antigravity-oauth-token');
});

test('with no token file (Windows keeps it in the keychain) agy\'s own answer decides; unknown is never "signed out"', async () => {
  const calls: Array<{ read: boolean }> = [];
  let verdict: boolean | null = true;
  let gauge = true;
  const check = antigravityAuthStatus({
    platform: 'win32',
    exists: () => false,
    signedIn: async (_profile, options) => { calls.push(options); return verdict; },
    readAllowed: () => gauge,
  });
  const signedIn = check(WIN_ENV);
  assert.ok(signedIn instanceof Promise, 'only agy can read the keychain: the answer is asynchronous');
  assert.deepEqual(await signedIn, { ok: true, detail: 'agy opened a session with the sign-in saved in the system keychain', signInCommand: null, path: WIN_TOKEN, source: null });

  verdict = false;
  assert.deepEqual(await check(WIN_ENV), { ok: false, detail: 'agy has no saved sign-in', signInCommand: 'agy', path: WIN_TOKEN, source: null });

  verdict = null;
  gauge = false;
  const unknown = check(WIN_ENV);
  // Dropped unawaited by a caller that only wants an immediate answer: no unhandled rejection.
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(unknown, /unknown/);
  assert.deepEqual(calls, [{ read: true }, { read: true }, { read: false }], 'the gauge switch off starts no agy for the check');
});

test('agy\'s session decides the sign-in: opened, refused, or proved even when the quota itself fails', { skip: !posix }, async () => {
  scenario('ok');
  const ok = probe();
  assert.equal(await ok.signedIn(undefined, { read: false }), null, 'before any reading, nothing is known and no agy started');
  assert.equal(await ok.signedIn(), true);

  const refused = scenario('auth');
  const out = probe();
  assert.equal(await out.signedIn(), false);
  assert.equal(await out.signedIn(), false, 'from the cache');
  assert.equal(refused.pids().length, 1, 'the check shares the gauge\'s cache: one agy');
  assert.equal(refused.authenticated().length, 0, 'never `authenticate`: no browser page opened');

  const old = scenario('old');
  const quotaless = probe();
  await assert.rejects(quotaless.getUsage(), /does not report its quota/);
  assert.equal(await quotaless.signedIn(undefined, { read: false }), true, 'the session opened before the quota failed');
  assertCleanedUp(old);
});

test('only the empty conversations the probe opened in its own folder are leftovers; a person\'s is never one', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'timon-agy-ws-'));
  const project = mkdtempSync(join(tmpdir(), 'timon-agy-project-'));
  const dir = agyFolder(workspace, mixedConversations(workspace, project));
  const before = snapshot(join(dir, 'conversations'));
  assert.deepEqual((await probeLeftovers(dir, workspace)).sort(), [LEFTOVER, LEFTOVER_2]);
  assert.deepEqual(snapshot(join(dir, 'conversations')), before, 'read without a byte or a file written next to them');
  assert.deepEqual(await probeLeftovers(emptyAgyDir(), workspace), [], 'no agy folder, nothing');
  for (const d of [workspace, project, dir]) rmSync(d, { recursive: true, force: true });
});

test('an agy history in another shape is doubt: nothing is a leftover', async () => {
  const dir = emptyAgyDir();
  mkdirSync(join(dir, 'conversations'));
  const index = new DatabaseSync(join(dir, 'conversation_summaries.db'));
  index.exec('CREATE TABLE conversation_summaries (conversation_id text, workspace_uris text)');
  index.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(LEFTOVER, '[]');
  index.close();
  assert.deepEqual(await probeLeftovers(dir, tmpdir()), []);
  writeFileSync(join(dir, 'conversation_summaries.db'), 'not a database');
  assert.deepEqual(await probeLeftovers(dir, tmpdir()), []);
  rmSync(dir, { recursive: true, force: true });
});

test('once per run, the leftovers of earlier versions are handed to agy; the person\'s conversation is never named', { skip: !posix }, async () => {
  const workspace = process.env.TIMON_HOME!;
  const project = mkdtempSync(join(tmpdir(), 'timon-agy-project-'));
  const dir = agyFolder(workspace, mixedConversations(workspace, project));
  const before = snapshot(join(dir, 'conversations'));
  const run = scenario('ok');
  const usage = probe(undefined, dir);
  assert.deepEqual((await usage.getUsage()).windows, EXPECTED);
  assert.equal(run.seen().cwd, workspace, 'the probe\'s agy runs in the daemon\'s home');
  assert.equal(await usage.leftoverSweep(), 2);
  const [session] = run.sessions();
  const calls = cleanedIds(run);
  assert.deepEqual(calls[0], [session], 'the probe\'s own session first');
  assert.deepEqual(calls.slice(1).flat().sort(), [LEFTOVER, LEFTOVER_2]);
  assert.equal(calls.flat().includes(PERSON), false, 'the person\'s conversation is never named');
  assert.deepEqual(snapshot(join(dir, 'conversations')), before, 'nor touched: Timon deletes no file of agy\'s');
  await usage.getUsage(undefined, { force: true });
  assert.equal(cleanedIds(run).length, calls.length + 1, 'the next reading deletes its own session, and searches no more');
  assertCleanedUp(run);
  rmSync(project, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('one id agy refuses does not keep the others: the batch is asked id by id', { skip: !posix }, async () => {
  const workspace = process.env.TIMON_HOME!;
  const dir = agyFolder(workspace, [{ id: LEFTOVER }, { id: LEFTOVER_2 }]);
  const run = scenario('ok', [SUMMARY], [LEFTOVER]);
  const usage = probe(undefined, dir);
  await usage.getUsage();
  assert.equal(await usage.leftoverSweep(), 1);
  assert.deepEqual(cleanedIds(run).slice(1).map((ids) => ids.sort()), [[LEFTOVER, LEFTOVER_2], [LEFTOVER], [LEFTOVER_2]]);
  rmSync(dir, { recursive: true, force: true });
});

/* ── The daemon's own path ─────────────────────────────────────────────────── */

test('the gauge reaches the probe through the registry, for Antigravity only', { skip: !posix }, async () => {
  const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
  await mountOfficialProviders();
  const { getBackend } = await import('../backends/index.js');
  const { getDialect } = await import('../backends/registry.js');
  assert.equal(typeof getDialect('antigravity')?.accountUsage, 'function');
  assert.equal(getDialect('opencode')?.accountUsage, undefined);
  assert.equal(getDialect('hermes')?.accountUsage, undefined);
  const run = scenario('ok');
  const usage = await getBackend('antigravity').accountUsage!();
  assert.deepEqual(usage, { windows: EXPECTED, extra: null });
  const seen = run.seen();
  assert.equal(seen.AGY_ADC_AUTH, '');
  assert.equal(seen.GEMINI_API_KEY, '');
  assertCleanedUp(run);
});

test('the daemon\'s sign-in check reaches Antigravity: no token file, agy\'s session answers', { skip: !posix }, async () => {
  const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
  await mountOfficialProviders();
  const { providerAuthStatus, authStatusNow } = await import('../backends/registry.js');
  const home = mkdtempSync(join(tmpdir(), 'timon-agy-signin-home-'));
  scenario('ok');
  const status = await providerAuthStatus('antigravity', { HOME: home });
  assert.equal(status?.ok, true);
  assert.equal(status?.path, join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
  assert.equal(authStatusNow('antigravity', { HOME: home }), null, 'an asynchronous answer is not one the doctor waits for');
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), '{}');
  assert.equal(authStatusNow('antigravity', { HOME: home })?.source, 'file', 'the token file answers at once');
  rmSync(home, { recursive: true, force: true });
});

test('the provider page switch turns the gauge off: no agy started, no figures, no error', { skip: !posix }, async () => {
  const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
  await mountOfficialProviders();
  const { getBackend } = await import('../backends/index.js');
  const { dbApi } = await import('../db.js');
  const { getBackendUsage } = await import('../usage.js');
  const run = scenario('ok');
  dbApi.pluginKvSet('provider-acp', '@settings/quotaGauge', 'false');
  try {
    assert.equal(await getBackend('antigravity').accountUsage!({ force: true }), null);
    const report = await getBackendUsage('antigravity', { force: true });
    assert.equal(report.supported, false, 'read as a provider that reports no quota');
    assert.equal(run.pids().length, 0, 'switched off, the gauge starts no agy');
  } finally {
    dbApi.pluginKvSet('provider-acp', '@settings/quotaGauge', 'true');
  }
  assert.deepEqual(await getBackend('antigravity').accountUsage!({ force: true }), { windows: EXPECTED, extra: null });
  assert.equal(run.pids().length, 1, 'switched back on, the next reading starts agy again');
  assertCleanedUp(run);
});
