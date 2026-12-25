/**
 * Slice 12b: rounds of one series. A later `kanban_plan` of the same pilot is
 * the next round of its series: its card says which and how many tasks earlier
 * rounds launched, the answered card keeps its receipt, and the finishing task
 * is created only in a round that leaves no bloc waiting, depending on the
 * tasks of every round.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-rounds-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);

const { seriesPlanFinishCommand, blocPlanCommands, blocPlanView } = await import('./series-plan.js');
const { requestPermission, resolvePermission, listPending } = await import('./permissions.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { updateProjectIntegration } = await import('./project-integration.js');

const landing = { branch: 'feat/x', chantier: 'Feature' };

test('the finishing task depends on earlier rounds first, then on this round', () => {
  assert.match(
    String(seriesPlanFinishCommand({ mode: 'kanban-full' }, landing, ['t1', 't2'])),
    /--landing pr --base feat\/x --deps t1,t2,<IDS of the code tasks> /,
  );
  // A round with no Kanban bloc still waits for the earlier rounds' tasks.
  assert.match(String(seriesPlanFinishCommand({ mode: 'sequential-here' }, landing, ['t1'])), /--landing pr --base feat\/x --deps t1 /);
  // Round 1: as before.
  assert.doesNotMatch(String(seriesPlanFinishCommand({ mode: 'sequential-here' }, landing)), /--deps/);
  // Held for later, it carries the same deps.
  const volets = [{ title: 'Front' }, { title: 'Billing' }];
  const plan = { mode: 'kanban-full' as const, roles: {}, blocs: { Front: { kind: 'pipeline' as const, pipeline: 'full' }, Billing: { kind: 'wait' as const } } };
  const out = blocPlanCommands(blocPlanView(plan, volets), volets, landing, undefined, 'acme.main', {}, plan, ['t1']);
  assert.ok(!out.commands.some((c) => c.includes('--landing pr')));
  assert.match(String(out.finishLater), /--deps t1,<IDS of the code tasks> /);
});

/* Through the planner, in a project that lands through pull requests. */
const repo = mkdtempSync(join(tmpdir(), 'timon-plan-rounds-repo-'));
dbApi.upsertProject('rounds-pr', { cwd: repo });
updateProjectIntegration('rounds-pr', { mode: 'pr', account: 'octocat' });
mkdirSync(agentDir('rounds.main'), { recursive: true });
writeFileSync(join(agentDir('rounds.main'), 'config.json'), JSON.stringify({ role: 'orchestrator', cwd: repo, project: 'rounds-pr' }));
writeFileSync(join(agentDir('rounds.main'), 'system-prompt.md'), 'Test');

type Out = {
  commands: string[]; finish_later?: string;
  receipt?: { round: number; earlier_tasks: number; blocs?: unknown[] };
};

/** Opens a planner card in `mission`, returns what it showed and the answer. */
async function round(mission: string, tu: string, form: Record<string, unknown>, plan: Record<string, unknown>) {
  const pending = requestPermission({
    mission_id: mission, agent: 'rounds.main', tool_name: 'ask_user', tool_use_id: tu,
    input: { form: { kind: 'series_plan', chantier: 'Rounds', ...form } },
  });
  const card = listPending(mission)[0]!;
  const shown = (card.input as { form: { round?: unknown } }).form;
  resolvePermission(card.id, { behavior: 'allow', updatedInput: { plan } });
  const decision = await pending;
  assert.equal(decision.behavior, 'allow', decision.behavior === 'deny' ? decision.message : '');
  return { shown, out: (decision as { updatedInput: Out }).updatedInput };
}

