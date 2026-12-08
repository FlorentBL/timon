/**
 * #142: a card that expired stays answerable. The answer becomes a new turn of
 * the SAME mission, once; a Kanban task that is no longer in progress is never
 * reopened.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestAccount } from '../tests/helpers/accounts.js';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-late-answer-test-'));
process.env.TIMON_HOME = TMP_HOME;
process.env.TIMON_PERMISSION_AUTONOMOUS_TIMEOUT_MS = '30';
process.env.TIMON_PERMISSION_FORM_TIMEOUT_MS = '30';
removeHomeOnExit(TMP_HOME);

const { requestPermission, answerLatePermission, expirePendingForMission, isLateAnswerable, setLateDeliveryForTests, listPending, buildLateAnswerMessage } =
  await import('./permissions.js');
const { findApproval } = await import('./approval-rules.js');
const { upsertAgent } = await import('./agent.js');
const { setSetting } = await import('./settings.js');
const { dbApi } = await import('./db.js');

type Sent = { missionId: string; message: string };
const sent: Sent[] = [];
setLateDeliveryForTests(async (missionId, message) => { sent.push({ missionId, message }); return 'sent'; });

/** Opens a card on an autonomous mission and lets its timer expire it. */
async function expiredCard(missionId: string, toolName = 'Bash', input: unknown = { command: 'make deploy' }) {
  const decision = await requestPermission({
    mission_id: missionId, agent: 'acme.ops', tool_name: toolName, input, tool_use_id: `tu-${missionId}-${toolName}`,
  });
  assert.equal(decision.behavior, 'deny');
  const request = dbApi.listEvents(missionId).filter((e) => e.type === 'permission_request').at(-1)!;
  const id = (JSON.parse(request.payload) as { id: string }).id;
  assert.equal(listPending(missionId).length, 0, 'the card left the live map');
  return id;
}

test('an expired card says it can still be answered', async () => {
  dbApi.createMission('m-flag', 'acme.ops', 'nightly', { channel: 'routine' });
  const id = await expiredCard('m-flag');
  const expired = dbApi.listEvents('m-flag').find((e) => e.type === 'permission_expired')!;
  assert.equal((JSON.parse(expired.payload) as { late_answerable?: boolean }).late_answerable, true);
  assert.equal(isLateAnswerable('m-flag', id), true);
});

