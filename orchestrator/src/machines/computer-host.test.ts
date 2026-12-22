/**
 * Remote computer use, host side: the outgoing channel and the host's policy.
 * A fake agent daemon (plain HTTP on the loopback) hands out commands; the
 * local desktop is a recording stub. The policy routes are people-only.
 */
import { createTestAccount } from '../../tests/helpers/accounts.js';
import '../test-home.js';
await import('../../tests/helpers/paid-license.js');
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../db.js';
import { NativeComputerError } from '../native-computer-provider.js';
import { apiError } from '../api-error.js';
import { ComputerHostRelay, executeHostCommand, hostScope, intersectApps } from './computer-host.js';
import { registerMachineRoutes } from './http.js';
import { deleteMachine, machineComputerPolicy, savePairedMachine, setMachineComputerPolicy, getMachineById } from './store.js';

const alice = createTestAccount(dbApi, { email: 'host-alice@example.com', name: 'Alice', passwordHash: 'x', isSuperadmin: true });
const remoteUser = { email: 'alice@vps', name: 'Alice', is_superadmin: true };

type Posted = { id: string; ok: boolean; status?: number; code?: string; result?: unknown };
const queue: Record<string, unknown>[] = [];
const hellos: Record<string, unknown>[] = [];
const results: Posted[] = [];
let nextCalls = 0;
let failNext = 0;

