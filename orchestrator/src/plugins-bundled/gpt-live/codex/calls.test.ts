/**
 * A voice call against a fake app-server: what it is asked, what never reaches
 * it, and that no process or folder outlives the call, however it ends.
 */
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-voice-calls-'));
process.env.TIMON_API_TOKEN = 'mission-token';
process.env.OPENAI_API_KEY = 'sk-must-not-leak';
process.env.ANTHROPIC_AUTH_TOKEN = 'must-not-leak';
process.env.CODEX_HOME = '/nowhere';

const {
  APP_SERVER_ARGS, createCodexVoice, olderThan, parseCodexVersion, toInitialItems,
} = await import('./calls.js');
const { VoiceError } = await import('./errors.js');
const { BackendAccountError } = await import('../../../backends/account-launch.js');

const FAKE = fileURLToPath(new URL('./__fixtures__/fake-app-server.mjs', import.meta.url));
const FAST = { pollWaitMs: 200, rpcMs: 3_000, answerMs: 400, sweepMs: 20, retainMs: 5_000 };

type Entry = {
  boot?: { pid: number; env: string[]; home: string; cwd: string; config: boolean; auth: boolean };
  message?: { id?: number; method?: string; params?: Record<string, unknown>; error?: unknown };
};

function rig(scenario = 'ok', limits: Record<string, number> = {}, over: { version?: string | null; authFile?: (user: string) => string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-rig-'));
  const log = join(dir, 'log.jsonl');
  const authFile = join(dir, 'auth.json');
  writeFileSync(authFile, JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'first' }, last_refresh: '2026-01-01T00:00:00Z' }));
  const homeRoot = join(dir, 'runs');
  const spawned: string[][] = [];
  const voice = createCodexVoice({
    launcher: {
      version: async () => (over.version === undefined ? 'codex-cli 0.179.0' : over.version),
      spawn: (args, options) => {
        spawned.push(args);
        return spawn(process.execPath, [FAKE, scenario, log], { ...options, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      },
    },
    authFile: over.authFile ?? (() => authFile),
    homeRoot,
    limits: { ...FAST, ...limits },
  });
  const entries = (): Entry[] => existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Entry)
    : [];
  return {
    voice,
    authFile,
    spawned,
    entries,
    sent: (method: string) => entries().filter((e) => e.message?.method === method).map((e) => e.message!.params!),
    boots: () => entries().flatMap((e) => (e.boot ? [e.boot] : [])),
    homes: () => (existsSync(homeRoot) ? readdirSync(homeRoot) : []),
  };
}

const INPUT = { sdp: 'v=0 offer', prompt: 'Be the voice.', history: [{ role: 'user' as const, text: 'Code name ORION.' }] };

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const limit = Date.now() + 5_000;
  while (!check()) {
    assert.ok(Date.now() < limit, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function refusal(promise: Promise<unknown>): Promise<InstanceType<typeof VoiceError>> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof VoiceError, String(error));
    return error;
  }
  return assert.fail('expected a refusal');
}

test('the status names what is missing', async () => {
  const state = async (over: Parameters<typeof rig>[2], userId = 'u') => {
    const r = rig('ok', {}, over);
    const answer = await r.voice.status(userId);
    await r.voice.dispose();
    return answer.state;
  };
  assert.equal(await state({ version: null }), 'cli_missing');
  assert.equal(await state({ version: 'codex-cli 0.178.9' }), 'cli_outdated');
  assert.equal(await state({ authFile: () => join(tmpdir(), 'no-such-auth.json') }), 'signed_out');
  assert.equal(await state({ authFile: () => { throw new BackendAccountError('unassigned', 'none'); } }), 'no_account');
  assert.equal(await state({}), 'ready');
});

