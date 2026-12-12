/**
 * Slice 12a: the planner starts from blocs, one destination per bloc. A form
 * may propose blocs; an answer may send each bloc to a pipeline, to this
 * mission, to a new mission, or hold it back. The commands cover the ready
 * blocs only, the held ones come back with the person's note, and a form or
 * an answer in the earlier shape behaves as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-blocs-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);
await import('../tests/helpers/paid-license.js');

const {
  validateSeriesPlanForm, validateSeriesPlanAnswerFor, resolveFormBlocs, defaultBlocDestination, planBlocNames,
  blocPlanView, blocPlanCommands, completeAnswerBlocs,
} = await import('./series-plan.js');
const { requestPermission, resolvePermission, listPending } = await import('./permissions.js');
const { dbApi } = await import('./db.js');
const { createTestAccount } = await import('../tests/helpers/accounts.js');

type Volet = { title: string; group?: string };
const volets: Volet[] = [
  { title: 'Filters', group: 'ui' },
  { title: 'Labels', group: 'ui' },
  { title: 'Schema' },
  { title: 'Docs' },
  { title: 'Billing' },
];
const form = (extra: Record<string, unknown> = {}) => ({ kind: 'series_plan', chantier: 'Feature', volets, ...extra });

test('a bloc is a part\'s group, else its title', () => {
  assert.deepEqual(planBlocNames(volets), ['ui', 'Schema', 'Docs', 'Billing']);
});

test('form: blocs are checked; the earlier shape is unchanged', () => {
  assert.equal(validateSeriesPlanForm(form()), null);
  assert.equal(validateSeriesPlanForm(form({ group_pipelines: { ui: 'code-self' } })), null);
  assert.equal(validateSeriesPlanForm(form({
    blocs: {
      ui: { reason: 'Same screen', destination: 'full' },
      Schema: { destination: 'here' },
      Docs: { destination: 'new-mission' },
      Billing: { ready: false, missing: 'Which provider?' },
    },
  })), null);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ghost: {} } }))), /names a bloc no part has/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ui: { color: 'red' } } }))), /`color` is unknown/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ui: { destination: 'code-group' } } }))), /cannot follow `code-group`/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ui: { destination: 'NOT AN ID' } } }))), /neither `here`/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ui: { ready: 'yes' } } }))), /`ready` is not a boolean/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: { ui: { missing: 'a\nb' } } }))), /control character/);
  assert.match(String(validateSeriesPlanForm(form({ blocs: [] }))), /`blocs` is not an object/);
});

test('form: twelve single-task blocs are accepted, grouped or not', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => ({ title: `Part ${i}` }));
  const blocs = Object.fromEntries(twelve.map((v) => [v.title, { destination: 'full' }]));
  assert.equal(validateSeriesPlanForm({ kind: 'series_plan', chantier: 'Big', volets: twelve, blocs }), null);
  const grouped = twelve.map((v, i) => ({ ...v, group: `b${i}` }));
  assert.equal(validateSeriesPlanForm({ kind: 'series_plan', chantier: 'Big', volets: grouped }), null);
});

test('a bloc with no proposed destination gets the saved default, else full', () => {
  assert.equal(defaultBlocDestination(null), 'full');
  assert.equal(defaultBlocDestination('sequential-here'), 'here');
  assert.equal(defaultBlocDestination('sequential-new-mission'), 'new-mission');
  assert.equal(defaultBlocDestination('kanban-code-self'), 'code-self');
  // A bloc cannot ask for the grouped merge of the whole job.
  assert.equal(defaultBlocDestination('kanban-code-group'), 'full');

  const resolved = resolveFormBlocs(
    { volets, blocs: { Schema: { destination: 'here' }, Billing: { ready: false, missing: 'Which provider?' }, Docs: { destination: 'hidden' } },
      group_pipelines: { ui: 'code-self' } },
    'new-mission',
    (id) => id !== 'hidden',
  );
  assert.deepEqual(resolved, {
    ui: { destination: 'code-self', ready: true },
    Schema: { destination: 'here', ready: true },
    // A pipeline the account does not have falls back, named as not found.
    Docs: { destination: 'new-mission', ready: true, not_found: 'hidden' },
    Billing: { destination: 'new-mission', ready: false, missing: 'Which provider?' },
  });
  // The card's own output reads the same again.
  assert.deepEqual(resolveFormBlocs({ volets, blocs: resolved }, 'full'), resolved);
});

test('answer: unknown bloc, bad destination and a wait bloc with models are refused', () => {
  const check = (plan: Record<string, unknown>) => validateSeriesPlanAnswerFor({ mode: 'kanban-full', roles: {}, ...plan }, volets);
  assert.equal(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'full' } } }), null);
  assert.match(String(check({ blocs: { ghost: { kind: 'here' } } })), /unknown bloc: ghost/);
  assert.match(String(check({ blocs: { ui: { kind: 'elsewhere' } } })), /`kind` must be one of/);
  assert.match(String(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'code-group' } } })), /cannot follow `code-group`/);
  assert.match(String(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'sk-ant SECRET' } } })), /not a pipeline id/);
  assert.match(String(check({ blocs: { ui: { kind: 'here', pipeline: 'full' } } })), /`pipeline` is unknown/);
  assert.match(String(check({ blocs: { ui: { kind: 'wait' } }, groups: { ui: { code: { model: 'opus' } } } })), /waits: it carries no models/);
  assert.match(String(check({ blocs: { ui: { kind: 'here' } }, groups: { ui: { code: { model: 'opus' } } } })), /sets no models/);
  assert.match(String(check({ blocs: { ui: { kind: 'new-mission' } }, groups: { ui: { code: { model: 'opus' } } } })), /`mission` model only/);
  assert.match(String(check({ blocs: { ui: { kind: 'new-mission' } }, groups: { ui: { mission: { fallbackBackend: 'codex' } } } })), /takes a backend and a model/);
  assert.match(String(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'full' } }, groups: { ui: { mission: { model: 'opus' } } } })), /does not go to one/);
  assert.match(String(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'full' } }, groups: { ui: { pipeline: 'code-self' } } })), /cannot name another/);
  assert.equal(check({ blocs: { ui: { kind: 'wait', note: 'Use Stripe' } }, groups: { ui: {} } }), null);
  // The grouped plan it runs as is checked too: a role its pipeline never runs.
  assert.match(String(check({ blocs: { ui: { kind: 'pipeline', pipeline: 'code-self' } }, groups: { ui: { review: { model: 'opus' } } } })), /not a step of the group's pipeline/);
  // No Kanban bloc: a coder's model would be set for nothing.
  const allHere = Object.fromEntries(planBlocNames(volets).map((n) => [n, { kind: 'here' }]));
  assert.match(String(check({ blocs: allHere, roles: { code: { model: 'opus' } } })), /outside mode `sequential-here`/);
});

test('commands cover the ready blocs, bloc by bloc; held ones come back with the note', () => {
  const plan = {
    mode: 'kanban-full' as const,
    roles: { orchestrator: { fallbackBackend: 'codex' } },
    groups: { ui: { code: { model: 'haiku' } }, Docs: { mission: { backend: 'claude', model: 'sonnet' } } },
    blocs: completeAnswerBlocs({
      ui: { kind: 'pipeline', pipeline: 'full' },
      Schema: { kind: 'pipeline', pipeline: 'code-self' },
      Docs: { kind: 'new-mission' },
      Billing: { kind: 'wait', note: 'Use Stripe' },
    }, planBlocNames(volets)),
  };
  assert.equal(validateSeriesPlanAnswerFor(plan, volets), null);
  const view = blocPlanView(plan, volets);
  const out = blocPlanCommands(view, volets, null, undefined, 'acme.main', { Billing: { destination: 'full', ready: false, missing: 'Which provider?' } }, plan);
  assert.deepEqual(out.commands, [
    'timon series fallback set --scope orchestrator --backend codex',
    'timon series role set --scope code --group ui --model haiku',
    "timon task create --type code --pipeline full --plan-group ui --title Filters --description '<part brief>'",
    "timon task create --type code --pipeline full --plan-group ui --title Labels --description '<part brief>'",
    "timon task create --type code --pipeline code-self --plan-group Schema --title Schema --description '<part brief>'",
    "timon spawn acme.main '<brief of the bloc>' --title Docs --backend claude --model sonnet",
  ]);
  assert.deepEqual(out.here, []);
  assert.deepEqual(out.waiting, [{ bloc: 'Billing', volets: ['Billing'], missing: 'Which provider?', note: 'Use Stripe' }]);
  assert.equal(out.finishLater, undefined, 'no landing, no finishing task');
});

test('a single-task bloc on full with no models carries no plan group', () => {
  const plan = { mode: 'kanban-full' as const, roles: {}, blocs: { Schema: { kind: 'pipeline' as const, pipeline: 'full' } } };
  const one = [{ title: 'Schema' }];
  const out = blocPlanCommands(blocPlanView(plan, one), one, null, undefined, 'acme.main');
  assert.deepEqual(out.commands, ["timon task create --type code --pipeline full --title Schema --description '<part brief>'"]);
});

test('a long part title follows its pipeline without a plan group, and cannot carry models', () => {
  const long = [{ title: 'x'.repeat(80) }];
  const name = long[0]!.title;
  const plan = { mode: 'kanban-full' as const, roles: {}, blocs: { [name]: { kind: 'pipeline' as const, pipeline: 'code-self' } } };
  const out = blocPlanCommands(blocPlanView(plan, long), long, null, undefined, 'acme.main');
  assert.deepEqual(out.commands, [`timon task create --type code --pipeline code-self --title ${name} --description '<part brief>'`]);
  assert.match(String(validateSeriesPlanAnswerFor({ ...plan, groups: { [name]: { code: { model: 'opus' } } } }, long)), /cannot carry models of its own/);
});

test('while a bloc waits, the finishing task is held back and handed over', () => {
  const plan = {
    mode: 'kanban-full' as const, roles: {},
    blocs: completeAnswerBlocs({ ui: { kind: 'pipeline', pipeline: 'full' } }, planBlocNames(volets), {
      Schema: { destination: 'here', ready: true }, Docs: { destination: 'full', ready: false }, Billing: { destination: 'full', ready: false },
    }),
  };
  const landing = { branch: 'feat/x', chantier: 'Feature' };
  const out = blocPlanCommands(blocPlanView(plan, volets), volets, landing, undefined, 'acme.main', {}, plan);
  assert.ok(!out.commands.some((c) => c.includes('--landing pr')), 'no finishing task yet');
  assert.match(String(out.finishLater), /--landing pr --base feat\/x --deps <IDS of the code tasks>/);
  assert.ok(out.commands.includes('timon pr branch feat/x'), 'the work coded here gets the branch');
  assert.deepEqual(out.here, [{ bloc: 'Schema', volets: ['Schema'] }]);
  assert.deepEqual(out.waiting.map((w) => w.bloc), ['Docs', 'Billing']);
});

/* Through the planner, as the card's answer reaches the agent. */
const account = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: 'x', isSuperadmin: false });