const agentDaemon = express();
agentDaemon.use(express.json());
agentDaemon.use((req, res, next) => {
  if (req.headers.authorization !== 'Bearer tdev_hosttoken') { res.status(401).json({ error: 'unauthorized' }); return; }
  next();
});
agentDaemon.post('/api/computer/hosts/hello', (req, res) => { hellos.push(req.body as Record<string, unknown>); res.json({ ok: true }); });
agentDaemon.get('/api/computer/hosts/next', async (_req, res) => {
  nextCalls++;
  if (failNext > 0) { failNext--; res.status(500).json({ error: 'boom' }); return; }
  for (let i = 0; i < 20 && queue.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  const command = queue.shift();
  if (command) res.json(command); else res.status(204).end();
});
agentDaemon.post('/api/computer/hosts/result', (req, res) => { results.push(req.body as Posted); res.json({ ok: true }); });
const server = agentDaemon.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const row = savePairedMachine({ ownerUserId: alice.id, name: 'VPS', url, token: 'tdev_hosttoken', remoteDeviceId: 'dev1', remoteUser }).row;
const calls: { command: string; args: Record<string, unknown>; actor: string; apps?: unknown; mode?: unknown }[] = [];
let desktop: 'ok' | 'denied' = 'ok';
const relay = new ComputerHostRelay({
  timings: { helloMs: 40, pollWaitS: 1, backoffBaseMs: 10, backoffMaxMs: 40 },
  reconcileMs: 3_600_000,
  hostName: 'the-mac',
  call: async (command, args, actor, options) => {
    calls.push({ command, args, actor, apps: options?.allowedApps, mode: options?.mode });
    if (desktop === 'denied') throw new NativeComputerError(apiError('computer_app_not_allowed', 'Terminal is not allowed'), 403);
    return command === 'status' ? { available: true, checks: [], stopped: false } : { done: command };
  },
});
test.after(() => { relay.stop(); server.closeAllConnections(); server.close(); });

async function until(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail(`timed out: ${label}`);
}
const cmd = (id: string, over: Record<string, unknown> = {}) => ({
  id, agent: 'bot', missionId: 'm1', command: 'click', args: { x: 1, y: 2 },
  allowedApps: [{ app: 'Notes', mode: 'foreground' }, { app: 'Mail', mode: 'foreground' }], ...over,
});

test('nothing runs while sharing is off', async () => {
  relay.reconcile();
  assert.deepEqual(relay.active(), []);
  assert.equal(nextCalls, 0);
});

test('the host says hello, then runs a command against its policy, intersected', async () => {
  setMachineComputerPolicy(alice.id, row.id, { share: true, agents: [{ agent: 'bot', apps: [{ app: 'notes', mode: 'foreground' }, { app: 'Safari', mode: 'foreground' }] }] });
  relay.reconcile();
  await until(() => hellos.length >= 2, 'hello twice');
  assert.equal(hellos[0]!.name, 'the-mac');
  assert.equal(hellos[0]!.platform, process.platform);
  assert.deepEqual(hellos[0]!.status, { available: true, checks: [], stopped: false });
  assert.deepEqual(hellos[0]!.pending, [], 'nobody waits for this computer\'s person yet');
  queue.push(cmd('c1'));
  await until(() => results.some((r) => r.id === 'c1'), 'result c1');
  const run = calls.find((c) => c.command === 'click')!;
  assert.equal(run.actor, 'agent');
  assert.deepEqual(run.apps, [{ app: 'notes', mode: 'foreground' }]);
  assert.deepEqual(results.find((r) => r.id === 'c1'), { id: 'c1', ok: true, result: { done: 'click' } });
  const journal = dbApi.listComputerJournal('bot').find((e) => e.mission_id === 'm1')!;
  assert.equal(journal.origin, 'VPS');
  assert.equal(journal.result, 'ok');
});

test('an agent the policy does not list is refused, and the desktop is never called', async () => {
  // The hello reads the local desktop's status every 15 s: only the commands count here.
  const acted = () => calls.filter((c) => c.command !== 'status').length;
  const before = acted();
  queue.push(cmd('c2', { agent: 'intruder' }));
  await until(() => results.some((r) => r.id === 'c2'), 'result c2');
  const answer = results.find((r) => r.id === 'c2')!;
  assert.equal(answer.ok, false);
  assert.equal(answer.code, 'computer_remote_not_allowed');
  assert.match((answer as { message: string }).message, /A request to allow it has appeared on the shared computer/);
  assert.equal(answer.status, 403);
  assert.equal(acted(), before);
  assert.equal(dbApi.listComputerJournal('intruder')[0]!.result, 'computer_remote_not_allowed');
});

test('the stricter mode wins, in both directions', () => {
  assert.deepEqual(intersectApps([{ app: 'A', mode: 'foreground' }], [{ app: 'a', mode: 'background' }]), [{ app: 'a', mode: 'background' }]);
  assert.deepEqual(intersectApps([{ app: 'A', mode: 'background' }], [{ app: 'A', mode: 'foreground' }]), [{ app: 'A', mode: 'background' }]);
  assert.deepEqual(intersectApps([{ app: 'A', mode: 'foreground' }], [{ app: 'B', mode: 'foreground' }]), []);
  // The free pointer sits between: stricter than the foreground, looser than the background.
  assert.deepEqual(intersectApps([{ app: 'A', mode: 'virtual' }], [{ app: 'A', mode: 'foreground' }]), [{ app: 'A', mode: 'virtual' }]);
  assert.deepEqual(intersectApps([{ app: 'A', mode: 'virtual' }], [{ app: 'A', mode: 'background' }]), [{ app: 'A', mode: 'background' }]);
  // The default a list implies is its loosest mode.
  assert.equal(hostScope({ allowedApps: [{ app: 'A', mode: 'virtual' }, { app: 'B', mode: 'background' }] }, { agent: 'bot', apps: [{ app: 'A', mode: 'virtual' }, { app: 'B', mode: 'background' }] }).mode, 'virtual');
});

test('"All applications" on either side: exclusions union, the other side\'s list, the stricter mode', () => {
  const host = { agent: 'bot', apps: [{ app: 'Notes', mode: 'foreground' as const }, { app: 'Mail', mode: 'background' as const }] };
  const fg = 'foreground' as const;
  // Both sides: every application but the union of the exclusions, the agent's default mode.
  assert.deepEqual(
    hostScope({ allowedApps: [], allApps: true, excludedApps: ['Terminal'], mode: 'background' }, { ...host, allApps: true, excludedApps: ['Vault', 'terminal'] }),
    { apps: [], mode: 'background', allApps: true, excludedApps: ['Terminal', 'Vault'] },
  );
  // The agent only: this computer's list minus the agent's exclusions, each in the stricter mode.
  assert.deepEqual(
    hostScope({ allowedApps: [], allApps: true, excludedApps: ['notes'], mode: 'background' }, host),
    { apps: [{ app: 'Mail', mode: 'background' }], mode: 'background', allApps: false, excludedApps: [] },
  );
  // This computer only: the agent's list minus this computer's exclusions.
  assert.deepEqual(
    hostScope({ allowedApps: [{ app: 'Notes', mode: fg }, { app: 'Vault', mode: fg }, { app: 'Mail', mode: fg }] }, { ...host, allApps: true, excludedApps: ['vault'] }),
    { apps: [{ app: 'Notes', mode: 'foreground' }, { app: 'Mail', mode: 'background' }], mode: 'foreground', allApps: false, excludedApps: [] },
  );
  // Absent exclusions mean the defaults: a terminal is never reached through "All applications".
  const defaulted = hostScope({ allowedApps: [], allApps: true, mode: fg }, { agent: 'bot', apps: [], allApps: true });
  assert.ok(defaulted.excludedApps.includes('Terminal'));
  // Neither: the plain intersection.
  assert.deepEqual(hostScope({ allowedApps: [{ app: 'Notes', mode: fg }] }, host).apps, [{ app: 'Notes', mode: 'foreground' }]);
});

test('an unlisted application is driven through "All applications" on this computer, an excluded one is not', async () => {
  const policy = { share: true, agents: [{ agent: 'bot', apps: [], allApps: true, excludedApps: ['Vault'] }] };
  const machine = { name: 'VPS', computer_share: 1, computer_policy: JSON.stringify(policy.agents) };
  const seen: { apps?: unknown; allApps?: unknown; excluded?: unknown }[] = [];
  const stub = async (_c: string, _a: Record<string, unknown>, _actor: string, options?: { allowedApps?: unknown; allApps?: boolean; excludedApps?: readonly string[] }) => {
    seen.push({ apps: options?.allowedApps, allApps: options?.allApps, excluded: options?.excludedApps });
    return { done: true };
  };
  const ok = await executeHostCommand(machine, { id: 'x', agent: 'bot', command: 'click', args: { x: 1, y: 2 }, allowedApps: [{ app: 'Notes', mode: 'foreground' }, { app: 'Vault', mode: 'foreground' }] }, stub);
  assert.equal(ok.ok, true);
  assert.deepEqual(seen[0], { apps: [{ app: 'Notes', mode: 'foreground' }], allApps: undefined, excluded: undefined });
  const both = await executeHostCommand(machine, { id: 'y', agent: 'bot', command: 'click', args: { x: 1, y: 2 }, allApps: true, excludedApps: ['Mail'], allowedApps: [] }, stub);
  assert.equal(both.ok, true);
  assert.deepEqual(seen[1], { apps: [], allApps: true, excluded: ['Mail', 'Vault'] });
});

test('open_app goes through the same path: validated, both lists intersected, the desktop judging the result, a path never journaled', async () => {
  const policy = { share: true, agents: [{ agent: 'bot', apps: [{ app: 'TextEdit', mode: 'foreground' as const }], excludedApps: ['Terminal'] }] };
  const machine = { name: 'VPS', computer_share: 1, computer_policy: JSON.stringify(policy.agents) };
  const seen: { command: string; args: Record<string, unknown>; actor: string; apps?: unknown; timeoutMs?: number }[] = [];
  const stub = async (command: string, args: Record<string, unknown>, actor: string, options?: { allowedApps?: unknown; timeoutMs?: number }) => {
    seen.push({ command, args, actor, apps: options?.allowedApps, ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
    return { name: 'TextEdit', launched: true };
  };
  const asked = [{ app: 'TextEdit', mode: 'foreground' as const }, { app: 'Terminal', mode: 'foreground' as const }];
  const ok = await executeHostCommand(machine, { id: 'o1', agent: 'bot', command: 'open_app', args: { app: 'TextEdit' }, allowedApps: asked }, stub);
  assert.deepEqual(ok, { ok: true, result: { name: 'TextEdit', launched: true } });
  // Terminal, which this computer does not allow, never reaches the desktop's list: it would refuse to open it.
  assert.deepEqual(seen[0], { command: 'open_app', args: { app: 'TextEdit' }, actor: 'agent', apps: [{ app: 'TextEdit', mode: 'foreground' }], timeoutMs: 25_000 });
  const invalid = await executeHostCommand(machine, { id: 'o2', agent: 'bot', command: 'open_app', args: { app: '' }, allowedApps: asked }, stub);
  assert.equal(invalid.ok === false && invalid.code, 'computer_args_invalid');
  const stranger = await executeHostCommand(machine, { id: 'o3', agent: 'intruder', command: 'open_app', args: { app: 'TextEdit' }, allowedApps: asked }, stub);
  assert.equal(stranger.ok === false && stranger.code, 'computer_remote_not_allowed');
  assert.equal(seen.length, 1, 'neither reached the desktop');

  queue.push(cmd('c5', { command: 'open_app', args: { app: '/Users/someone/Secret/Tool.app' } }));
  await until(() => results.some((r) => r.id === 'c5'), 'result c5');
  const logged = dbApi.listComputerJournal('bot').find((e) => e.command === 'open_app')!;
  assert.deepEqual(logged.args, { app: 'Tool.app', path: true });
});

test('both confirmation phases use the current host policy and keep the private desktop verbs', async () => {
  const machine = { name: 'VPS', computer_share: 1, computer_policy: JSON.stringify([{ agent: 'bot', apps: [{ app: 'Notes', mode: 'foreground' }] }]) };
  const approval = randomUUID();
  const seen: Array<{ command: string; args: unknown; apps: unknown }> = [];
  const desktop = async (command: string, args: Record<string, unknown>, _actor: string, options?: { allowedApps?: unknown }) => {
    seen.push({ command, args, apps: options?.allowedApps });
    if (command === 'confirmed_action') {
      throw new NativeComputerError(apiError('computer_action_target_changed', 'The target changed.'), 409);
    }
    return { approval, application: 'Notes', window: 'Draft', windowId: '4:2' };
  };
  const action = { command: 'key', args: { keys: 'Space' } };
  const prepare = cmd('prepare', { command: 'prepare_action', args: action });
  assert.equal((await executeHostCommand(machine, prepare, desktop)).ok, true);
  const confirm = cmd('confirm', { command: 'confirmed_action', args: { ...action, approval } });
  const revoked = await executeHostCommand({ ...machine, computer_policy: '[]' }, confirm, desktop);
  assert.equal(revoked.ok === false && revoked.code, 'computer_remote_not_allowed');
  const changed = await executeHostCommand(machine, confirm, desktop);
  assert.equal(changed.ok === false && changed.code, 'computer_action_target_changed');
  const forged = await executeHostCommand(machine, { ...confirm, args: { command: 'resume', args: {}, approval } }, desktop);
  assert.equal(forged.ok === false && forged.code, 'computer_args_invalid');
  const apps = [{ app: 'Notes', mode: 'foreground' }];
  assert.deepEqual(seen, [
    { command: 'prepare_action', args: action, apps },
    { command: 'confirmed_action', args: { ...action, approval }, apps },
  ]);
});

test('wait_for on a shared computer: validated, judged by the desktop against the intersected list, with the time a wait needs', async () => {
  const policy = { share: true, agents: [{ agent: 'bot', apps: [{ app: 'TextEdit', mode: 'foreground' as const }], excludedApps: [] as string[] }] };
  const machine = { name: 'VPS', computer_share: 1, computer_policy: JSON.stringify(policy.agents) };
  const seen: { command: string; args: Record<string, unknown>; timeoutMs?: number }[] = [];
  const stub = async (command: string, args: Record<string, unknown>, _actor: string, options?: { timeoutMs?: number }) => {
    seen.push({ command, args, ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
    return { met: false, waitedMs: 3000 };
  };
  const ok = await executeHostCommand(machine, { id: 'w1', agent: 'bot', command: 'wait_for', args: { condition: 'window', match: 'Save', timeoutMs: 3000 } }, stub);
  assert.deepEqual(ok, { ok: true, result: { met: false, waitedMs: 3000 } }, 'a deadline is an answer');
  assert.deepEqual(seen[0], { command: 'wait_for', args: { condition: 'window', match: 'Save', timeoutMs: 3000 }, timeoutMs: 25_000 });
  const invalid = await executeHostCommand(machine, { id: 'w2', agent: 'bot', command: 'wait_for', args: { condition: 'window' } }, stub);
  assert.equal(invalid.ok === false && invalid.code, 'computer_args_invalid');
  const stranger = await executeHostCommand(machine, { id: 'w3', agent: 'intruder', command: 'wait_for', args: { condition: 'foreground', app: 'Mail' } }, stub);
  assert.equal(stranger.ok === false && stranger.code, 'computer_remote_not_allowed');
  assert.equal(seen.length, 1, 'neither reached the desktop');
});

test('stop comes through for anyone, resume and set-up never do; typed text is not journaled', async () => {
  const policy = machineComputerPolicy(getMachineById(row.id)!);
  const machine = { name: 'VPS', computer_share: 1, computer_policy: JSON.stringify(policy.agents) };
  const stub = async (command: string, _a: Record<string, unknown>, actor: string) => ({ command, actor });
  const stop = await executeHostCommand(machine, { id: 's', agent: 'nobody', command: 'stop', args: {} }, stub);
  assert.deepEqual(stop, { ok: true, result: { command: 'stop', actor: 'human' } });
  for (const command of ['resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'restart_app']) {
    const refused = await executeHostCommand(machine, { id: 'r', agent: 'bot', command, args: {} }, stub);
    assert.equal(refused.ok === false && refused.code, 'computer_command_user_only');
  }
  queue.push(cmd('c3', { command: 'type', args: { text: 'hunter2-secret' } }));
  await until(() => results.some((r) => r.id === 'c3'), 'result c3');
  const logged = dbApi.listComputerJournal('bot').find((e) => e.command === 'type')!;
  assert.deepEqual(logged.args, { length: 14 });
});

test('a desktop refusal travels back with its own code', async () => {
  desktop = 'denied';
  queue.push(cmd('c4'));
  await until(() => results.some((r) => r.id === 'c4'), 'result c4');
  desktop = 'ok';
  assert.deepEqual(results.find((r) => r.id === 'c4'), { id: 'c4', ok: false, status: 403, code: 'computer_app_not_allowed', message: 'Terminal is not allowed' });
});

test('the channel recovers after the agent daemon fails, and the policy applies at once', async () => {
  failNext = 3;
  // The poll already in flight ends first; the next three fail, then the channel is back.
  await until(() => failNext === 0, 'three failed polls');
  queue.push(cmd('c5'));
  await until(() => results.some((r) => r.id === 'c5'), 'result c5 after errors');
  // A person removes the agent from the policy: the very next command is refused.
  setMachineComputerPolicy(alice.id, row.id, { share: true, agents: [] });
  queue.push(cmd('c6'));
  await until(() => results.some((r) => r.id === 'c6'), 'result c6');
  assert.equal(results.find((r) => r.id === 'c6')!.code, 'computer_remote_not_allowed');
});

test('sharing off closes the channel: no more polling, no more hello', async () => {
  setMachineComputerPolicy(alice.id, row.id, { share: false, agents: [] });
  relay.reconcile();
  assert.deepEqual(relay.active(), []);
  await new Promise((r) => setTimeout(r, 1_300)); // the poll in flight ends (wait is 1 s here)
  const polls = nextCalls;
  const greeted = hellos.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(nextCalls, polls);
  assert.equal(hellos.length, greeted);
});

test('removing the machine closes the channel too', async () => {
  setMachineComputerPolicy(alice.id, row.id, { share: true, agents: [] });
  relay.reconcile();
  assert.equal(relay.active().length, 1);
  deleteMachine(alice.id, row.id);
  relay.reconcile();
  assert.deepEqual(relay.active(), []);
});

test('the policy routes are for people only', async () => {
  const kept = savePairedMachine({ ownerUserId: alice.id, name: 'NAS', url: 'https://nas.lan', token: 'tdev_nas', remoteDeviceId: 'dev2', remoteUser }).row;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-who'];
    if (who === 'person') req.auth = { kind: 'session', user: dbApi.getUserByEmail('host-alice@example.com')! } as typeof req.auth;
    else if (who === 'device') req.auth = { kind: 'device', user: dbApi.getUserByEmail('host-alice@example.com')! } as typeof req.auth;
    else if (who === 'agent') req.auth = { kind: 'api-token', missionId: 'm1' } as typeof req.auth;
    next();
  });
  registerMachineRoutes(app);
  const s = app.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/machines/${kept.id}/computer-policy`;
  const send = (who: string | null, method: string, body?: unknown) => fetch(base, {
    method, headers: { 'content-type': 'application/json', ...(who ? { 'x-who': who } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const policy = { share: true, agents: [{ agent: 'bot', apps: [{ app: 'Notes', mode: 'background' }] }] };
  const wide = { share: true, agents: [{ agent: 'bot', apps: [], allApps: true, excludedApps: ['Vault'] }] };
  try {
    assert.equal((await send(null, 'GET')).status, 401);
    assert.equal((await send(null, 'PUT', policy)).status, 401);
    for (const who of ['agent', 'device']) {
      assert.equal((await send(who, 'GET')).status, 403, who);
      assert.equal((await send(who, 'PUT', policy)).status, 403, who);
    }
    // "All applications" is a person's switch like the rest of the policy.
    for (const who of [null, 'agent', 'device']) assert.ok((await send(who, 'PUT', wide)).status >= 401, String(who));
    assert.equal(machineComputerPolicy(getMachineById(kept.id)!).share, false);
    assert.equal((await send('person', 'PUT', { share: true, agents: [{ agent: 'bot', apps: [], allApps: 'yes' }] })).status, 400);
    assert.equal((await send('person', 'PUT', { share: true, agents: [], extra: 1 })).status, 400);
    assert.equal((await send('person', 'PUT', policy)).status, 200);
    assert.deepEqual((await (await send('person', 'GET')).json() as { policy: unknown }).policy, policy);
    assert.equal((await send('person', 'PUT', wide)).status, 200);
    assert.deepEqual((await (await send('person', 'GET')).json() as { policy: unknown }).policy, wide);
  } finally {
    s.closeAllConnections();
    s.close();
  }
});