test('the call opens a locked-down session and hands back the SDP answer', async () => {
  const r = rig();
  const { sdp } = await r.voice.start('ada', INPUT);
  assert.equal(sdp, 'v=0 answer to v=0 offer');

  assert.deepEqual(r.spawned, [APP_SERVER_ARGS]);
  for (const feature of ['shell_tool', 'unified_exec', 'apps', 'plugins']) {
    assert.equal(APP_SERVER_ARGS[APP_SERVER_ARGS.indexOf(feature) - 1], '--disable', feature);
  }
  const [boot] = r.boots();
  assert.deepEqual(boot!.env.filter((key) => /^(TIMON|OPENAI|ANTHROPIC|CODEX)_/i.test(key)), ['CODEX_HOME']);
  assert.ok(boot!.config && boot!.auth);
  assert.ok(boot!.cwd.startsWith(boot!.home) || boot!.cwd.endsWith(join('work')));
  assert.deepEqual(readdirSync(boot!.cwd), []);
  assert.ok(lstatSync(join(boot!.home, 'auth.json')).isSymbolicLink() || process.platform === 'win32');

  const [thread] = r.sent('thread/start');
  assert.equal(thread!.ephemeral, true);
  assert.equal(thread!.sandbox, 'read-only');
  assert.equal(thread!.approvalPolicy, 'never');
  assert.deepEqual(thread!.environments, []);
  const [realtime] = r.sent('thread/realtime/start');
  assert.equal(realtime!.version, 'v3');
  assert.equal(realtime!.clientManagedHandoffs, true);
  assert.equal(realtime!.includeStartupContext, false);
  assert.equal(realtime!.prompt, 'Be the voice.');
  assert.deepEqual(realtime!.initialItems, INPUT.history);
  assert.deepEqual(realtime!.transport, { type: 'webrtc', sdp: 'v=0 offer' });

  await r.voice.dispose();
  assert.equal(alive(boot!.pid), false);
  assert.deepEqual(r.homes(), []);
});

test('a turn is interrupted, a server request refused, a delegation told once', async (t) => {
  const logged: string[] = [];
  t.mock.method(console, 'info', (line: string) => { logged.push(line); });
  const r = rig('delegates');
  const { callId } = await r.voice.start('ada', INPUT);
  await until(() => r.entries().some((e) => e.message?.id === 900), 'the refusal of the server request');
  await until(() => r.sent('turn/interrupt').length === 1, 'the interrupt');
  assert.deepEqual(r.sent('turn/interrupt'), [{ threadId: 't1', turnId: 'turn-1' }]);
  assert.ok(r.entries().find((e) => e.message?.id === 900)!.message!.error);

  const first = await r.voice.poll('ada', callId, 0);
  assert.deepEqual(first.events.map((e) => [e.id, e.request]), [['h1', 'run the tests'], ['h2', 'a <b>']]);
  assert.equal(first.ended, null);
  assert.deepEqual((await r.voice.poll('ada', callId, 2)).events, []);
  assert.deepEqual(logged, ['[gpt-live] unknown codex event type somethingNew']);
  await r.voice.dispose();
});

test('answers are said aloud, notes are only given', async () => {
  const r = rig();
  const { callId } = await r.voice.start('ada', INPUT);
  await r.voice.speak('ada', callId, 'All green.', 'answer');
  await r.voice.speak('ada', callId, 'Ask again.', 'note');
  assert.deepEqual(r.sent('thread/realtime/appendSpeech'), [{ threadId: 't1', text: 'All green.' }]);
  assert.deepEqual(r.sent('thread/realtime/appendText'), [{ threadId: 't1', text: 'Ask again.', role: 'developer' }]);
  await r.voice.dispose();
});

test('a call answers to its owner alone', async () => {
  const r = rig();
  const { callId } = await r.voice.start('ada', INPUT);
  for (const attempt of [
    () => r.voice.poll('bob', callId, 0),
    () => r.voice.speak('bob', callId, 'x', 'answer'),
    async () => r.voice.stop('bob', callId),
  ]) {
    assert.equal((await refusal(attempt())).code, 'gpt_live_codex_call_not_found');
  }
  assert.equal(r.sent('thread/realtime/stop').length, 0);
  assert.ok(alive(r.boots()[0]!.pid));
  await r.voice.dispose();
});

/** A delegation as the page names it, over a mission whose state the test sets. */
function waiting(missionId = 'm1') {
  const mission: { answer: { text: string; over: boolean } | null } = { answer: null };
  return { mission, expected: { missionId, fallback: 'Nothing written.', read: () => mission.answer } };
}