async function answer(missionId: string, input: Record<string, unknown>, plan: Record<string, unknown>) {
  const pending = requestPermission({ mission_id: missionId, agent: 'acme.main', tool_name: 'ask_user', input: { form: input }, tool_use_id: `tu-${missionId}` });
  const card = listPending(missionId)[0];
  assert.ok(card, 'a card opened');
  resolvePermission(card.id, { behavior: 'allow', updatedInput: { plan } });
  return pending;
}

test('the earlier shape: same result, no field of the blocs', async () => {
  dbApi.createMission('old-shape', 'acme.main', 'pilot');
  const decision = await answer('old-shape', form({ group_pipelines: { ui: 'code-self' } }), {
    mode: 'kanban-full', roles: {}, groups: { ui: { pipeline: 'code-self' } },
  });
  assert.equal(decision.behavior, 'allow');
  const out = (decision as { updatedInput: Record<string, unknown> }).updatedInput;
  assert.deepEqual(Object.keys(out).sort(), ['commands', 'pipelines', 'plan']);
  assert.equal((out.commands as string[]).length, 5);
});

test('an answer with blocs: ready blocs get commands, the others wait with the note', async () => {
  dbApi.createMission('blocs-pilot', 'acme.main', 'pilot');
  const decision = await answer('blocs-pilot', form({
    blocs: { Billing: { ready: false, missing: 'Which provider?' }, Schema: { destination: 'here' } },
  }), {
    mode: 'kanban-full', roles: {},
    blocs: { Docs: { kind: 'wait', note: 'Write it after the release' } },
  });
  assert.equal(decision.behavior, 'allow');
  const out = (decision as { updatedInput: { plan: { blocs: Record<string, unknown> }; commands: string[]; here: unknown; waiting: unknown } }).updatedInput;
  // Every bloc is named in the plan handed back: proposals fill the gaps.
  assert.deepEqual(out.plan.blocs, {
    ui: { kind: 'pipeline', pipeline: 'full' }, Schema: { kind: 'here' },
    Docs: { kind: 'wait', note: 'Write it after the release' }, Billing: { kind: 'wait' },
  });
  assert.deepEqual(out.commands, [
    "timon task create --type code --pipeline full --plan-group ui --title Filters --description '<part brief>'",
    "timon task create --type code --pipeline full --plan-group ui --title Labels --description '<part brief>'",
  ]);
  assert.deepEqual(out.here, [{ bloc: 'Schema', volets: ['Schema'] }]);
  assert.deepEqual(out.waiting, [
    { bloc: 'Docs', volets: ['Docs'], note: 'Write it after the release' },
    { bloc: 'Billing', volets: ['Billing'], missing: 'Which provider?' },
  ]);
});