test('a later round attaches to the same series; the finishing task waits for every round', async () => {
  dbApi.createMission('rounds-1', 'rounds.main', 'job');
  const first = await round('rounds-1', 'tu-r1', {
    volets: [{ title: 'Front' }, { title: 'Billing' }],
    blocs: { Billing: { ready: false, missing: 'Which provider?' } },
  }, { mode: 'kanban-full', roles: {}, blocs: { Billing: { kind: 'wait', note: 'Use Stripe' } } });
  assert.equal(first.shown.round, undefined, 'round 1 says nothing of rounds');
  assert.ok(!first.out.commands.some((c) => c.includes('--landing pr')), 'a bloc waits: no finishing task');
  assert.match(String(first.out.finish_later), /--landing pr .*--deps <IDS of the code tasks> /);
  assert.deepEqual(first.out.receipt, {
    round: 1, earlier_tasks: 0,
    blocs: [
      { bloc: 'Front', volets: ['Front'], destination: { kind: 'pipeline', pipeline: 'full' } },
      { bloc: 'Billing', volets: ['Billing'], destination: { kind: 'wait', note: 'Use Stripe' }, missing: 'Which provider?' },
    ],
  });
  // Kept in the decision the card reads again after a reload.
  const resolved = dbApi.listEvents('rounds-1').filter((e) => e.type === 'permission_resolved').at(-1)!;
  assert.deepEqual(JSON.parse(resolved.payload).decision.updatedInput.receipt, first.out.receipt);

  // The pilot runs round 1: a code task, and a review the chain added.
  dbApi.createTask('r1-front', 'Front', 'rounds.main', { type: 'code', project: 'rounds-pr', creatorMissionId: 'rounds-1' });
  dbApi.createTask('r1-review', 'Review Front', 'rounds.main', {
    type: 'review', project: 'rounds-pr', seriesId: 'rounds-1', parentTaskId: 'r1-front',
  });

  const second = await round('rounds-1', 'tu-r2', { volets: [{ title: 'Billing' }] }, {
    mode: 'kanban-full', roles: {}, blocs: { Billing: { kind: 'pipeline', pipeline: 'full' } },
  });
  assert.deepEqual(second.shown.round, { number: 2, earlier_tasks: 1 });
  assert.equal(second.out.finish_later, undefined);
  assert.match(second.out.commands.at(-1)!, /--type merge --landing pr .*--deps r1-front,<IDS of the code tasks> /);
  assert.equal(second.out.receipt?.round, 2);
  assert.equal(second.out.receipt?.earlier_tasks, 1);
  assert.deepEqual(dbApi.listSeriesPlanRounds('rounds-1').map((r) => r.round), [1, 2]);
});

test('every bloc ready in round 1: the finishing task is created as before', async () => {
  dbApi.createMission('rounds-ready', 'rounds.main', 'job');
  const { out } = await round('rounds-ready', 'tu-ready', { volets: [{ title: 'Front' }] }, {
    mode: 'kanban-full', roles: {}, blocs: { Front: { kind: 'pipeline', pipeline: 'full' } },
  });
  assert.equal(out.finish_later, undefined);
  assert.match(out.commands.at(-1)!, /--type merge --landing pr --base feat\/rounds --deps <IDS of the code tasks> /);
  assert.deepEqual(out.receipt, {
    round: 1, earlier_tasks: 0, blocs: [{ bloc: 'Front', volets: ['Front'], destination: { kind: 'pipeline', pipeline: 'full' } }],
  });
});

test('an answer that does not launch: no command, no landing, no round; the next call is still round 1', async () => {
  dbApi.createMission('rounds-talk', 'rounds.main', 'job');
  const form = {
    volets: [{ title: 'Front' }, { title: 'Billing' }],
    blocs: { Billing: { ready: false, missing: 'Which provider?' } },
  };
  const { out } = await round('rounds-talk', 'tu-talk', form, {
    mode: 'kanban-full', roles: {}, note: 'Split Front in two', launch: false,
    blocs: { Front: { kind: 'pipeline', pipeline: 'code-self' }, Billing: { kind: 'wait', note: 'Use Stripe' } },
  });
  const result = out as Out & { launched?: boolean; note?: string; blocs?: unknown[]; integration?: unknown };
  assert.equal(result.commands, undefined);
  assert.equal(result.launched, false);
  assert.equal(result.note, 'Split Front in two');
  assert.equal(result.integration, undefined);
  assert.equal(result.finish_later, undefined);
  const blocs = [
    { bloc: 'Front', volets: ['Front'], destination: { kind: 'pipeline', pipeline: 'code-self' } },
    { bloc: 'Billing', volets: ['Billing'], destination: { kind: 'wait', note: 'Use Stripe' }, missing: 'Which provider?' },
  ];
  assert.deepEqual(result.blocs, blocs);
  assert.deepEqual(result.receipt, { round: 1, earlier_tasks: 0, launched: false, blocs });
  assert.deepEqual(dbApi.listSeriesPlanRounds('rounds-talk'), []);
  assert.deepEqual(dbApi.listSeriesPlanLandings('rounds-talk'), []);
  assert.deepEqual(dbApi.listTasksBySeries('rounds-talk'), []);

  const next = await round('rounds-talk', 'tu-talk-2', form, {
    mode: 'kanban-full', roles: {}, blocs: { Front: { kind: 'pipeline', pipeline: 'full' } },
  });
  assert.equal(next.shown.round, undefined, 'still round 1');
  assert.equal(next.out.receipt?.round, 1);
  assert.ok(next.out.commands.length > 0);
});

test('`launch` must be a boolean', async () => {
  const { validateSeriesPlanAnswerFor } = await import('./series-plan.js');
  const volets = [{ title: 'Front' }];
  assert.match(String(validateSeriesPlanAnswerFor({ mode: 'kanban-full', roles: {}, launch: 'no' }, volets)), /`launch` is not a boolean/);
  assert.equal(validateSeriesPlanAnswerFor({ mode: 'kanban-full', roles: {}, launch: false }, volets), null);
  assert.equal(validateSeriesPlanAnswerFor({ mode: 'kanban-full', roles: {}, launch: false, blocs: { Front: { kind: 'wait', note: 'x' } } }, volets), null);
});
