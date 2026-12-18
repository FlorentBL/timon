/**
 * #567: a message (or a backend switch) to a finished one-shot mission must
 * never reopen its row into a ghost `running` state. Before this fix,
 * `sendToAgent`'s "between turns" branch reopened the row and replayed its
 * context BEFORE checking whether the launch could even happen: a task
 * worktree `worktree-gc` already disposed left the row `running` with
 * `ended_at = NULL` and a `context_recovery` notice for a turn that never ran,
 * stuck until the ~10 minute reaper closed it.
 *
 * Two things are asserted here, independently:
 *  - the cwd precheck refuses BEFORE any state changes (no reopen, no
 *    `context_recovery`, the row stays exactly as it was);
 *  - a launch that still throws AFTER the row was reopened (a cwd that is
 *    fine, but some other launch failure) finalizes the row right away,
 *    restoring a terminal mission's own prior status rather than leaving it
 *    `running` or relabelling it a fresh `failed` (R1).
 */
import './test-home.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Dialect, NormalizedEvent } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { witnessCli } = await import('../tests/helpers/witness-cli.js');
const WITNESS_CLI = witnessCli(tmpdir());

const { upsertAgent, sendToAgent, killAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');

const SCRIPT = `
const out = (e) => console.log(JSON.stringify(e));
out({ type: 'system', payload: { subtype: 'init', session_id: 'reopen-567-session' } });
out({ type: 'result', payload: { subtype: 'success', is_error: false, result: 'ok' } });
setInterval(() => {}, 1000);
`;

/** Set by a test right before it calls `sendToAgent`, to make the launch
 *  blow up on a cwd that passes the usability check — a generic launch
 *  failure, not a `CwdUnusableError`, to test defect 1 on its own. */
let throwForCwd: string | null = null;

const ONE_SHOT: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: false, finishMissionOnExit: false,
  sessionResumable: true, sessionStore: 'global', permissionModel: 'mcp-bridge', rateLimitReporting: 'none', hostedConnectors: false,
  async buildSpawn(opts) {
    if (throwForCwd && opts.cfg.cwd === throwForCwd) throw new Error('launch exploded (test)');
    return { cmd: WITNESS_CLI, args: ['-e', SCRIPT], cwd: opts.cfg.cwd, initialStdin: null, env: {} };
  },
  writeUserInput(proc, text) { proc.stdin.write(`${text.replace(/\n/g, ' ')}\n`); },
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId(event) { const payload = event.payload as { session_id?: string }; return payload.session_id ?? null; },
};

const OWNER = 'mission-reopen-567-test';
const disposers = [
  registerDialect(OWNER, 'reopen-567-oneshot', ONE_SHOT),
  registerProfile(OWNER, {
    id: 'reopen-567-oneshot', dialect: 'reopen-567-oneshot', label: 'Reopen567', vendor: 'Test', custom: true,
    defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
  }),
];

const missions: string[] = [];
after(() => {
  for (const id of missions) killAgent(id, { source: 'test' });
  for (const dispose of disposers.reverse()) dispose();
});

function agentIn(name: string, cwd: string): void {
  upsertAgent({
    name,
    system_prompt: 'You are a witness.',
    config: { backend: 'reopen-567-oneshot', cwd, skills: [], mcp_servers: [], memory_scope: 'NONE', permission_mode: 'default' },
  });
}

/** A DONE task whose mission is `missionId`, the way the dispatcher leaves a
 *  one-shot task once it lands. `chore`, not `merge`: a `merge` task needs a
 *  merged sha to close DONE (`guardMergeDone`), irrelevant to this test. */
function closedTaskOn(agent: string, missionId: string): string {
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'ship it', agent, { type: 'chore' });
  dbApi.assignTaskMission(taskId, missionId);
  dbApi.setTaskStatusOnly(taskId, 'DONE');
  return taskId;
}