test('a late answer is delivered once, to the same mission, stating request, expiry and answer', async () => {
  sent.length = 0;
  dbApi.createMission('m-late', 'acme.ops', 'nightly', { channel: 'routine' });
  const id = await expiredCard('m-late');
  const out = await answerLatePermission('m-late', id, { behavior: 'allow' }, 'ui_card_allow');
  assert.deepEqual(out, { ok: true, delivery: 'sent' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.missionId, 'm-late');
  assert.match(sent[0]!.message, /make deploy/);
  assert.match(sent[0]!.message, /expired/);
  assert.match(sent[0]!.message, /ALLOWED/);
  assert.match(sent[0]!.message, /not a retroactive allow/);
  const late = dbApi.listEvents('m-late').filter((e) => e.type === 'permission_late_answered');
  assert.equal(late.length, 1);
  assert.equal(isLateAnswerable('m-late', id), false);
});

test('answering twice delivers once', async () => {
  sent.length = 0;
  dbApi.createMission('m-twice', 'acme.ops', 'nightly', { channel: 'routine' });
  const id = await expiredCard('m-twice');
  const [a, b] = await Promise.all([
    answerLatePermission('m-twice', id, { behavior: 'allow' }),
    answerLatePermission('m-twice', id, { behavior: 'deny', message: 'no' }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.deepEqual([a, b].find((r) => !r.ok), { ok: false, reason: 'gone' });
  assert.equal(sent.length, 1);
});

test('a denial reaches the agent as a denial', async () => {
  sent.length = 0;
  dbApi.createMission('m-deny', 'acme.ops', 'nightly', { channel: 'routine' });
  const id = await expiredCard('m-deny');
  await answerLatePermission('m-deny', id, { behavior: 'deny', message: 'too risky' });
  assert.match(sent[0]!.message, /DENIED/);
  assert.match(sent[0]!.message, /too risky/);
});

test('a form of a conversation that ended answered late carries the answers', async () => {
  sent.length = 0;
  dbApi.createMission('m-form', 'acme.main', 'hello', { channel: 'chat' });
  const form = { questions: [{ question: 'Which env?', header: 'Env', options: [{ label: 'prod' }, { label: 'staging' }] }] };
  const waiting = requestPermission({ mission_id: 'm-form', agent: 'acme.main', tool_name: 'ask_user', input: form, tool_use_id: 'tu-form' });
  const id = listPending('m-form')[0]!.id;
  expirePendingForMission('m-form');
  await waiting;
  assert.equal(isLateAnswerable('m-form', id), true);
  await answerLatePermission('m-form', id, { behavior: 'allow', updatedInput: { answers: { 'Which env?': 'staging' } } });
  assert.match(sent[0]!.message, /expired/);
  assert.match(sent[0]!.message, /Which env\?.*staging/);
});

test('a task that is no longer in progress is not reopened: the answer goes to a notification', async () => {
  sent.length = 0;
  dbApi.createMission('m-done', 'acme.ops', 'task run', { channel: 'dispatcher' });
  const id = await expiredCard('m-done');
  const task = { id: 'task-done', status: 'DONE', title: 'Ship it' };
  const original = dbApi.getTaskByMission;
  dbApi.getTaskByMission = ((mid: string) => (mid === 'm-done' ? task : original.call(dbApi, mid))) as typeof dbApi.getTaskByMission;
  try {
    const out = await answerLatePermission('m-done', id, { behavior: 'allow' });
    assert.deepEqual(out, { ok: true, delivery: 'notified' });
    assert.equal(sent.length, 0, 'nothing written to the closed task\'s mission');
    // Settled all the same: a second answer finds nothing.
    assert.deepEqual(await answerLatePermission('m-done', id, { behavior: 'allow' }), { ok: false, reason: 'gone' });
  } finally {
    dbApi.getTaskByMission = original;
  }
});

test('a task still in progress receives the answer', async () => {
  sent.length = 0;
  dbApi.createMission('m-prog', 'acme.ops', 'task run', { channel: 'dispatcher' });
  const id = await expiredCard('m-prog');
  const original = dbApi.getTaskByMission;
  dbApi.getTaskByMission = ((mid: string) => (mid === 'm-prog' ? { id: 't', status: 'IN_PROGRESS', title: 'x' } : original.call(dbApi, mid))) as typeof dbApi.getTaskByMission;
  try {
    assert.deepEqual(await answerLatePermission('m-prog', id, { behavior: 'allow' }), { ok: true, delivery: 'sent' });
    assert.equal(sent.length, 1);
  } finally {
    dbApi.getTaskByMission = original;
  }
});

test('an unknown card, another mission\'s card and a paste are refused', async () => {
  dbApi.createMission('m-a', 'acme.ops', 'nightly', { channel: 'routine' });
  dbApi.createMission('m-b', 'acme.ops', 'nightly', { channel: 'routine' });
  const id = await expiredCard('m-a');
  assert.deepEqual(await answerLatePermission('m-a', 'nope', { behavior: 'allow' }), { ok: false, reason: 'gone' });
  assert.deepEqual(await answerLatePermission('m-b', id, { behavior: 'allow' }), { ok: false, reason: 'gone' });
  assert.deepEqual(await answerLatePermission('m-a', id, { behavior: 'paste' }), { ok: false, reason: 'unsupported' });
  assert.equal(isLateAnswerable('m-a', id), true, 'the refused answers settled nothing');
});

test('the setting turns it off: the card stays closed for good', async () => {
  dbApi.createMission('m-off', 'acme.ops', 'nightly', { channel: 'routine' });
  setSetting('TIMON_PERMISSION_LATE_ANSWER', 'false');
  try {
    const id = await expiredCard('m-off');
    const expired = dbApi.listEvents('m-off').find((e) => e.type === 'permission_expired')!;
    assert.equal((JSON.parse(expired.payload) as { late_answerable?: boolean }).late_answerable, undefined);
    assert.deepEqual(await answerLatePermission('m-off', id, { behavior: 'allow' }), { ok: false, reason: 'gone' });
  } finally {
    setSetting('TIMON_PERMISSION_LATE_ANSWER', null);
  }
});

test('a late allow on an owned mission remembers a session approval when covered', async () => {
  sent.length = 0;
  upsertAgent({
    name: 'acme.session',
    system_prompt: 'witness',
    config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [] },
  });
  const owner = createTestAccount(dbApi, { email: 'late-owner@example.test', name: 'Owner', passwordHash: 'x', isSuperadmin: true });
  dbApi.createMission('m-session', 'acme.session', 'inspect', { channel: 'routine' }, owner.id);
  const call = { command: 'git status' };
  const decision = await requestPermission({
    mission_id: 'm-session', agent: 'acme.session', tool_name: 'Bash', input: call, tool_use_id: 'tu-session', timonScopes: true,
  });
  assert.equal(decision.behavior, 'deny');
  const req = dbApi.listEvents('m-session').filter((e) => e.type === 'permission_request').at(-1)!;
  const id = (JSON.parse(req.payload) as { id: string }).id;

  const out = await answerLatePermission('m-session', id, { behavior: 'allow' }, 'ui_card_allow');
  assert.deepEqual(out, { ok: true, delivery: 'sent' });
  const late = dbApi.listEvents('m-session').find((e) => e.type === 'permission_late_answered')!;
  assert.deepEqual((JSON.parse(late.payload) as { remembered?: unknown }).remembered, { scope: 'session' });
  assert.equal(findApproval('m-session', { tool_name: 'Bash', input: call })?.scope, 'session');
});

test('the message quotes a long input only in part', () => {
  const text = buildLateAnswerMessage(
    { id: 'i', mission_id: 'm', agent: 'a', tool_name: 'Bash', input: { command: 'x'.repeat(5000) }, tool_use_id: 't', created_at: 0, timeout_ms: 0 },
    { behavior: 'allow' }, false,
  );
  assert.ok(text.length < 2000);
  assert.match(text, /truncated/);
});