test('an unknown or unusable pipeline for a bloc is refused, its id not repeated', async () => {
  dbApi.createMission('blocs-unknown', 'acme.main', 'pilot', undefined, account.id);
  const decision = await answer('blocs-unknown', form(), { mode: 'kanban-full', roles: {}, blocs: { ui: { kind: 'pipeline', pipeline: 'no-such-flow' } } });
  assert.equal(decision.behavior, 'deny');
  const message = decision.behavior === 'deny' ? decision.message : '';
  assert.match(message, /unknown or not visible/);
  assert.ok(!message.includes('no-such-flow'));

  dbApi.createMission('blocs-ghost', 'acme.main', 'pilot');
  const ghost = await answer('blocs-ghost', form(), { mode: 'kanban-full', roles: {}, blocs: { ghost: { kind: 'here' } } });
  assert.equal(ghost.behavior, 'deny');
  assert.match(ghost.behavior === 'deny' ? ghost.message : '', /unknown bloc: ghost/);
});

test('the card opens with every bloc filled, the default from the saved plan', async () => {
  dbApi.userSeriesPlanDefaultSet(account.id, { mode: 'kanban-code-self', primaryPresetId: null, fallbackPresetId: null, skipDialog: false });
  dbApi.createMission('blocs-card', 'acme.main', 'pilot', undefined, account.id);
  void requestPermission({
    mission_id: 'blocs-card', agent: 'acme.main', tool_name: 'ask_user', tool_use_id: 'tu-blocs-card',
    input: { form: form({ blocs: { Schema: { destination: 'here', reason: 'Tiny' } } }) },
  });
  const card = listPending('blocs-card')[0]!;
  const shown = (card.input as { form: { blocs: Record<string, { destination: string }> } }).form.blocs;
  assert.equal(shown.ui!.destination, 'code-self');
  assert.deepEqual(shown.Schema, { destination: 'here', ready: true, reason: 'Tiny' });
  resolvePermission(card.id, { behavior: 'deny', message: 'test over' });
});

