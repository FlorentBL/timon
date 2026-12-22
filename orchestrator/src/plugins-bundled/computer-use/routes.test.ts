import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { dbApi } from '../../db.js';
import { agentConfig, agentDir } from '../../paths.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { journalArgs, registerComputerRoutes } from './routes.js';
import { callNativeComputer, computerUnavailableHint, NativeComputerError } from '../../native-computer-provider.js';
import { apiError } from '../../api-error.js';
import { agentWideningRefusal } from '../../users/privileged-overrides.js';
import { config, setConfig } from '../../config/load.js';
import { listPending, resolvePermission } from '../../permissions.js';
import { bus } from '../../bus.js';
import { computerActionDecision } from './action-rules.js';
import type { ComputerActionRule } from '../../config/schema.js';

const alice = createTestAccount(dbApi, { email: 'computer-alice@example.test', name: 'Alice', passwordHash: 'unused' });
const cookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(cookie), userId: alice.id, expiresAt: Date.now() + 60_000 });

/** `channel`: what launched the mission (`routine` is one nobody watches); absent = a person's conversation. */
function agentWith(name: string, config: object, channel?: string): string {
  return agentMission(name, config, channel).token;
}
function agentMission(name: string, config: object, channel?: string): { mission: string; token: string } {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify(config));
  const mission = randomUUID();
  dbApi.createMission(mission, name, 'test', channel ? { channel } : undefined, alice.id);
  return { mission, token: issueMissionApiToken(mission) };
}
const enabledToken = agentWith('computer-on', { computer_use: true });
const disabledToken = agentWith('computer-off', {});
const autonomousToken = agentWith('computer-autonomous', { computer_use: true }, 'routine');
const approval = randomUUID();

const forwarded: ({ allowedApps: { app: string; mode: string }[] } | undefined)[] = [];
const everything: ({ allApps?: boolean; excludedApps?: readonly string[] } | undefined)[] = [];
const modes: (string | undefined)[] = [];
const agents: (string | undefined)[] = [];
const calls: { command: string; args: Record<string, unknown>; actor: string; timeoutMs?: number }[] = [];
let desktop: 'up' | 'down' | 'stopped' | 'echo' | 'timon' | { home: string } = 'up';
const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'computer-test-daemon' }));
app.use(express.json());
registerComputerRoutes(app, {
  call: async (command, args, actor, options) => {
    calls.push({ command, args, actor, ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
    modes.push(options?.mode);
    agents.push(options?.agent);
    everything.push(options?.allApps === undefined ? undefined : { allApps: options.allApps, excludedApps: options.excludedApps });
    forwarded.push(options?.allowedApps === undefined ? undefined : { allowedApps: [...options.allowedApps] });
    if (typeof desktop === 'object') return callNativeComputer(command, args, actor, { ...options, home: desktop.home });
    if (desktop === 'down') throw new NativeComputerError(apiError('computer_unavailable', 'down'), 503);
    if (desktop === 'stopped') throw new NativeComputerError(apiError('computer_stopped', 'stopped'), 409);
    if (desktop === 'echo') throw new Error(`driver rejected ${String(args.text)}`);
    if (desktop === 'timon' && command !== 'minimize_timon' && command !== 'restore_timon') {
      throw new NativeComputerError(apiError('computer_timon_page', 'The window in front shows a Timon page.'), 403);
    }
    if (command === 'minimize_timon') return { minimized: 1 };
    if (command === 'prepare_action') return { approval, application: 'TextEdit', window: 'Draft', windowId: '44:2' };
    return { command };
  },
});
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer`;
/** `auth` is a kind of caller, or a mission token of its own. */
async function post(command: string, body: object = {}, auth: 'user' | 'enabled' | 'disabled' | 'autonomous' | 'daemon' | 'anonymous' | { token: string } = 'enabled', signal?: AbortSignal) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth === 'user') headers.cookie = `${SESSION_COOKIE}=${cookie}`;
  if (auth === 'enabled') headers.authorization = `Bearer ${enabledToken}`;
  if (auth === 'disabled') headers.authorization = `Bearer ${disabledToken}`;
  if (auth === 'autonomous') headers.authorization = `Bearer ${autonomousToken}`;
  if (auth === 'daemon') headers.authorization = 'Bearer computer-test-daemon';
  if (typeof auth === 'object') headers.authorization = `Bearer ${auth.token}`;
  const res = await fetch(`${base}/${command}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
  return { status: res.status, json: await res.json() as any };
}

function allowActions(t: TestContext, ...commands: ComputerActionRule['command'][]): void {
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: commands.map((command) => ({ command, decision: 'allow' })) } });
  t.after(() => setConfig(original));
}

test('an anonymous request is refused', async () => {
  assert.equal((await post('status', {}, 'anonymous')).status, 401);
  assert.equal(calls.length, 0);
});

test('an agent without computer_use gets 403 computer_use_disabled', async () => {
  const res = await post('click', { x: 1, y: 2 }, 'disabled');
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'computer_use_disabled');
  assert.equal((await post('status', {}, 'disabled')).status, 403);
  assert.equal(calls.length, 0);
});

test('the daemon token is never accepted for a command', async () => {
  const res = await post('status', {}, 'daemon');
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'computer_mission_token_required');
});

test('an unknown command is refused with 400, invalid arguments too', async () => {
  const unknown = await post('format_disk');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, 'computer_command_unknown');
  assert.equal((await post('click', { x: 'a', y: 2 })).json.code, 'computer_args_invalid');
  assert.equal((await post('type', { text: 'x'.repeat(2001) })).status, 400);
  assert.equal((await post('click', { x: 1, y: 2, actor: 'human' })).status, 400);
  assert.equal((await post('prepare_action', { command: 'key', args: { keys: 'Space' } })).status, 400);
  assert.equal((await post('confirmed_action', { command: 'key', args: { keys: 'Space' }, approval })).status, 400);
  assert.equal(calls.length, 0);
});

test('the actor comes from the authentication, never the body', async (t) => {
  allowActions(t, 'click');
  const res = await post('click', { x: 1, y: 2, button: 'right' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true, result: { command: 'click' } });
  assert.deepEqual(calls.at(-1), { command: 'click', args: { x: 1, y: 2, button: 'right' }, actor: 'agent' });
  await post('stop', {}, 'user');
  assert.equal(calls.at(-1)?.actor, 'human');
});

test('the agent\'s name travels with its commands, to label the pointer, and never with a person\'s', async () => {
  await post('move', { x: 1, y: 2 });
  assert.equal(agents.at(-1), 'computer-on');
  await post('status', {}, 'user');
  assert.equal(agents.at(-1), undefined);
});

test('stop and resume are reserved to people, who can do nothing else', async () => {
  assert.equal((await post('stop', {}, 'enabled')).json.code, 'computer_command_user_only');
  assert.equal((await post('resume', {}, 'enabled')).status, 403);
  assert.equal((await post('status', {}, 'user')).status, 200);
  assert.equal((await post('resume', {}, 'user')).status, 200);
  assert.equal((await post('click', { x: 1, y: 2 }, 'user')).status, 403);
});

