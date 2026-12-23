/**
 * The whole path of a request a plugin's mission makes to another agent: the real wake loop starts
 * the recipient for the person who allowed the plugin, and its answer comes back as a turn of the
 * plugin's mission, unless the plugin was switched off meanwhile.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/trusted-members.js';
import '../tests/helpers/no-load-gate.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');

const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent } = await import('./agent.js');
const { sendAgentMessage } = await import('./agent-messages.js');
const { TimonConfigSchema } = await import('./config/schema.js');
const { setConfig } = await import('./config/load.js');
const { dbApi } = await import('./db.js');
const { recordPluginSpawnApprover } = await import('./plugins/spawn-approver.js');
const { notePluginMounted, resetPluginActivity, settlePluginTree } = await import('./plugins/plugin-activity.js');
const { missionRequestAuth } = await import('./plugins-bundled/http/auth.js');
const { viewerFromRequest } = await import('./users/identity.js');
const { scopedDb } = await import('./users/scoped-db.js');
const { startWake } = await import('./wake.js');

const PLUGIN = 'acme-desk';
const OWNER = `plugin:${PLUGIN}`;
setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: [PLUGIN], max: 1_000 } } }));
createTestAccount(dbApi, { email: 'root@example.test', name: 'Root', passwordHash: 'x', isSuperadmin: true });
const approver = createTestAccount(dbApi, { email: 'approver@example.test', name: 'Approver', passwordHash: 'x', isSuperadmin: true });
recordPluginSpawnApprover(PLUGIN, approver.id);
for (const name of ['desk.lead', 'desk.support']) {
  upsertAgent({ name, system_prompt: 'Test agent.', config: { cwd: process.env.TIMON_HOME, backend: 'claude', skills: [], mcp_servers: [], memory_scope: 'NONE' } });
}

const host = getHost();
const original = host.spawn;
const children = new Map<string, ChildProcessWithoutNullStreams>();
host.spawn = ((_cmd, _args, options) => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  Object.assign(child, { pid: 4242, kill: () => { child.emit('exit', 0); child.emit('close', 0); return true; } });
  children.set(String(options?.env?.TIMON_MISSION_ID), child);
  return child;
}) as typeof host.spawn;
const stop = startWake();
test.after(() => {
  stop();
  for (const child of children.values()) child.kill();
  host.spawn = original;
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await pause(20);
  }
}
function finishTurn(missionId: string, text: string): void {
  const say = (event: unknown) => children.get(missionId)!.stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`));
  say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  say({ type: 'result', subtype: 'success', is_error: false, result: text });
}
/** As the send route does it, under what the mission's own token resolves to. */
const ask = (sender: string, payload: string) => sendAgentMessage({
  id: randomUUID(), fromMission: sender, fromAgent: 'desk.lead', toAgent: 'desk.support', kind: 'request', payload, inReplyTo: null, toMission: null,
}, scopedDb(viewerFromRequest({ auth: missionRequestAuth(sender)! })).enqueueMessage);
const picked = (id: string) => dbApi.getMessage(id)?.status === 'picked';

test('the recipient works for the approver, and its answer is a turn of the plugin\'s mission', { timeout: 20_000 }, async () => {
  const sender = await spawnAgent('desk.lead', 'Handle this.', { channel: OWNER }, { ownerUserId: OWNER });
  assert.equal(dbApi.getMission(sender)!.owner_user_id, OWNER);
  const request = ask(sender, 'Is the service up?');
  assert.equal(request.owner_user_id, approver.id);
  await until(() => picked(request.id), 'the request is delivered');
  const recipient = dbApi.listMissions(10, ['desk.support'])[0]!;
  assert.equal(dbApi.getMission(recipient.id)!.owner_user_id, approver.id);
  finishTurn(sender, 'Waiting for the answer.');
  finishTurn(recipient.id, 'It is up.');
  const reply = `request-reply:${request.id}`;
  await until(() => picked(reply), 'the answer is delivered');
  assert.equal(dbApi.getMessage(reply)!.to_mission, sender);
  assert.equal(dbApi.listMissions(10, ['desk.lead']).length, 1, 'no other mission was started for it');
  const turns = dbApi.listEvents(sender).filter((event) => event.type === 'user').map((event) => event.payload);
  assert.ok(turns.some((payload) => payload.includes('It is up.')));
  finishTurn(sender, 'Noted.');
});

test('an answer that comes once the plugin is off starts none of its missions again', { timeout: 20_000 }, async () => {
  const sender = dbApi.listMissions(10, ['desk.lead'])[0]!.id;
  const recipient = dbApi.listMissions(10, ['desk.support'])[0]!.id;
  const request = ask(sender, 'And now?');
  await until(() => picked(request.id), 'the request is delivered');
  settlePluginTree([], [PLUGIN]);
  try {
    const turnsOf = () => dbApi.listEvents(sender).filter((event) => event.type === 'user').length;
    const before = turnsOf();
    finishTurn(recipient, 'Still up.');
    await until(() => dbApi.getMessage(`request-reply:${request.id}`) !== undefined, 'the answer is written');
    await pause(1500);
    assert.equal(turnsOf(), before, 'the mission of a switched-off plugin gets no turn');
    const owners = dbApi.listMissions(10, ['desk.lead']).map((mission) => dbApi.getMission(mission.id)!.owner_user_id);
    assert.equal(owners.filter((owner) => owner === OWNER).length, 1);
  } finally {
    notePluginMounted(PLUGIN, true);
    resetPluginActivity();
  }
});