test('sendToAgent on a finished mission with a disposed worktree refuses with no state change', async () => {
  const agent = 'reopen-567-gone';
  const usable = mkdtempSync(join(tmpdir(), 'timon-567-usable-'));
  agentIn(agent, usable);
  const missionId = randomUUID();
  dbApi.createMission(missionId, agent, 'ship it');
  // worktree-gc already removed it: never created on disk.
  const gone = join(usable, 'worktrees', 'disposed-task');
  dbApi.setMissionCwdOverride(missionId, gone);
  dbApi.insertEvent(missionId, 'user', { type: 'user', message: { role: 'user', content: 'ship it' } });
  dbApi.insertEvent(missionId, 'assistant', { type: 'assistant', message: { role: 'assistant', content: 'merged' } });
  const taskId = closedTaskOn(agent, missionId);
  dbApi.finishMission(missionId, 'terminated', 0, 'killed');

  const before = dbApi.getMission(missionId)!;
  assert.equal(before.status, 'terminated');
  assert.ok(before.ended_at, 'the control mission starts terminal');
  const eventsBefore = dbApi.listEvents(missionId).length;

  const outcome = await sendToAgent(missionId, 'are you there?', undefined, null, null, undefined, { replayContext: true });

  assert.equal(outcome, 'cwd_unusable');
  const row = dbApi.getMission(missionId)!;
  assert.equal(row.status, 'terminated', 'the row was never reopened');
  assert.equal(row.ended_at, before.ended_at, 'ended_at is untouched');
  const events = dbApi.listEvents(missionId);
  assert.ok(!events.some((e) => e.type === 'context_recovery'), 'no context replayed for a turn that never ran');
  // One new event is allowed: the `spawn_failed` notice itself.
  assert.ok(events.length <= eventsBefore + 1);
  assert.equal(dbApi.getTask(taskId)?.status, 'DONE', 'the task stays closed');
});

test('a launch that still fails after the reopen restores the row\u2019s own terminal status', async () => {
  const agent = 'reopen-567-throws';
  const usable = mkdtempSync(join(tmpdir(), 'timon-567-throws-'));
  agentIn(agent, usable);
  const missionId = randomUUID();
  dbApi.createMission(missionId, agent, 'ship it');
  dbApi.setMissionSession(missionId, 'reopen-567-session');
  const taskId = closedTaskOn(agent, missionId);
  dbApi.finishMission(missionId, 'terminated', 0, 'killed');
  const before = dbApi.getMission(missionId)!;
  assert.ok(before.ended_at);

  throwForCwd = usable;
  try {
    await assert.rejects(
      sendToAgent(missionId, 'are you there?'),
      (err: unknown) => err instanceof Error && /launch exploded/.test(err.message),
    );
  } finally {
    throwForCwd = null;
  }

  const row = dbApi.getMission(missionId)!;
  // Never left `running`: the launch failure after the reopen finalizes it
  // right back to the status it had before this turn was attempted (R1) — a
  // DONE task's mission must not be relabelled a fresh `failed`.
  assert.equal(row.status, 'terminated');
  assert.notEqual(row.status, 'running');
  assert.ok(row.ended_at, 'ended_at is set again');
  assert.equal(dbApi.getTask(taskId)?.status, 'DONE');
});

test('a failed launch on an already-running one-shot mission leaves it running and keeps session approvals', async () => {
  const agent = 'reopen-567-running-throws';
  const usable = mkdtempSync(join(tmpdir(), 'timon-567-running-throws-'));
  agentIn(agent, usable);
  const missionId = randomUUID();
  dbApi.createMission(missionId, agent, 'keep going');
  dbApi.setMissionSession(missionId, 'reopen-567-session');
  dbApi.insertApprovalRule({
    id: `rule-${randomUUID()}`,
    scope: 'session',
    owner_user_id: 'owner-1',
    agent,
    mission_id: missionId,
    tool_name: 'Bash',
    command: 'git status',
    command_hash: 'hash-git-status',
    content_state: null,
  });

  throwForCwd = usable;
  try {
    await assert.rejects(
      sendToAgent(missionId, 'next turn'),
      (err: unknown) => err instanceof Error && /launch exploded/.test(err.message),
    );
  } finally {
    throwForCwd = null;
  }

  const row = dbApi.getMission(missionId)!;
  assert.equal(row.status, 'running', 'no reopen happened, so a failed launch must not finalize a live between-turns mission');
  assert.equal(row.ended_at, null);
  const rule = dbApi.findApprovalRule({
    missionId,
    ownerUserId: 'owner-1',
    agent,
    toolName: 'Bash',
    commandHash: 'hash-git-status',
  });
  assert.ok(rule, 'session-scoped approval rule survived the failed launch');
});