test('an absent desktop answers 503 and a stopped one 409', async () => {
  desktop = 'down';
  const down = await post('screenshot');
  assert.equal(down.status, 503);
  assert.equal(down.json.code, 'computer_unavailable');
  desktop = 'stopped';
  const stopped = await post('move', { x: 1, y: 1 });
  assert.equal(stopped.status, 409);
  assert.equal(stopped.json.code, 'computer_stopped');
  desktop = 'up';
});

test('only a person polling status gets an idle answer without a desktop, and the next poll sees it connect', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  desktop = { home };
  t.after(() => { desktop = 'up'; });
  const idle = await post('status', {}, 'user');
  assert.equal(idle.status, 200);
  assert.deepEqual(idle.json, { ok: true, result: { available: false, active: false, stopped: false } });
  const agent = await post('status');
  assert.equal(agent.status, 503);
  assert.equal(agent.json.code, 'computer_unavailable');
  for (const command of ['stop', 'resume']) assert.equal((await post(command, {}, 'user')).status, 503);

  const file = join(home, 'computer-native', 'provider.json');
  mkdirSync(join(home, 'computer-native'));
  writeFileSync(file, '{}');
  assert.equal((await post('status', {}, 'user')).status, 503, 'invalid registration');

  const provider = createServer((_req, res) => {
    res.end(JSON.stringify({ ok: true, result: { available: true, active: false, stopped: true } }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    const origin = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    writeFileSync(file, JSON.stringify({ version: 1, origin, token: 'x'.repeat(40), pid: 1 }));
    const connected = await post('status', {}, 'user');
    assert.equal(connected.status, 200);
    assert.equal(connected.json.result.stopped, true);
  } finally {
    provider.close();
    await once(provider, 'close');
  }
  assert.equal((await post('status', {}, 'user')).status, 503, 'registered desktop unreachable');
});

test('typed text never reaches the logs', async () => {
  const secret = 'hunter2-typed-text';
  const lines: string[] = [];
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const key of Object.keys(originals) as (keyof typeof originals)[]) console[key] = (...parts: unknown[]) => { lines.push(parts.join(' ')); };
  try {
    await post('type', { text: secret });
    desktop = 'echo';
    const res = await post('type', { text: secret });
    assert.equal(res.status, 400);
  } finally {
    Object.assign(console, originals);
    desktop = 'up';
  }
  assert.equal(lines.some((line) => line.includes(secret)), false);
});

test('only a person turns computer_use on', () => {
  assert.match(agentWideningRefusal({ computer_use: true }, null) ?? '', /computer_use/);
  assert.equal(agentWideningRefusal({ computer_use: true }, { computer_use: true }), null);
  // The list of allowed applications: kept or narrowed by an agent's token, never widened.
  assert.match(agentWideningRefusal({ computer_use_apps: ['Notepad'] }, null) ?? '', /computer_use_apps/);
  assert.match(agentWideningRefusal({ computer_use_apps: ['Notepad', 'Calc'] }, { computer_use_apps: ['notepad'] }) ?? '', /adds Calc/);
  assert.equal(agentWideningRefusal({ computer_use_apps: ['NOTEPAD'] }, { computer_use_apps: ['Notepad', 'Calc'] }), null);
  assert.equal(agentWideningRefusal({ computer_use_apps: [] }, null), null);
  assert.match(agentWideningRefusal({ computer_use_apps: 'Notepad' }, null) ?? '', /array of strings/);
  assert.equal(agentWideningRefusal({ computer_use: false }, null), null);
  assert.match(agentWideningRefusal({ computer_use: 'yes' }, null) ?? '', /boolean/);
});

test('setting up the computer is reserved to people: an agent and an anonymous caller are refused', async () => {
  for (const command of ['request_permissions', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'restart_app']) {
    const agent = await post(command, {}, 'enabled');
    assert.equal(agent.status, 403);
    assert.equal(agent.json.code, 'computer_command_user_only');
    assert.equal((await post(command, {}, 'anonymous')).status, 401);
    assert.equal((await post(command, {}, 'daemon')).status, 403);
    assert.equal((await post(command, { actor: 'agent' }, 'user')).json.code, 'computer_args_invalid');
  }
  const before = calls.length;
  assert.equal((await post('request_permissions', {}, 'disabled')).status, 403);
  assert.equal(calls.length, before);
  const person = await post('request_permissions', {}, 'user');
  assert.equal(person.status, 200);
  assert.deepEqual(calls.at(-1), { command: 'request_permissions', args: {}, actor: 'human' });
  assert.equal((await post('restart_app', {}, 'user')).status, 200);
  assert.equal((await post('repair_permissions', { bundle: 'x' }, 'user')).json.code, 'computer_args_invalid');
  assert.equal((await post('repair_permissions', {}, 'user')).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'repair_permissions', args: {}, actor: 'human' });
});

test('resetting a macOS permission is reserved to people: an agent and an anonymous caller are refused', async () => {
  const body = { kind: 'accessibility' };
  const agent = await post('reset_permission', body, 'enabled');
  assert.equal(agent.status, 403);
  assert.equal(agent.json.code, 'computer_command_user_only');
  assert.equal((await post('reset_permission', body, 'anonymous')).status, 401);
  assert.equal((await post('reset_permission', body, 'daemon')).status, 403);
  const before = calls.length;
  assert.equal((await post('reset_permission', { kind: 'camera' }, 'user')).json.code, 'computer_args_invalid');
  assert.equal((await post('reset_permission', { kind: 'screen', bundle: 'x' }, 'user')).json.code, 'computer_args_invalid');
  assert.equal(calls.length, before);
  assert.equal((await post('reset_permission', body, 'user')).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'reset_permission', args: body, actor: 'human' });
});