test('the daemon says a delegated answer at the end of the turn, once even if the page brings it too', async (t) => {
  t.mock.method(console, 'info', () => {});
  const r = rig();
  const { callId } = await r.voice.start('ada', INPUT);
  const first = waiting();
  r.voice.expect('ada', callId, 'h1', first.expected);
  r.voice.turnEnded('m1');
  first.mission.answer = { text: 'All green.', over: false };
  r.voice.turnEnded('another');
  r.voice.turnEnded('m1');
  r.voice.turnEnded('m1');
  await r.voice.speak('ada', callId, 'All green, from the page.', 'answer', 'h1');
  r.voice.expect('ada', callId, 'h1', first.expected);
  await until(() => r.sent('thread/realtime/appendSpeech').length > 0, 'the answer');
  assert.deepEqual(r.sent('thread/realtime/appendSpeech'), [{ threadId: 't1', text: 'All green.' }]);

  // The page first: the daemon stays silent. A turn already over is said at once,
  // with the page's words when the agent wrote nothing.
  const second = waiting();
  r.voice.expect('ada', callId, 'h2', second.expected);
  await r.voice.speak('ada', callId, 'From the page.', 'answer', 'h2');
  second.mission.answer = { text: 'Again.', over: true };
  r.voice.turnEnded('m1');
  const third = waiting();
  third.mission.answer = { text: '', over: true };
  r.voice.expect('ada', callId, 'h3', third.expected);
  await until(() => r.sent('thread/realtime/appendSpeech').length > 2, 'three answers');
  assert.deepEqual(r.sent('thread/realtime/appendSpeech').map((params) => params.text), ['All green.', 'From the page.', 'Nothing written.']);

  assert.throws(() => r.voice.expect('bob', callId, 'h4', third.expected), { name: 'VoiceError' });
  assert.throws(() => r.voice.setHidden('bob', callId, true), { name: 'VoiceError' });
  await r.voice.dispose();
});

test('a page in the background keeps its call longer, not forever', async () => {
  const r = rig('ok', { idleMs: 80, hiddenIdleMs: 600 });
  const { callId } = await r.voice.start('ada', INPUT);
  r.voice.setHidden('ada', callId, true);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(r.boots().filter((boot) => alive(boot.pid)).length, 1);
  await until(() => !alive(r.boots()[0]!.pid), 'the hang-up');
  assert.equal((await r.voice.poll('ada', callId, 0)).ended?.error?.code, 'gpt_live_codex_expired');
  await r.voice.dispose();
});

test('hanging up stops the session, ends the process and removes its folder', async () => {
  const r = rig();
  const { callId } = await r.voice.start('ada', INPUT);
  r.voice.stop('ada', callId);
  await r.voice.settled();
  assert.deepEqual(r.sent('thread/realtime/stop'), [{ threadId: 't1' }]);
  assert.equal(alive(r.boots()[0]!.pid), false);
  assert.deepEqual(r.homes(), []);
  assert.deepEqual((await r.voice.poll('ada', callId, 0)).ended, { error: null });
  assert.equal((await refusal(r.voice.speak('ada', callId, 'x', 'answer'))).status, 404);
  await r.voice.dispose();
});

test('one call per user: a new one ends the previous one, another user keeps theirs', async () => {
  const r = rig();
  await r.voice.start('bob', INPUT);
  await r.voice.start('ada', INPUT);
  await r.voice.start('ada', INPUT);
  await r.voice.settled();
  const [bob, first, second] = r.boots().map((boot) => boot.pid);
  assert.deepEqual([alive(bob!), alive(first!), alive(second!)], [true, false, true]);
  assert.equal(r.homes().length, 2);
  await r.voice.dispose();
  assert.deepEqual([alive(bob!), alive(second!)], [false, false]);
  assert.deepEqual(r.homes(), []);
});

test('two starts at once keep a single process', async () => {
  const r = rig();
  const results = await Promise.allSettled([r.voice.start('ada', INPUT), r.voice.start('ada', INPUT)]);
  assert.deepEqual(results.map((result) => result.status), ['rejected', 'fulfilled']);
  await r.voice.settled();
  assert.equal(r.boots().filter((boot) => alive(boot.pid)).length, 1);
  await r.voice.dispose();
});

