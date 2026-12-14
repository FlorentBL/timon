/**
 * "Allow" on a command card (`terminal_propose`) is the decision on that
 * command: the shell call the agent makes next with the same command, in the
 * same mission, passes without a second permission card, and the event says
 * why. Once, for a few minutes, and only for that exact command.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';

await import('../../../tests/helpers/paid-license.js');

const { dbApi } = await import('../../db.js');
const { upsertAgent } = await import('../../agent.js');
const { listPending, requestPermission, resolvePermission } = await import('../../permissions.js');
const {
  COMMAND_GRANT_TTL_MS, commandChoices, commandReply, commandRequestView, createCommandRequest, forbiddenProposalNotice,
  grantAllowedCommand, offeredChoices, resolveCommandRequest, takeCommandGrant, waitForDecision,
} = await import('./command-requests.js');

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'owner', passwordHash: 'x', isSuperadmin: true });
const AGENT = 'grants.coder';
upsertAgent({ name: AGENT, system_prompt: 'witness', config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [] } });

let seq = 0;
function mission(): string {
  const id = `m-grant-${++seq}`;
  dbApi.createMission(id, AGENT, 'work', undefined, owner.id);
  return id;
}

/** The owner allows a command card, as the route does, while the agent waits in its call. */
async function allowCard(missionId: string, command: string): Promise<string> {
  const row = createCommandRequest({
    id: crypto.randomUUID(), mission: dbApi.getMission(missionId)!, owner: dbApi.getUserById(owner.id)!,
    command, model: 'mcp-bridge',
  });
  const waiting = waitForDecision(row.id, 10_000);
  const outcome = resolveCommandRequest(row.id, 'allow', 'ui_card_allow');
  assert.ok(outcome.ok, 'allow is accepted');
  assert.equal((await waiting)?.status, 'allow');
  return row.id;
}

function bash(missionId: string, command: string) {
  const toolUseId = `tu-grant-${++seq}`;
  const decision = requestPermission({
    mission_id: missionId, agent: AGENT, tool_name: 'Bash', input: { command, description: 'x' },
    tool_use_id: toolUseId, timonScopes: true,
  });
  const card = listPending(missionId).find((p) => p.tool_use_id === toolUseId);
  if (card) resolvePermission(card.id, { behavior: 'deny', message: 'no' });
  return { decision, card, toolUseId };
}

function autoAllowedBy(missionId: string, toolUseId: string): unknown {
  const row = dbApi.listEvents(missionId).find((e) => e.type === 'permission_auto_allowed'
    && (JSON.parse(e.payload) as { tool_use_id?: string }).tool_use_id === toolUseId);
  return row ? JSON.parse(row.payload) : null;
}

test('allow on the card: the same shell command passes without a card, once; another one still asks', async () => {
  const m = mission();
  const requestId = await allowCard(m, 'systemctl restart nginx');

  const other = bash(m, 'systemctl stop nginx');
  assert.ok(other.card, 'a different command raises its card');

  const same = bash(m, '  systemctl restart nginx ');
  assert.equal(same.card, undefined, 'no second card for the allowed command');
  assert.equal((await same.decision).behavior, 'allow');
  assert.deepEqual(autoAllowedBy(m, same.toolUseId), {
    tool_name: 'Bash', tool_use_id: same.toolUseId, reason: 'command_request_allowed', command_request_id: requestId,
  });

  const again = bash(m, 'systemctl restart nginx');
  assert.ok(again.card, 'the approval was for one run');
});

test('the approval stays in its mission, and a dismissed or pasted card grants nothing', async () => {
  const m = mission();
  const elsewhere = mission();
  await allowCard(m, 'make install');
  assert.ok(bash(elsewhere, 'make install').card, 'another mission still asks');

  for (const decision of ['paste', 'deny'] as const) {
    const row = createCommandRequest({
      id: crypto.randomUUID(), mission: dbApi.getMission(elsewhere)!, owner: dbApi.getUserById(owner.id)!,
      command: `make ${decision}`, model: 'mcp-bridge',
    });
    assert.ok(resolveCommandRequest(row.id, decision, 'ui_card').ok);
    assert.ok(bash(elsewhere, `make ${decision}`).card, `${decision}: the shell call still asks`);
  }
  assert.ok(takeCommandGrant(m, 'make install'), 'the first mission kept its approval');
});

test('an approval expires after a few minutes', () => {
  const m = mission();
  const now = Date.now();
  grantAllowedCommand(m, 'npm run release', 'card-old', now - COMMAND_GRANT_TTL_MS - 1);
  assert.ok(bash(m, 'npm run release').card, 'an expired approval asks again');
  grantAllowedCommand(m, 'npm run release', 'card-new', now);
  assert.equal(takeCommandGrant(m, 'npm run release', now + COMMAND_GRANT_TTL_MS - 1), 'card-new');
  grantAllowedCommand(m, 'npm run release', 'card-late', now);
  assert.equal(takeCommandGrant(m, 'npm run release', now + COMMAND_GRANT_TTL_MS), null);
});

test('the agent is told its approval covers the command once, with no second card', () => {
  const text = commandReply('allow', 'sudo reboot');
  assert.match(text, /run it yourself now/);
  assert.match(text, /once/);
  assert.doesNotMatch(text, /may still raise/);
});

const RESTART = 'systemctl --user restart timon-orchestrator';

test('a command no agent may run offers no allow, whatever the backend', () => {
  assert.deepEqual(commandChoices('mcp-bridge', 'make install'), ['allow', 'paste', 'deny']);
  assert.deepEqual(commandChoices('protocol', 'make install'), ['allow', 'paste', 'deny']);
  for (const command of [RESTART, `npm run build && ${RESTART}`, 'timon service restart', 'sudo make install']) {
    assert.deepEqual(commandChoices('mcp-bridge', command), ['paste', 'deny'], command);
    assert.deepEqual(commandChoices('protocol', command), ['paste', 'deny'], command);
  }
  assert.equal(forbiddenProposalNotice('make install'), null);
  assert.match(forbiddenProposalNotice(RESTART) ?? '', /the user no "Allow": they run the command themselves/);
});

test('allow is refused on a forbidden card, even one stored with it before the policy read it', async () => {
  const m = mission();
  const row = createCommandRequest({
    id: crypto.randomUUID(), mission: dbApi.getMission(m)!, owner: dbApi.getUserById(owner.id)!,
    command: RESTART, model: 'mcp-bridge',
  });
  assert.deepEqual(JSON.parse(row.choices), ['paste', 'deny']);
  assert.equal(commandRequestView(row).agentForbidden, 'timon');
  const waiting = waitForDecision(row.id, 10_000);
  assert.deepEqual(resolveCommandRequest(row.id, 'allow', 'ui_card_allow'), { ok: false, error: 'not_offered' });
  assert.ok(resolveCommandRequest(row.id, 'paste', 'ui_card_paste').ok);
  assert.equal((await waiting)?.status, 'paste');

  // A row written by an older daemon, Allow included: the card narrows it now.
  const legacy = { ...row, status: 'pending' as const, choices: JSON.stringify(['allow', 'paste', 'deny']) };
  assert.deepEqual(offeredChoices(legacy, () => 'mcp-bridge'), ['paste', 'deny']);
});

test('no approval ever covers a forbidden command, so its shell call is never let through', () => {
  const m = mission();
  grantAllowedCommand(m, RESTART, 'card-forbidden');
  assert.equal(takeCommandGrant(m, RESTART), null, 'nothing was recorded');
});