test('an unavailable desktop tells the agent what to ask the user, without echoing the desktop text', async () => {
  const server = (await import('node:http')).createServer((_req, res) => {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: 'computer_unavailable', error: 'Computer use is unavailable: permission-screen. /Users/secret' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    await assert.rejects(callNativeComputer('screenshot', {}, 'agent', { home }), (error: NativeComputerError) => {
      assert.equal(error.status, 503);
      assert.equal(error.body.code, 'computer_unavailable');
      assert.match(error.body.error, /Ask the user to allow Timon under System Settings › Privacy & Security › Screen Recording/);
      assert.doesNotMatch(error.body.error, /secret/);
      return true;
    });
  } finally { server.close(); }
});

test('every unavailable reason has an instruction for the agent', () => {
  assert.match(computerUnavailableHint('permission-accessibility'), /Accessibility/);
  assert.match(computerUnavailableHint('no-input-tool'), /install xdotool/);
  assert.match(computerUnavailableHint('wayland'), /X11/);
  assert.match(computerUnavailableHint('no-desktop'), /desktop app must be running/);
  assert.match(computerUnavailableHint('weird'), /setup card/);
  assert.match(computerUnavailableHint(null), /setup card/);
});

async function getJournal(agent: string, auth: 'user' | 'enabled' | 'disabled' | 'daemon' | 'anonymous', query = '') {
  const headers: Record<string, string> = {};
  if (auth === 'user') headers.cookie = `${SESSION_COOKIE}=${cookie}`;
  if (auth === 'enabled') headers.authorization = `Bearer ${enabledToken}`;
  if (auth === 'disabled') headers.authorization = `Bearer ${disabledToken}`;
  if (auth === 'daemon') headers.authorization = 'Bearer computer-test-daemon';
  const res = await fetch(`${base}/journal?agent=${agent}${query}`, { headers });
  return { status: res.status, json: await res.json() as any };
}

test('the journal records a successful command with reduced arguments and a duration', async (t) => {
  allowActions(t, 'click');
  await post('click', { x: 3, y: 4, button: 'left' });
  const { json } = await getJournal('computer-on', 'user');
  const entry = json.entries[0];
  assert.equal(entry.command, 'click');
  assert.deepEqual(entry.args, { x: 3, y: 4, button: 'left' });
  assert.equal(entry.result, 'ok');
  assert.equal(entry.agent, 'computer-on');
  assert.ok(entry.mission_id);
  assert.ok(entry.duration_ms >= 0 && entry.at > 0);
});

test('the journal records refused commands with their error code', async () => {
  desktop = 'stopped';
  await post('move', { x: 1, y: 1 });
  desktop = 'up';
  assert.equal((await getJournal('computer-on', 'user')).json.entries[0].result, 'computer_stopped');
  await post('click', { x: 9, y: 9 }, 'disabled');
  const off = (await getJournal('computer-off', 'user')).json.entries[0];
  assert.equal(off.result, 'computer_use_disabled');
  assert.equal(off.command, 'click');
});

test('typed text never reaches the journal, only its length', async () => {
  const secret = 'journal-secret-text';
  await post('type', { text: secret });
  desktop = 'echo';
  await post('type', { text: secret });
  desktop = 'up';
  const res = await getJournal('computer-on', 'user');
  assert.equal(JSON.stringify(res.json).includes(secret), false);
  assert.deepEqual(res.json.entries[0].args, { length: secret.length });
  assert.equal(res.json.entries[0].result, 'computer_command_failed');
});

test('the journal is read by people only', async () => {
  assert.equal((await getJournal('computer-on', 'anonymous')).status, 401);
  const agent = await getJournal('computer-on', 'enabled');
  assert.equal(agent.status, 403);
  assert.equal(agent.json.code, 'computer_journal_people_only');
  assert.equal((await getJournal('computer-on', 'daemon')).status, 403);
  assert.equal((await getJournal('', 'user')).status, 400);
  const lim = await getJournal('computer-on', 'user', '&limit=1');
  assert.equal(lim.json.entries.length, 1);
});

test('the journal is bounded to its last 5000 rows', () => {
  for (let i = 0; i < 5010; i++) dbApi.recordComputerJournal({ agent: 'journal-prune', command: 'move', args: { x: i, y: 0 }, result: 'ok', duration_ms: 1 });
  const rows = dbApi.listComputerJournal('journal-prune', 500);
  assert.equal(rows[0].args.x, 5009);
  assert.equal(dbApi.listComputerJournal('computer-on', 500).length, 0, 'the oldest rows were purged');
});

test('the agent\'s allowed applications travel with its commands, never a person\'s or the body\'s', async (t) => {
  allowActions(t, 'click');
  const listed = agentWith('computer-apps', { computer_use: true, computer_use_apps: ['TextEdit', ' ', 3, { app: 'Notes', mode: 'background' }, { app: 'textedit', mode: 'background' }] });
  const listedRes = await fetch(`${base}/click`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${listed}` }, body: JSON.stringify({ x: 1, y: 2 }) });
  assert.equal(listedRes.status, 200);
  assert.deepEqual(forwarded.at(-1), { allowedApps: [{ app: 'TextEdit', mode: 'foreground' }, { app: 'Notes', mode: 'background' }] }, 'a bare name takes the default mode, an object its own');
  await post('click', { x: 1, y: 2 }, 'enabled');
  assert.deepEqual(forwarded.at(-1), { allowedApps: [] }, 'no list stored = nothing allowed');
  await post('list_windows', {}, 'user');
  assert.equal(forwarded.at(-1), undefined, 'a person\'s command carries no list');
  assert.equal((await post('click', { x: 1, y: 2, allowedApps: ['*'] }, 'enabled')).status, 400, 'the body cannot add one');
});

test('the agent\'s mode travels with its commands, never a person\'s or the body\'s', async () => {
  const background = agentWith('computer-bg', { computer_use: true, computer_use_mode: 'background' });
  const send = (token: string, body: unknown) => fetch(`${base}/a11y_tree`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  assert.equal((await send(background, {})).status, 200);
  assert.equal(modes.at(-1), 'background');
  await post('a11y_tree', {}, 'enabled');
  assert.equal(modes.at(-1), 'foreground', 'no mode stored = foreground');
  await post('list_windows', {}, 'user');
  assert.equal(modes.at(-1), undefined, 'a person\'s command carries no mode');
  assert.equal((await send(background, { mode: 'foreground' })).status, 400, 'the body cannot choose it');
});

test('list_windows is open to a person and an agent; focus_window only to an agent, with a plain id', async () => {
  assert.equal((await post('list_windows', {}, 'user')).status, 200);
  assert.equal((await post('list_windows', {}, 'enabled')).status, 200);
  assert.equal((await post('list_windows', {}, 'anonymous')).status, 401);
  assert.equal((await post('list_windows', {}, 'disabled')).json.code, 'computer_use_disabled');
  assert.equal((await post('focus_window', { id: '12:3' }, 'enabled')).status, 200);
  assert.equal((await post('focus_window', { id: '12:3' }, 'user')).status, 403);
  assert.equal((await post('focus_window', { id: '../etc' }, 'enabled')).json.code, 'computer_args_invalid');
  assert.equal((await post('focus_window', {}, 'enabled')).json.code, 'computer_args_invalid');
});

test('screenshot accepts a window id or "front" and refuses anything else', async () => {
  assert.equal((await post('screenshot', { windowId: 'front' }, 'enabled')).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'screenshot', args: { windowId: 'front' }, actor: 'agent' });
  assert.equal((await post('screenshot', { windowId: '12:3', maxWidth: 2048 }, 'enabled')).status, 200);
  for (const bad of [{ windowId: '../etc' }, { windowId: '' }, { windowId: 12 }, { windowId: 'x'.repeat(65) }]) {
    assert.equal((await post('screenshot', bad, 'enabled')).json.code, 'computer_args_invalid', JSON.stringify(bad));
  }
});

test('a11y_probe_app is a person\'s command: an agent\'s token and an anonymous caller are refused, the window id is validated', async () => {
  assert.equal((await post('a11y_probe_app', { windowId: '12:3' }, 'user')).status, 200);
  assert.equal((await post('a11y_probe_app', { windowId: '12:3' }, 'enabled')).json.code, 'computer_command_user_only');
  assert.equal((await post('a11y_probe_app', { windowId: '12:3' }, 'anonymous')).status, 401);
  assert.equal((await post('a11y_probe_app', { windowId: '../x' }, 'user')).json.code, 'computer_args_invalid');
  assert.equal((await post('a11y_probe_app', {}, 'user')).json.code, 'computer_args_invalid');
});

test('a11y_tree and a11y_action validate their arguments and are refused to anonymous callers and to people', async (t) => {
  allowActions(t, 'a11y_action');
  const before = calls.length;
  assert.equal((await post('a11y_tree', {}, 'anonymous')).status, 401);
  assert.equal((await post('a11y_tree', {}, 'user')).json.code, 'computer_mission_token_required');
  assert.equal((await post('a11y_action', { id: 'w#0', action: 'press' }, 'user')).status, 403);
  assert.equal((await post('a11y_tree', {}, 'disabled')).json.code, 'computer_use_disabled');
  for (const bad of [{ maxDepth: 16 }, { maxNodes: 0 }, { maxNodes: 1501 }, { windowId: 'a b' }, { query: 'x'.repeat(201) }, { extra: 1 }, { actor: 'human' }]) {
    assert.equal((await post('a11y_tree', bad)).json.code, 'computer_args_invalid', JSON.stringify(bad));
  }
  for (const bad of [{ id: 'nope', action: 'press' }, { id: '1:1#0', action: 'hover' }, { id: '1:1#0', action: 'set_value' },
    { id: '1:1#0', action: 'press', value: 'x' }, { id: '1:1#0', action: 'set_value', value: 'x'.repeat(2001) }, { id: '1:1#0', action: 'press', extra: 1 }]) {
    assert.equal((await post('a11y_action', bad)).json.code, 'computer_args_invalid', JSON.stringify(bad));
  }
  assert.equal(calls.length, before, 'nothing reached the desktop');
  const ok = await post('a11y_tree', { windowId: '10:1', maxDepth: 3, query: 'Nom' });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.at(-1), { command: 'a11y_tree', args: { windowId: '10:1', maxDepth: 3, query: 'Nom' }, actor: 'agent' });
  assert.equal((await post('a11y_action', { id: '10:1#0.2', action: 'set_value', value: '' })).status, 200);
  assert.equal(forwarded.at(-1)?.allowedApps.length, 0);
});

test('the journal keeps the length of a set value, never the value', async (t) => {
  allowActions(t, 'a11y_action');
  const secret = 'a11y-secret-value';
  await post('a11y_action', { id: '10:1#0.2', action: 'set_value', value: secret });
  desktop = 'echo';
  await post('a11y_action', { id: '10:1#0.2', action: 'set_value', value: secret });
  desktop = 'up';
  const res = await getJournal('computer-on', 'user');
  assert.equal(JSON.stringify(res.json).includes(secret), false);
  assert.deepEqual(res.json.entries[0].args, { id: '10:1#0.2', action: 'set_value', valueLength: secret.length });
  await post('a11y_action', { id: '10:1#0.1', action: 'press' });
  assert.deepEqual((await getJournal('computer-on', 'user')).json.entries[0].args, { id: '10:1#0.1', action: 'press' });
});

test('the desktop\'s accessibility refusals keep their own codes', async () => {
  const answers: Record<string, { status: number; code: string; error: string }> = {
    stale: { status: 409, code: 'a11y_element_stale', error: 'gone' },
    unsupported: { status: 422, code: 'a11y_action_unsupported', error: 'That element cannot do this. Possible actions: press, focus.' },
    unavailable: { status: 503, code: 'a11y_unavailable', error: 'The accessibility tree is unavailable on this machine (missing).' },
    tooLarge: { status: 504, code: 'a11y_tree_too_large', error: 'too large' },
  };
  let current = answers.stale!;
  const server = (await import('node:http')).createServer((_req, res) => {
    res.statusCode = current.status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: current.code, error: current.error }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    for (const [name, status, match] of [['stale', 409, /a11y_tree again/], ['unsupported', 422, /Possible actions: press, focus/], ['unavailable', 503, /setup card/], ['tooLarge', 504, /query.*windowId.*maxDepth/]] as const) {
      current = answers[name]!;
      await assert.rejects(callNativeComputer('a11y_action', {}, 'agent', { home }), (error: NativeComputerError) => {
        assert.equal(error.status, status);
        assert.equal(error.body.code, current.code);
        assert.match(error.body.error, match);
        return true;
      });
    }
  } finally { server.close(); }
});

test('"All applications" travels with an agent\'s commands with its exclusions, the defaults until a person edits them', async () => {
  const all = agentWith('computer-all', { computer_use: true, computer_use_all_apps: true, computer_use_mode: 'background' });
  const send = (token: string) => fetch(`${base}/a11y_tree`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}' });
  assert.equal((await send(all)).status, 200);
  assert.equal(everything.at(-1)?.allApps, true);
  assert.ok(everything.at(-1)?.excludedApps?.includes('KeePassXC'), 'the defaults travel while nobody edited the list');
  assert.equal(modes.at(-1), 'background', 'the default mode of the unlisted applications');
  const edited = agentWith('computer-all-edited', { computer_use: true, computer_use_all_apps: true, computer_use_excluded_apps: ['Slack', ' ', 'slack'] });
  await send(edited);
  assert.deepEqual(everything.at(-1), { allApps: true, excludedApps: ['Slack'] });
  await post('a11y_tree', {}, 'enabled');
  assert.equal(everything.at(-1), undefined, 'off: nothing about it is sent');
  const stray = agentWith('computer-all-stray', { computer_use: true, computer_use_all_apps: 'yes' });
  await send(stray);
  assert.equal(everything.at(-1), undefined, 'only true turns it on');
});

test('the provider sends the agent\'s name and "All applications" only for an agent, and an excluded application keeps its own refusal', async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = (await import('node:http')).createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    bodies.push(JSON.parse(raw) as Record<string, unknown>);
    res.statusCode = 403;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: 'computer_app_excluded', error: 'The foreground application is KeePassXC, which this agent\'s excluded applications name.' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    await assert.rejects(callNativeComputer('move', { x: 1, y: 1 }, 'agent', { home, allowedApps: [], agent: 'designer' }));
    await assert.rejects(callNativeComputer('status', {}, 'human', { home, agent: 'designer' }));
    assert.equal(bodies.at(-2)?.agent, 'designer');
    assert.equal('agent' in bodies.at(-1)!, false);
    await assert.rejects(callNativeComputer('click', { x: 1, y: 1 }, 'agent', { home, allowedApps: [], mode: 'background', allApps: true, excludedApps: ['KeePassXC'] }), (error: NativeComputerError) => {
      assert.equal(error.status, 403);
      assert.equal(error.body.code, 'computer_app_excluded');
      assert.match(error.body.error, /KeePassXC/);
      assert.match(error.body.error, /Do not work around it/);
      return true;
    });
    assert.equal(bodies.at(-1)?.allApps, true);
    assert.deepEqual(bodies.at(-1)?.excludedApps, ['KeePassXC']);
    await assert.rejects(callNativeComputer('click', { x: 1, y: 1 }, 'agent', { home, allowedApps: [], mode: 'foreground' }));
    assert.equal('allApps' in (bodies.at(-1) ?? {}), false, 'off: an older desktop reads the list alone');
    await assert.rejects(callNativeComputer('list_windows', {}, 'human', { home, allApps: true, excludedApps: [] }));
    assert.equal('allApps' in (bodies.at(-1) ?? {}), false, 'a person\'s command carries no scope');
  } finally { server.close(); }
});

test('a Timon page refusal from the desktop keeps its own code and never echoes the window title', async () => {
  const server = (await import('node:http')).createServer((_req, res) => {
    res.statusCode = 403;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: 'computer_timon_page', error: 'The window in front shows a Timon page (secret title).' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    await assert.rejects(callNativeComputer('click', { x: 1, y: 1 }, 'agent', { home, allowedApps: [{ app: 'chrome', mode: 'foreground' }] }), (error: NativeComputerError) => {
      assert.equal(error.status, 403);
      assert.equal(error.body.code, 'computer_timon_page');
      assert.match(error.body.error, /Timon page/);
      assert.match(error.body.error, /question tool/);
      assert.match(error.body.error, /never minimise Timon yourself/);
      assert.doesNotMatch(error.body.error, /secret title/);
      return true;
    });
  } finally { server.close(); }
});

test('a locked-screen refusal from the desktop keeps its code (409) and tells the agent to stop, never to unlock', async () => {
  const server = (await import('node:http')).createServer((_req, res) => {
    res.statusCode = 409;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: 'computer_screen_locked', error: 'The screen cannot be used right now.' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    await assert.rejects(callNativeComputer('screenshot', {}, 'agent', { home, allowedApps: [{ app: 'TextEdit', mode: 'foreground' }] }), (error: NativeComputerError) => {
      assert.equal(error.status, 409);
      assert.equal(error.body.code, 'computer_screen_locked');
      assert.match(error.body.error, /Stop now and tell the user/);
      assert.match(error.body.error, /Never try to unlock it/);
      assert.match(error.body.error, /type a password/);
      return true;
    });
  } finally { server.close(); }
});

test('open_app is an agent\'s command: validated, given a longer time limit, refused to people and anonymous callers', async () => {
  assert.equal((await post('open_app', { app: 'TextEdit' }, 'anonymous')).status, 401);
  assert.equal((await post('open_app', { app: 'TextEdit' }, 'user')).json.code, 'computer_mission_token_required');
  assert.equal((await post('open_app', { app: 'TextEdit' }, 'disabled')).json.code, 'computer_use_disabled');
  const before = calls.length;
  for (const body of [{}, { app: '' }, { app: '   ' }, { app: 'x'.repeat(1025) }, { app: 'Text\nEdit' }, { app: 'TextEdit', actor: 'human' }, { app: 5 }]) {
    assert.equal((await post('open_app', body)).json.code, 'computer_args_invalid', JSON.stringify(body));
  }
  assert.equal(calls.length, before, 'nothing invalid reaches the desktop');
  assert.equal((await post('open_app', { app: ' TextEdit ' })).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'open_app', args: { app: 'TextEdit' }, actor: 'agent', timeoutMs: 25_000 });
  assert.deepEqual(forwarded.at(-1), { allowedApps: [] }, 'judged by the desktop against the agent\'s own list');
});

test('the journal keeps the application opened, and only the bundle\'s name of a path', async () => {
  await post('open_app', { app: 'com.apple.TextEdit' });
  assert.deepEqual((await getJournal('computer-on', 'user')).json.entries[0].args, { app: 'com.apple.TextEdit' });
  await post('open_app', { app: '/Users/someone/Private Projects/Tool.app' });
  const entry = (await getJournal('computer-on', 'user')).json.entries[0];
  assert.equal(entry.command, 'open_app');
  assert.deepEqual(entry.args, { app: 'Tool.app', path: true });
  assert.doesNotMatch(JSON.stringify(entry), /someone|Private Projects/);
});

test('the desktop\'s open_app refusals keep codes of their own', async () => {
  const answers: Array<{ status: number; body: Record<string, unknown> }> = [];
  const server = (await import('node:http')).createServer((_req, res) => {
    const next = answers.shift()!;
    res.statusCode = next.status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(next.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  const open = () => callNativeComputer('open_app', { app: 'X' }, 'agent', { home, allowedApps: [] });
  const refusal = (code: string, status: number, pattern: RegExp) => (error: NativeComputerError) => {
    assert.equal(error.body.code, code);
    assert.equal(error.status, status);
    assert.match(error.body.error, pattern);
    return true;
  };
  try {
    answers.push({ status: 404, body: { ok: false, code: 'app_not_found', error: 'No application matches "X".' } });
    await assert.rejects(open(), refusal('computer_app_not_found', 404, /No application matches "X"/));
    answers.push({ status: 502, body: { ok: false, code: 'app_launch_failed', error: 'X could not be started (code 256).' } });
    await assert.rejects(open(), refusal('computer_app_launch_failed', 502, /\(code 256\)\. Do not try the shell, Spotlight or the Finder/));
    answers.push({ status: 501, body: { ok: false, code: 'open_app_unsupported', error: 'Opening an application is not available on Linux yet (Cua Driver is not running, and nothing else opens applications there). Ask the user to open it.' } });
    await assert.rejects(open(), refusal('computer_open_app_unsupported', 501, /not available on Linux yet \(Cua Driver is not running/));
    answers.push({ status: 501, body: { ok: false, code: 'open_app_unsupported' } });
    await assert.rejects(open(), refusal('computer_open_app_unsupported', 501, /not available on this system/));
    answers.push({ status: 403, body: { ok: false, code: 'computer_timon_page', error: 'Timon itself cannot be opened by an agent.' } });
    await assert.rejects(open(), refusal('computer_timon_page', 403, /^Timon itself cannot be opened by an agent/));
    answers.push({ status: 403, body: { ok: false, code: 'computer_background_only', error: 'Notes is allowed in the background only.' } });
    await assert.rejects(open(), refusal('computer_background_only', 403, /background/));
    // The free pointer: the application it names is kept for the card that proposes the Foreground mode.
    answers.push({ status: 422, body: { ok: false, code: 'computer_virtual_input_unsupported', error: 'TextEdit is set to "Foreground, free pointer", but it did not take a text. Ask the user to set this application to Foreground.', app: { name: 'TextEdit', bundle: 'com.apple.TextEdit', needs: 'foreground' } } });
    await assert.rejects(open(), (error: NativeComputerError) => refusal('computer_virtual_input_unsupported', 422, /Foreground.*Do not work around it/)(error)
      && error.refusedApp?.name === 'TextEdit' && error.refusedApp.needs === 'foreground');
    answers.push({ status: 403, body: { ok: false, code: 'computer_virtual_only', error: 'TextEdit is allowed with a free pointer only.' } });
    await assert.rejects(open(), refusal('computer_virtual_only', 403, /free pointer only.*focus_window/));
  } finally { server.close(); }
});

test('wait_for is an agent\'s command: each condition takes its own arguments, with a time limit that fits the wait', async () => {
  assert.equal((await post('wait_for', { condition: 'window', match: 'Save' }, 'anonymous')).status, 401);
  assert.equal((await post('wait_for', { condition: 'window', match: 'Save' }, 'user')).json.code, 'computer_mission_token_required');
  assert.equal((await post('wait_for', { condition: 'window', match: 'Save' }, 'disabled')).json.code, 'computer_use_disabled');
  const before = calls.length;
  for (const body of [
    {}, { condition: 'sleep' }, { condition: 'window' }, { condition: 'window', match: '' }, { condition: 'window', match: 'x', app: 'y' }, { condition: 'window', match: 'x', quietMs: 300 },
    { condition: 'foreground' }, { condition: 'foreground', app: 'Mail', gone: true }, { condition: 'element' }, { condition: 'element', query: 'x', match: 'y' },
    { condition: 'stable', query: 'x' }, { condition: 'stable', quietMs: 10 }, { condition: 'window', match: 'x', timeoutMs: 15_001 }, { condition: 'window', match: 'x', timeoutMs: 1.5 },
    { condition: 'window', match: 'x', actor: 'human' }, { condition: 'element', query: 'x', windowId: '../x' },
  ]) {
    assert.equal((await post('wait_for', body)).json.code, 'computer_args_invalid', JSON.stringify(body));
  }
  assert.equal(calls.length, before, 'nothing invalid reaches the desktop');
  for (const body of [
    { condition: 'window', match: ' Save ', gone: true, timeoutMs: 15_000 }, { condition: 'foreground', app: 'Mail' }, { condition: 'element', query: 'Save', windowId: '1:2' },
    { condition: 'stable', quietMs: 800, windowId: 'front', timeoutMs: 0 }, { condition: 'stable' },
  ]) {
    assert.equal((await post('wait_for', body)).status, 200, JSON.stringify(body));
    const sent = calls.at(-1)!;
    assert.equal(sent.command, 'wait_for');
    assert.equal(sent.actor, 'agent');
    assert.equal(sent.timeoutMs, 25_000, 'longer than the 15 s the wait itself may take');
  }
  assert.deepEqual(calls.at(-5)!.args, { condition: 'window', match: 'Save', gone: true, timeoutMs: 15_000 });
  assert.deepEqual(forwarded.at(-1), { allowedApps: [] }, 'judged by the desktop against the agent\'s own list');
});

test('the journal keeps the command, its condition and how long it waited', async () => {
  await post('wait_for', { condition: 'element', query: 'Save', windowId: '1:2', timeoutMs: 3000 });
  const entry = (await getJournal('computer-on', 'user')).json.entries[0];
  assert.equal(entry.command, 'wait_for');
  assert.deepEqual(entry.args, { condition: 'element', query: 'Save', windowId: '1:2', timeoutMs: 3000 });
  assert.equal(typeof entry.duration_ms, 'number');
});

test('click by number: marks on a capture, a mark instead of x and y, never both, and nothing invalid reaches the desktop', async (t) => {
  allowActions(t, 'click', 'double_click', 'a11y_action');
  const before = calls.length;
  for (const [command, body] of [
    ['screenshot', { marks: 'yes' }], ['screenshot', { maxMarks: 10 }], ['screenshot', { marks: true, maxMarks: 0 }], ['screenshot', { marks: true, maxMarks: 201 }],
    ['click', {}], ['click', { mark: 0 }], ['click', { mark: 1.5 }], ['click', { mark: 1, x: 2, y: 3 }], ['click', { mark: 1, x: 2 }], ['move', { x: 1 }],
    ['scroll', { mark: 2 }], ['a11y_action', { action: 'press' }], ['a11y_action', { mark: 1, id: '1:2#0', action: 'press' }],
  ] as const) assert.equal((await post(command, body)).json.code, 'computer_args_invalid', `${command} ${JSON.stringify(body)}`);
  assert.equal(calls.length, before);
  assert.equal((await post('screenshot', { marks: true, maxMarks: 30, windowId: 'front' })).status, 200);
  assert.deepEqual(calls.at(-1)?.args, { marks: true, maxMarks: 30, windowId: 'front' });
  for (const [command, body] of [['click', { mark: 3, button: 'right' }], ['double_click', { mark: 3 }], ['move', { mark: 3 }], ['scroll', { mark: 3, deltaY: 2 }], ['a11y_action', { mark: 3, action: 'press' }]] as const) {
    assert.equal((await post(command, body)).status, 200, command);
    assert.deepEqual(calls.at(-1)?.args, body, command);
  }
  // A value written by number is journaled by its length only, as by id.
  assert.deepEqual(journalArgs('a11y_action', { mark: 3, action: 'set_value', value: 'secret' }), { mark: 3, action: 'set_value', valueLength: 6 });
});

test('a stale mark from the desktop keeps a code of its own (409) and tells the agent to take a new annotated capture', async () => {
  const server = (await import('node:http')).createServer((_req, res) => {
    res.statusCode = 409;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, code: 'mark_stale', error: 'No annotated capture is current.' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { mkdtempSync, mkdirSync: mk, writeFileSync: write } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'computer-home-'));
  mk(join(home, 'computer-native'));
  write(join(home, 'computer-native', 'provider.json'), JSON.stringify({ version: 1, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'x'.repeat(40), pid: 1 }));
  try {
    await assert.rejects(callNativeComputer('click', { mark: 4 }, 'agent', { home, allowedApps: [{ app: 'TextEdit', mode: 'foreground' }] }), (error: NativeComputerError) => {
      assert.equal(error.status, 409);
      assert.equal(error.body.code, 'computer_mark_stale');
      assert.match(error.body.error, /marks: true/);
      return true;
    });
  } finally { server.close(); }
});

test('the cursor settings are a person\'s: an agent and an anonymous caller are refused, bad values are not forwarded', async () => {
  const body = { style: 'signature_arc', virtualDisplay: true };
  assert.equal((await post('cursor_settings', body, 'enabled')).json.code, 'computer_command_user_only');
  assert.equal((await post('cursor_settings', body, 'anonymous')).status, 401);
  assert.equal((await post('cursor_settings', body, 'daemon')).status, 403);
  const before = calls.length;
  assert.equal((await post('cursor_settings', { style: 'wild' }, 'user')).json.code, 'computer_args_invalid');
  assert.equal((await post('cursor_settings', { displayWidth: 10 }, 'user')).json.code, 'computer_args_invalid');
  assert.equal(calls.length, before);
  assert.equal((await post('cursor_settings', body, 'user')).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'cursor_settings', args: body, actor: 'human' });
});

test('rules use normalized shortcuts, match in order, and refuse ambiguous keys', () => {
  for (const keys of ['Control+A', 'Control+S', 'Command+V', 'Right', 'Space', 'Shift+A']) {
    assert.equal(computerActionDecision('key', { keys }, []), 'confirm', keys);
  }
  assert.equal(computerActionDecision('key', { keys: 'Shift+Tab' }, []), 'allow');
  assert.equal(computerActionDecision('key', { keys: 'alt+f4' }, []), 'confirm');
  assert.equal(computerActionDecision('key', { keys: 'meta+alt+delete' }, []), 'deny');
  assert.equal(computerActionDecision('key', { keys: 'ctrl+key missing' }, []), 'deny');
  assert.equal(computerActionDecision('key', { keys: 'Control+A' }, [{ command: 'key', shortcut: 'missing key', decision: 'deny' }]), 'deny');
  assert.equal(computerActionDecision('key', { keys: 'Shift+Command+Del' }, [
    { command: 'key', shortcut: 'cmd+shift+delete', decision: 'deny' },
    { command: 'key', decision: 'allow' },
  ]), 'deny');
  assert.equal(computerActionDecision('a11y_action', { action: 'set_value' }, [{ command: 'a11y_action', action: 'press', decision: 'allow' }]), 'deny');
});

test('Space requires a person in an autonomous mission unless an exact rule allows it', async (t) => {
  const before = calls.length;
  assert.equal((await post('key', { keys: 'Space' }, 'autonomous')).json.code, 'computer_action_confirmation_required');
  for (const text of [' ', 'text\n']) {
    assert.equal((await post('type', { text }, 'autonomous')).json.code, 'computer_action_confirmation_required');
  }
  assert.equal(calls.length, before, 'an unattended call never reaches even the target lookup');
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'key', shortcut: 'space', decision: 'allow' }] } });
  t.after(() => setConfig(original));
  assert.equal((await post('key', { keys: 'Space' }, 'autonomous')).status, 200);
  assert.deepEqual(calls.at(-1), { command: 'key', args: { keys: 'Space' }, actor: 'agent' });
  assert.equal((await post('key', { keys: 'Enter' }, 'autonomous')).json.code, 'computer_action_confirmation_required');
});

test('ambiguous mutations are refused before local or remote dispatch without an explicit rule', async () => {
  const before = calls.length;
  const remoteToken = agentWith('computer-remote-rules', { computer_use: true, computer_use_machine: 'shared-host' });
  const mutations = [
    ['click', { x: 1, y: 2 }],
    ['double_click', { mark: 1 }],
    ['drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 }],
    ['a11y_action', { id: '1:2#0', action: 'press' }],
    ['a11y_action', { id: '1:2#0', action: 'set_value', value: 'sample' }],
    ['a11y_action', { mark: 1, action: 'select' }],
  ] as const;
  for (const token of [enabledToken, remoteToken]) {
    for (const [command, args] of mutations) {
      const res = await fetch(`${base}/${command}`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(args),
      });
      assert.equal(res.status, 403, command);
      assert.equal((await res.json() as { code: string }).code, 'computer_action_denied', command);
    }
  }
  assert.equal(calls.length, before);
});

test('an explicit rule can allow a mutation while a different action on the same element is refused', async (t) => {
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'a11y_action', action: 'press', decision: 'allow' }] } });
  t.after(() => setConfig(original));
  const before = calls.length;
  assert.equal((await post('a11y_action', { id: '1:2#0', action: 'press' })).status, 200);
  assert.equal((await post('a11y_action', { id: '1:2#0', action: 'set_value', value: 'sample' })).json.code, 'computer_action_denied');
  assert.equal(calls.length, before + 1);
});

test('a configured action denial is returned and journaled before forwarding', async () => {
  const before = calls.length;
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'type', decision: 'deny' }] } });
  try {
    assert.equal((await post('type', { text: 'private' })).json.code, 'computer_action_denied');
    assert.equal((await post('key', { keys: 'ctrl+alt+delete' })).json.code, 'computer_action_denied');
    assert.equal(calls.length, before);
    const journal = dbApi.listComputerJournal('computer-on', 10);
    assert.ok(journal.some((entry) => entry.command === 'type' && entry.result === 'computer_action_denied'));
  } finally { setConfig(original); }
});

test('a guarded command goes through only after a fresh confirmation', async () => {
  const before = calls.length;
  for (const behavior of ['allow', 'deny'] as const) {
    const response = post('key', { keys: 'Delete' });
    let card = listPending().find((entry) => entry.tool_name === 'computer_key');
    for (let attempt = 0; !card && attempt < 50; attempt++) {
      await delay(10);
      card = listPending().find((entry) => entry.tool_name === 'computer_key');
    }
    assert.ok(card);
    assert.deepEqual(card.input, { machine: (await import('node:os')).hostname(), application: 'TextEdit', window: 'Draft', windowId: '44:2', keys: 'Delete' });
    assert.equal(card.scopes, undefined);
    assert.equal(calls.length, before + (behavior === 'allow' ? 1 : 3));
    assert.deepEqual(calls.at(-1), { command: 'prepare_action', args: { command: 'key', args: { keys: 'Delete' } }, actor: 'agent' });
    assert.equal(resolvePermission(card.id, { behavior: 'allow' }), false);
    assert.equal(resolvePermission(card.id, behavior === 'allow' ? { behavior } : { behavior, message: 'Declined.' }, 'unknown', { kind: 'user', id: alice.id }), true);
    assert.equal((await response).status, behavior === 'allow' ? 200 : 403);
  }
  assert.equal(calls.length, before + 3);
  assert.deepEqual(calls[before + 1], { command: 'confirmed_action', args: { command: 'key', args: { keys: 'Delete' }, approval }, actor: 'agent' });
});

test('a disconnected confirmation cannot be approved or answered late', async () => {
  const before = calls.length;
  const controller = new AbortController();
  const response = post('key', { keys: 'Delete' }, 'enabled', controller.signal);
  const aborted = assert.rejects(response, { name: 'AbortError' });
  let card = listPending().find((entry) => entry.tool_name === 'computer_key');
  for (let attempt = 0; !card && attempt < 50; attempt++) {
    await delay(10);
    card = listPending().find((entry) => entry.tool_name === 'computer_key');
  }
  assert.ok(card);
  controller.abort();
  await aborted;
  for (let attempt = 0; listPending(card.mission_id).length && attempt < 50; attempt++) await delay(10);
  assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id }), false);
  assert.equal(dbApi.findUnsettledPermission(card.mission_id, card.id), null);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1)?.command, 'prepare_action');
});

// ── Timon in front of the window an agent needs ──────────────────────────────────

/** The card `computer_minimize_timon` raised, once it is open. */
async function minimizeCard() {
  let card = listPending().find((entry) => entry.tool_name === 'computer_minimize_timon');
  for (let attempt = 0; !card && attempt < 100; attempt++) {
    await delay(10);
    card = listPending().find((entry) => entry.tool_name === 'computer_minimize_timon');
  }
  assert.ok(card, 'the card is open');
  return card;
}

test('a Timon page in front: the agent is told to ask the person, with the three answers, and never to minimise alone', async () => {
  desktop = 'timon';
  try {
    const { status, json } = await post('move', { x: 1, y: 2 });
    assert.equal(status, 403);
    assert.equal(json.code, 'computer_timon_page');
    for (const words of [/question tool/, /Keep control, work in another window/, /Minimise Timon and take over/, /"Cancel"/, /never minimise Timon yourself/, /computer_minimize_timon/, /30 seconds/]) {
      assert.match(json.error, words);
    }
  } finally { desktop = 'up'; }
});

test('a Timon page in front of a mission nobody watches: a plain refusal, no question to ask', async () => {
  const unattended = agentWith('computer-routine', { computer_use: true }, 'routine');
  desktop = 'timon';
  try {
    const { status, json } = await post('move', { x: 1, y: 2 }, { token: unattended });
    assert.equal(status, 403);
    assert.equal(json.code, 'computer_timon_page');
    assert.match(json.error, /Nobody is watching this conversation/);
    assert.match(json.error, /another window/);
    assert.match(json.error, /give up this step/);
    assert.doesNotMatch(json.error, /question tool/);
    assert.doesNotMatch(json.error, /computer_minimize_timon/);
  } finally { desktop = 'up'; }
});

test('Timon is minimised only after a signed-in person\'s fresh yes on its card', async () => {
  const before = calls.length;
  for (const behavior of ['allow', 'deny'] as const) {
    const response = post('minimize_timon');
    const card = await minimizeCard();
    assert.deepEqual(card.input, {});
    assert.equal(card.scopes, undefined, 'no remembered approval is offered');
    assert.equal(calls.length, before + (behavior === 'allow' ? 0 : 1), 'nothing reached the desktop while the card is open');
    // Neither an agent, nor a device, nor the daemon answers it: only a signed-in person.
    assert.equal(resolvePermission(card.id, { behavior: 'allow' }), false);
    assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'plugin', id: 'some-plugin' }), false);
    assert.equal(resolvePermission(card.id, behavior === 'allow' ? { behavior } : { behavior, message: 'Declined.' }, 'unknown', { kind: 'user', id: alice.id }), true);
    const { status, json } = await response;
    if (behavior === 'allow') {
      assert.equal(status, 200);
      assert.equal(json.result.minimized, 1);
      assert.match(json.result.note, /try your action again/);
      assert.deepEqual(calls.at(-1), { command: 'minimize_timon', args: {}, actor: 'agent' });
    } else {
      assert.equal(status, 403);
      assert.equal(json.code, 'computer_timon_minimize_declined');
    }
  }
  assert.equal(calls.length, before + 1, 'one minimising, for the one yes');
  // Each call asks again: the yes was for that call only.
  const again = post('minimize_timon');
  const card = await minimizeCard();
  assert.equal(resolvePermission(card.id, { behavior: 'deny', message: 'No.' }, 'unknown', { kind: 'user', id: alice.id }), true);
  assert.equal((await again).json.code, 'computer_timon_minimize_declined');
  assert.equal(calls.length, before + 1);
});

test('a minimising whose call went away cannot be approved afterwards', async () => {
  const before = calls.length;
  const controller = new AbortController();
  const response = post('minimize_timon', {}, 'enabled', controller.signal);
  const aborted = assert.rejects(response, { name: 'AbortError' });
  const card = await minimizeCard();
  controller.abort();
  await aborted;
  for (let attempt = 0; listPending(card.mission_id).length && attempt < 100; attempt++) await delay(10);
  assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id }), false);
  assert.equal(dbApi.findUnsettledPermission(card.mission_id, card.id), null, 'not answerable late either');
  assert.equal(calls.length, before);
});

test('minimising Timon goes through the action rules: a deny rule refuses it before any card, any other decision keeps the card', async (t) => {
  assert.equal(computerActionDecision('minimize_timon', {}, []), 'confirm', 'no rule: its own card is the confirmation');
  assert.equal(computerActionDecision('minimize_timon', {}, [{ command: 'minimize_timon', decision: 'deny' }]), 'deny');
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'minimize_timon', decision: 'deny' }] } });
  t.after(() => setConfig(original));
  const before = calls.length;
  const { status, json } = await post('minimize_timon');
  assert.equal(status, 403);
  assert.equal(json.code, 'computer_action_denied');
  assert.equal(listPending().some((entry) => entry.tool_name === 'computer_minimize_timon'), false, 'no card for a refused action');
  assert.equal(calls.length, before);

  // A rule set to deny while the card is open wins over the person's yes.
  setConfig({ ...original, computerUse: { actionRules: [] } });
  const response = post('minimize_timon');
  const card = await minimizeCard();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'minimize_timon', decision: 'deny' }] } });
  assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id }), true);
  assert.equal((await response).json.code, 'computer_action_denied');
  assert.equal(calls.length, before, 'nothing reached the desktop');
});

test('minimising Timon is refused in a mission nobody watches, to a person, the daemon, an anonymous caller and a token without a mission', async () => {
  const before = calls.length;
  const unattended = agentWith('computer-routine-min', { computer_use: true }, 'routine');
  const { status, json } = await post('minimize_timon', {}, { token: unattended });
  assert.equal(status, 403);
  assert.equal(json.code, 'computer_timon_minimize_unattended');
  assert.match(json.error, /another window/);
  assert.equal(listPending().some((entry) => entry.tool_name === 'computer_minimize_timon'), false, 'no card where nobody can answer');
  assert.equal((await post('minimize_timon', {}, 'user')).json.code, 'computer_mission_token_required');
  assert.equal((await post('minimize_timon', {}, 'daemon')).json.code, 'computer_mission_token_required');
  assert.equal((await post('minimize_timon', {}, 'anonymous')).status, 401);
  assert.equal((await post('minimize_timon', {}, 'disabled')).json.code, 'computer_use_disabled');
  assert.equal((await post('minimize_timon', { force: true })).json.code, 'computer_args_invalid');
  assert.equal(calls.length, before);
});

test('minimising Timon is refused to a token whose account does not read the mission, before and while the card is open', async () => {
  const bob = createTestAccount(dbApi, { email: 'computer-bob@example.test', name: 'Bob', passwordHash: 'unused' });
  const before = calls.length;
  // A mission that changed hands: its token still speaks for Alice, who no longer reads it.
  const foreign = agentMission('computer-foreign', { computer_use: true });
  dbApi.setMissionOwner(foreign.mission, bob.id);
  const { status, json } = await post('minimize_timon', {}, { token: foreign.token });
  assert.equal(status, 403);
  assert.equal(json.code, 'computer_use_disabled');
  assert.equal(listPending().some((entry) => entry.tool_name === 'computer_minimize_timon'), false, 'no card for a mission the caller does not read');

  // The mission changes hands while the card is open: even a yes does not minimise.
  const moving = agentWith('computer-moving', { computer_use: true });
  const response = post('minimize_timon', {}, { token: moving });
  const card = await minimizeCard();
  dbApi.setMissionOwner(card.mission_id, bob.id);
  assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id }), true);
  assert.equal((await response).json.code, 'computer_timon_minimize_declined');
  assert.equal(calls.length, before, 'nothing reached the desktop');
});

test('Timon comes back when the turn that minimised it ends, and a Timon page stays refused afterwards', async () => {
  const response = post('minimize_timon');
  const card = await minimizeCard();
  resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id });
  assert.equal((await response).status, 200);
  desktop = 'timon';
  try {
    // The rule does not relax after a yes: the desktop still refuses a pointer action on a window showing Timon.
    assert.equal((await post('move', { x: 1, y: 2 })).json.code, 'computer_timon_page');
    const before = calls.length;
    bus.publish({ kind: 'turn_complete', missionId: card.mission_id, outcome: 'completed' });
    for (let attempt = 0; calls.length === before && attempt < 100; attempt++) await delay(10);
    assert.deepEqual(calls.at(-1), { command: 'restore_timon', args: {}, actor: 'agent' });
    bus.publish({ kind: 'turn_complete', missionId: card.mission_id, outcome: 'completed' });
    await delay(30);
    assert.equal(calls.length, before + 1, 'put back once');
    assert.equal((await post('move', { x: 1, y: 2 })).json.code, 'computer_timon_page');
  } finally { desktop = 'up'; }
});