for (const [name, scenario, limits, code] of [
  ['a page that stopped polling', 'ok', { idleMs: 100 }, 'gpt_live_codex_expired'],
  ['the maximum duration', 'ok', { maxCallMs: 100 }, 'gpt_live_codex_max_duration'],
  ['the death of the process', 'dies', {}, 'gpt_live_codex_stopped'],
  ['a session closed for its usage', 'closes', {}, 'gpt_live_codex_usage_limit'],
] as const) {
  test(`${name} ends the call and says why`, async () => {
    const r = rig(scenario, limits);
    const { callId } = await r.voice.start('ada', INPUT);
    await until(() => !alive(r.boots()[0]!.pid) && r.homes().length === 0, 'the end of the call');
    assert.deepEqual((await r.voice.poll('ada', callId, 0)).ended?.error?.code, code);
    await r.voice.dispose();
  });
}

test('a process that ignores the hang-up is killed', async () => {
  const r = rig('stubborn');
  const { callId } = await r.voice.start('ada', INPUT);
  r.voice.stop('ada', callId);
  await r.voice.settled();
  assert.equal(alive(r.boots()[0]!.pid), false);
  await r.voice.dispose();
});

for (const [scenario, code] of [
  ['usage', 'gpt_live_codex_usage_limit'],
  ['refused', 'gpt_live_codex_refused'],
  ['incompatible', 'gpt_live_codex_incompatible'],
  ['silent', 'gpt_live_codex_failed'],
  ['apikey', 'gpt_live_codex_signed_out'],
] as const) {
  test(`a ${scenario} start is a clear refusal that leaves nothing behind`, async (t) => {
    const warned: string[] = [];
    t.mock.method(console, 'warn', (line: string) => { warned.push(line); });
    const r = rig(scenario);
    assert.equal((await refusal(r.voice.start('ada', INPUT))).code, code);
    await r.voice.settled();
    assert.equal(alive(r.boots()[0]!.pid), false);
    assert.deepEqual(r.homes(), []);
    assert.ok(!warned.join('\n').includes('v=0'));
    await r.voice.dispose();
  });
}

test('a CLI that cannot start is refused, not a crash', async () => {
  const voice = createCodexVoice({
    launcher: {
      version: async () => 'codex-cli 0.179.0',
      spawn: (_args, options) => spawn(join(tmpdir(), 'no-such-codex'), [], { ...options, stdio: ['pipe', 'pipe', 'pipe'] }),
    },
    authFile: () => rig().authFile,
    homeRoot: mkdtempSync(join(tmpdir(), 'voice-runs-')),
    limits: FAST,
  });
  assert.equal((await refusal(voice.start('ada', INPUT))).code, 'gpt_live_codex_failed');
  await voice.dispose();
});

test('a sign-in refreshed during a call goes back to its account', async () => {
  const r = rig('refresh');
  await r.voice.start('ada', INPUT);
  await until(() => readFileSync(r.authFile, 'utf8').includes('refreshed'), 'the write-back');
  await r.voice.dispose();
  assert.deepEqual(r.homes(), []);
});

test('the history fits the session: newest whole messages, oldest first, 128 at most', () => {
  // Two bytes a character: the budget counts bytes.
  const big = Array.from({ length: 10 }, (_, i) => ({ role: 'user' as const, text: `${i}${'\u00e9'.repeat(2_000)}` }));
  const kept = toInitialItems(big);
  assert.equal(kept.length, 5);
  assert.ok(kept[0]!.text.startsWith('5') && kept.at(-1)!.text.startsWith('9'));
  assert.equal(toInitialItems(Array.from({ length: 200 }, () => ({ role: 'user' as const, text: 'x' }))).length, 128);
});

test('versions are compared number by number', () => {
  assert.equal(parseCodexVersion('codex-cli 0.179.0\n'), '0.179.0');
  assert.equal(parseCodexVersion('nothing'), null);
  assert.equal(olderThan('0.9.0', '0.179.0'), true);
  assert.equal(olderThan('0.179.0', '0.179.0'), false);
  assert.equal(olderThan('1.0.0', '0.179.0'), false);
});