test('skip the dialog: answered at once only when every bloc is ready', async () => {
  dbApi.userSeriesPlanDefaultSet(account.id, { mode: 'kanban-full', primaryPresetId: null, fallbackPresetId: null, skipDialog: true });
  dbApi.createMission('skip-ready', 'acme.main', 'pilot', undefined, account.id);
  const ready = await requestPermission({
    mission_id: 'skip-ready', agent: 'acme.main', tool_name: 'ask_user', tool_use_id: 'tu-skip-ready',
    input: { form: form({ blocs: { Schema: { destination: 'here' } } }) },
  });
  assert.equal(ready.behavior, 'allow');
  assert.equal(listPending('skip-ready').length, 0);
  const out = (ready as { updatedInput: { plan: { blocs: Record<string, { kind: string }> }; here: unknown; waiting: unknown[] } }).updatedInput;
  assert.equal(out.plan.blocs.Schema!.kind, 'here');
  assert.equal(out.plan.blocs.ui!.kind, 'pipeline');
  assert.deepEqual(out.waiting, []);

  dbApi.createMission('skip-held', 'acme.main', 'pilot', undefined, account.id);
  void requestPermission({
    mission_id: 'skip-held', agent: 'acme.main', tool_name: 'ask_user', tool_use_id: 'tu-skip-held',
    input: { form: form({ blocs: { Billing: { ready: false, missing: 'Which provider?' } } }) },
  });
  assert.equal(listPending('skip-held').length, 1, 'one held bloc opens the dialog');
});
