/**
 * The agent side of remote computer use: the host channel (device token only), the registry,
 * the agent's `computer_use_machine` routing and its journal. Witness server on 127.0.0.1:0.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../../db.js';
import { config, setConfig } from '../../config/load.js';
import { agentConfig, agentDir } from '../../paths.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { issuePairingCode, redeemPairingCode } from '../../users/devices.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { listPending, resolvePermission } from '../../permissions.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerComputerRoutes } from './routes.js';
import { getHost, resetHostsForTests, setHostTimingForTests } from './hosts.js';

const alice = createTestAccount(dbApi, { email: 'hosts-alice@example.test', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'hosts-bob@example.test', name: 'Bob', passwordHash: 'unused' });
const cookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(cookie), userId: alice.id, expiresAt: Date.now() + 60_000 });

function pair(userId: string, name: string): { id: string; token: string } {
  const { code } = issuePairingCode(userId);
  const out = redeemPairingCode({ code, name, ip: null, userAgent: null });
  assert.equal(out.kind, 'ok');
  if (out.kind !== 'ok') throw new Error('pairing failed');
  return { id: out.device.id, token: out.token };
}
const mac = pair(alice.id, 'Alice Mac');
const bobMac = pair(bob.id, 'Bob Mac');

function agentWith(name: string, config: object): string {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify(config));
  const mission = randomUUID();
  dbApi.createMission(mission, name, 'test', undefined, alice.id);
  return issueMissionApiToken(mission);
}
const remoteToken = agentWith('remote-agent', {
  computer_use: true, computer_use_machine: mac.id, computer_use_mode: 'background',
  computer_use_apps: ['Notes', { app: 'Discord', mode: 'foreground' }],
});
const ghostToken = agentWith('ghost-agent', { computer_use: true, computer_use_machine: 'no-such-device', computer_use_apps: ['Notes'] });
const localToken = agentWith('local-agent', { computer_use: true, computer_use_apps: ['Notes'] });

const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'hosts-test-daemon' }));
app.use(express.json());
registerComputerRoutes(app, { call: async () => { throw new Error('the local provider must not be reached'); } });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => { server.close(); resetHostsForTests(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer`;

type Who = 'mac' | 'bobMac' | 'user' | 'remote' | 'ghost' | 'local' | 'daemon' | 'anonymous';
async function call(method: string, path: string, who: Who, body?: object) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'mac') headers.authorization = `Bearer ${mac.token}`;
  if (who === 'bobMac') headers.authorization = `Bearer ${bobMac.token}`;
  if (who === 'user') headers.cookie = `${SESSION_COOKIE}=${cookie}`;
  if (who === 'remote') headers.authorization = `Bearer ${remoteToken}`;
  if (who === 'ghost') headers.authorization = `Bearer ${ghostToken}`;
  if (who === 'local') headers.authorization = `Bearer ${localToken}`;
  if (who === 'daemon') headers.authorization = 'Bearer hosts-test-daemon';
  const res = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as any : null };
}
const hello = (who: Who = 'mac', name = 'Alice Mac') => call('POST', '/hosts/hello', who, { name, platform: 'darwin', status: { available: true, checks: [], stopped: false } });

test('the host channel refuses everyone but a paired device: 401 anonymous, 403 session, mission and daemon token', async () => {
  const calls: [string, string, object?][] = [
    ['POST', '/hosts/hello', { name: 'x', platform: 'darwin', status: {} }],
    ['GET', '/hosts/next?wait=0'],
    ['POST', '/hosts/result', { id: randomUUID(), ok: true, result: {} }],
  ];
  for (const [method, path, body] of calls) {
    assert.equal((await call(method, path, 'anonymous', body)).status, 401, `${path} anonymous`);
    for (const who of ['user', 'remote', 'daemon'] as Who[]) {
      const res = await call(method, path, who, body);
      assert.equal(res.status, 403, `${path} ${who}`);
      assert.equal(res.json.code, 'computer_host_device_required');
    }
  }
  assert.equal((await call('GET', '/hosts', 'user')).json.hosts.length, 0, 'nothing was registered by the refused calls');
});

test('hello validates its body and registers the host; the list is for people and shows only their own hosts', async () => {
  assert.equal((await call('POST', '/hosts/hello', 'mac', { name: '', platform: 'darwin', status: {} })).status, 400);
  assert.equal((await call('POST', '/hosts/hello', 'mac', { name: 'x', platform: 'darwin', status: {}, extra: 1 })).status, 400);
  assert.equal((await hello()).status, 200);
  await hello('bobMac', 'Bob Mac');
  const list = await call('GET', '/hosts', 'user');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.hosts.map((h: any) => [h.id, h.name, h.platform, h.online]), [[mac.id, 'Alice Mac', 'darwin', true]]);
  assert.equal(list.json.thisMachine, (await import('node:os')).hostname());
  assert.equal((await call('GET', '/hosts', 'anonymous')).status, 401);
  assert.equal((await call('GET', '/hosts', 'remote')).status, 403);
  assert.equal((await call('GET', '/hosts', 'daemon')).status, 403);
});

test('a host that stays silent goes offline', async () => {
  setHostTimingForTests({ offlineMs: 30 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal((await call('GET', '/hosts', 'user')).json.hosts[0].online, false);
  setHostTimingForTests({ offlineMs: 45_000 });
  await hello();
  assert.equal((await call('GET', '/hosts', 'user')).json.hosts[0].online, true);
});

test('next answers 204 when nothing arrives', async () => {
  assert.equal((await call('GET', '/hosts/next?wait=0', 'mac')).status, 204);
});

test('a remote click reaches the host queue only with an explicit rule', async (t) => {
  await hello();
  const denied = await call('POST', '/click', 'remote', { x: 3, y: 4 });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.code, 'computer_action_denied');
  assert.equal((await call('GET', '/hosts/next?wait=0', 'mac')).status, 204);
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'click', decision: 'allow' }] } });
  t.after(() => setConfig(original));
  const poll = call('GET', '/hosts/next?wait=5', 'mac');
  const sent = call('POST', '/click', 'remote', { x: 3, y: 4 });
  const next = await poll;
  assert.equal(next.status, 200);
  const { id: commandId, ...rest } = next.json;
  assert.ok(commandId);
  assert.deepEqual(rest, {
    agent: 'remote-agent', missionId: next.json.missionId, command: 'click', args: { x: 3, y: 4 },
    allowedApps: [{ app: 'Notes', mode: 'background' }, { app: 'Discord', mode: 'foreground' }], mode: 'background',
  });
  assert.deepEqual((await call('POST', '/hosts/result', 'mac', { id: next.json.id, ok: true, result: { clicked: true } })).json, { ok: true });
  const done = await sent;
  assert.equal(done.status, 200);
  assert.deepEqual(done.json, { ok: true, result: { clicked: true } });
  // Answered once only; someone else's device cannot answer it either.
  assert.equal((await call('POST', '/hosts/result', 'mac', { id: next.json.id, ok: true, result: {} })).status, 404);
  assert.equal((await call('POST', '/hosts/result', 'bobMac', { id: next.json.id, ok: true, result: {} })).status, 404);
  assert.equal((await call('POST', '/hosts/result', 'mac', { id: randomUUID(), ok: true, result: {} })).status, 404);
});

test('commands go one at a time, in order', async (t) => {
  const original = config();
  setConfig({ ...original, computerUse: { actionRules: [{ command: 'key', decision: 'allow' }] } });
  t.after(() => setConfig(original));
  const first = call('POST', '/key', 'remote', { keys: 'a' });
  const second = call('POST', '/key', 'remote', { keys: 'b' });
  const one = await call('GET', '/hosts/next?wait=5', 'mac');
  assert.equal(one.json.args.keys, 'a');
  // The second one is held back until the first is answered.
  assert.equal((await call('GET', '/hosts/next?wait=0', 'mac')).status, 204);
  await call('POST', '/hosts/result', 'mac', { id: one.json.id, ok: true, result: 1 });
  const two = await call('GET', '/hosts/next?wait=5', 'mac');
  assert.equal(two.json.args.keys, 'b');
  await call('POST', '/hosts/result', 'mac', { id: two.json.id, ok: true, result: 2 });
  assert.deepEqual([(await first).json.result, (await second).json.result], [1, 2]);
});

test('a remote confirmation presents the host window and returns a stale-target refusal from that host', async () => {
  const args = { keys: 'Space' };
  const approval = randomUUID();
  const poll = call('GET', '/hosts/next?wait=5', 'mac');
  const sent = call('POST', '/key', 'remote', args);
  const next = await poll;
  assert.equal(next.json.command, 'prepare_action');
  assert.deepEqual(next.json.args, { command: 'key', args });
  await call('POST', '/hosts/result', 'mac', { id: next.json.id, ok: true, result: { approval, application: 'Notes', window: 'Draft', windowId: '22:3' } });

  let card = listPending().find((entry) => entry.tool_name === 'computer_key');
  for (let attempt = 0; !card && attempt < 50; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    card = listPending().find((entry) => entry.tool_name === 'computer_key');
  }
  assert.ok(card);
  assert.deepEqual(card.input, { machine: 'Alice Mac', application: 'Notes', window: 'Draft', windowId: '22:3', keys: 'Space' });
  assert.equal((await call('GET', '/hosts/next?wait=0', 'mac')).status, 204);
  assert.equal(resolvePermission(card.id, { behavior: 'allow' }, 'unknown', { kind: 'user', id: alice.id }), true);
  const confirmed = await call('GET', '/hosts/next?wait=5', 'mac');
  assert.equal(confirmed.json.command, 'confirmed_action');
  assert.deepEqual(confirmed.json.args, { command: 'key', args, approval });
  await call('POST', '/hosts/result', 'mac', {
    id: confirmed.json.id, ok: false, status: 409, code: 'computer_action_target_changed', message: 'The target changed.',
  });
  const refused = await sent;
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, 'computer_action_target_changed');
});

test('the host\'s refusal is relayed with its status and code, and the typed text is scrubbed', async () => {
  const sent = call('POST', '/type', 'remote', { text: 'hunter2-secret' });
  const next = await call('GET', '/hosts/next?wait=5', 'mac');
  await call('POST', '/hosts/result', 'mac', { id: next.json.id, ok: false, status: 403, code: 'computer_remote_not_allowed', message: 'driver said hunter2-secret' });
  const res = await sent;
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'computer_remote_not_allowed');
  assert.doesNotMatch(JSON.stringify(res.json), /hunter2-secret/);
  assert.equal((await call('POST', '/hosts/result', 'mac', { id: randomUUID(), ok: false, status: 200, code: 'x', message: 'm' })).status, 400, 'a status outside 4xx/5xx is refused');
  assert.equal((await call('POST', '/hosts/result', 'mac', { id: randomUUID(), ok: false, status: 400, code: 'Not Snake', message: 'm' })).status, 400);
});

test('a refusal that carries params (the agent and the machine) reaches the agent instead of timing out', async () => {
  const sent = call('POST', '/type', 'remote', { text: 'x' });
  const next = await call('GET', '/hosts/next?wait=5', 'mac');
  const posted = await call('POST', '/hosts/result', 'mac', {
    id: next.json.id, ok: false, status: 403, code: 'computer_remote_not_allowed', message: 'not allowed', params: { agent: 'a', machine: 'm' },
  });
  assert.equal(posted.status, 200);
  const res = await sent;
  assert.equal(res.status, 403);
  assert.deepEqual(res.json.params, { agent: 'a', machine: 'm' });
  assert.equal((await call('POST', '/hosts/result', 'mac', { id: randomUUID(), ok: false, status: 403, code: 'x', message: 'm', params: { nested: { no: 1 } } })).status, 400, 'params stay flat');
});

test('an unanswered command ends in 504 computer_host_timeout', async () => {
  setHostTimingForTests({ commandTimeoutMs: 80 });
  try {
    const res = await call('POST', '/screenshot', 'remote', {});
    assert.equal(res.status, 504);
    assert.equal(res.json.code, 'computer_host_timeout');
    // Expired: it is no longer anyone's to answer, and the host is free for the next one.
    assert.equal((await call('GET', '/hosts/next?wait=0', 'mac')).status, 204);
  } finally { setHostTimingForTests({ commandTimeoutMs: 35_000 }); }
});

test('an unknown or offline host answers 503 computer_host_offline and names the machine', async () => {
  const ghost = await call('POST', '/status', 'ghost', {});
  assert.equal(ghost.status, 503);
  assert.equal(ghost.json.code, 'computer_host_offline');
  assert.match(ghost.json.error, /no-such-device is not connected: open Timon on it and turn on sharing with this machine\./);
  setHostTimingForTests({ offlineMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  try {
    const res = await call('POST', '/status', 'remote', {});
    assert.equal(res.status, 503);
    assert.match(res.json.error, /The computer Alice Mac is not connected/);
  } finally { setHostTimingForTests({ offlineMs: 45_000 }); await hello(); }
});

test('wait stays local, and people\'s commands never go to a host', async () => {
  assert.equal((await call('POST', '/wait', 'remote', { ms: 0 })).status, 200);
  const res = await call('POST', '/stop', 'remote', {});
  assert.equal(res.status, 403);
});

test('a local agent whose desktop is absent is told where it runs and how to aim elsewhere', async () => {
  // The real provider, with no provider file in the test home.
  const realApp = express();
  realApp.use(createDaemonAuthMiddleware({ required: true, token: 'hosts-test-daemon' }));
  realApp.use(express.json());
  registerComputerRoutes(realApp);
  const realServer = realApp.listen(0, '127.0.0.1');
  await once(realServer, 'listening');
  try {
    const res = await fetch(`http://127.0.0.1:${(realServer.address() as AddressInfo).port}/api/computer/status`, {
      method: 'POST', headers: { authorization: `Bearer ${localToken}`, 'content-type': 'application/json' }, body: '{}',
    });
    const json = await res.json() as { code: string; error: string };
    assert.equal(res.status, 503);
    assert.equal(json.code, 'computer_unavailable');
    assert.match(json.error, /This agent runs on .+, which has no Timon screen\./);
    // The one host known to this person is named, with the two settings and the way to ask the user.
    assert.match(json.error, /Computers that already share with this machine: Alice Mac \((online|offline)\)\./);
    assert.match(json.error, /turn on sharing with .+ in the Machines settings/);
    assert.match(json.error, /target machine in the agent's settings/);
    assert.match(json.error, /computer_use_propose/);
    assert.match(json.error, /Do not try to install a daemon on another computer\./);
  } finally { realServer.close(); }
});

test('the agent-side journal names the target machine and never the typed text', async () => {
  const sent = call('POST', '/type', 'remote', { text: 'journal-secret' });
  const next = await call('GET', '/hosts/next?wait=5', 'mac');
  await call('POST', '/hosts/result', 'mac', { id: next.json.id, ok: true, result: {} });
  await sent;
  const entry = dbApi.listComputerJournal('remote-agent', 50).find((row) => row.command === 'type');
  assert.ok(entry);
  assert.deepEqual(entry.args, { length: 14, machine: 'Alice Mac' });
  assert.doesNotMatch(JSON.stringify(entry), /journal-secret/);
});

test('a host announces the agents whose request waits for its person; a malformed list is refused', async () => {
  resetHostsForTests();
  assert.equal((await call('POST', '/hosts/hello', 'mac', { name: 'Alice Mac', platform: 'darwin', status: {}, pending: ['bot'] })).status, 200);
  assert.deepEqual(getHost(mac.id)?.pendingAgents, ['bot']);
  assert.equal((await call('POST', '/hosts/hello', 'mac', { name: 'Alice Mac', platform: 'darwin', status: {}, pending: [1] })).status, 400);
  await hello();
  assert.deepEqual(getHost(mac.id)?.pendingAgents, []);
});
