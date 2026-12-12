/**
 * A series plan answer that names a Kanban pipeline a person wrote: its code
 * task commands carry that id instead of `full`, it is accepted with
 * `kanban-full` only, and the planner refuses one the account answering the
 * card does not see. An answer without the field gives the same commands as
 * before, to the byte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-pipeline-test-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);
await import('../tests/helpers/paid-license.js');

const { requestPermission, resolvePermission, listPending } = await import('./permissions.js');
const { seriesPlanCommands, validateSeriesPlanAnswer } = await import('./series-plan.js');
const { dbApi } = await import('./db.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { createTestAccount, grantTestPermissions } = await import('../tests/helpers/accounts.js');

const steps = [
  { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
  {
    id: 'review', kind: 'review', role: 'review', terminal: true,
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
    on: { fail: 'code' },
  },
];

test('the commands of a plan name its own pipeline on every part, and nothing else changes', () => {
  const volets = [{ title: 'Front' }, { title: 'Core' }];
  const before = seriesPlanCommands({ mode: 'kanban-full', roles: { review: { model: 'opus' } } }, volets);
  const after = seriesPlanCommands({ mode: 'kanban-full', roles: { review: { model: 'opus' } }, pipeline: 'ui-flow' }, volets);
  assert.deepEqual(after, before.map((c) => c.replace('--pipeline full', '--pipeline ui-flow')));
  assert.equal(after.filter((c) => c.includes('--pipeline ui-flow')).length, 2);
});

test('the answer is checked: a pipeline id, kanban-full only for a user pipeline, a built-in matching its mode', () => {
  assert.equal(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, pipeline: 'ui-flow' }), null);
  assert.equal(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, pipeline: 'full' }), null);
  assert.equal(validateSeriesPlanAnswer({ mode: 'kanban-code-self', roles: {}, pipeline: 'code-self' }), null);
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-code-group', roles: {}, pipeline: 'ui-flow' }) ?? '', /needs mode `kanban-full`/);
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, pipeline: 'code-self' }) ?? '', /does not match mode/);
  const secretish = 'sk-ant-api03 NOT AN ID';
  const refusal = validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, pipeline: secretish }) ?? '';
  assert.match(refusal, /not a pipeline id/);
  assert.ok(!refusal.includes(secretish), 'the value sent is not repeated');
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, pipeline: 3 }) ?? '', /not a pipeline id/);
});

test('the planner refuses a pipeline the account answering does not see, and accepts its own', async () => {
  const alice = createTestAccount(dbApi, { email: 'alice@example.test', name: 'Alice', passwordHash: 'x' });
  const bob = createTestAccount(dbApi, { email: 'bob@example.test', name: 'Bob', passwordHash: 'x' });
  for (const user of [alice, bob]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write']);
  const viewer = { id: alice.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(alice.id) };
  createKanbanPipeline({ id: 'alice-flow', name: 'Alice flow', steps }, viewer, { checkModels: () => [] });

  const form = { form: { kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front' }] } };
  async function answer(missionId: string, owner: string, pipeline: string) {
    dbApi.createMission(missionId, 'acme.main', 'pilot', undefined, owner);
    const pending = requestPermission({ mission_id: missionId, agent: 'acme.main', tool_name: 'ask_user', input: form, tool_use_id: `tu-${missionId}` });
    resolvePermission(listPending(missionId)[0]!.id, { behavior: 'allow', updatedInput: { plan: { mode: 'kanban-full', roles: {}, pipeline } } });
    return pending;
  }

  const own = await answer('alice-pilot', alice.id, 'alice-flow');
  assert.equal(own.behavior, 'allow');
  const commands = own.behavior === 'allow' ? (own.updatedInput as { commands: string[] }).commands : [];
  assert.deepEqual(commands, ["timon task create --type code --pipeline alice-flow --title Front --description '<part brief>'"]);

  for (const [mission, pipeline] of [['bob-pilot', 'alice-flow'], ['bob-pilot-2', 'no-such-flow']] as const) {
    const refused = await answer(mission, bob.id, pipeline);
    assert.equal(refused.behavior, 'deny');
    const message = refused.behavior === 'deny' ? refused.message : '';
    assert.match(message, /unknown or not visible/);
    assert.ok(!message.includes(pipeline), 'the id is not repeated');
  }
});

const { planRoles, planGroupRoles, pipelineRoleBindings, validateSeriesPlanForm, usableFormPipelines, groupKindFallbacks } = await import('./series-plan.js');
const { BUILTIN_PIPELINES } = await import('./pipeline-modes.js');

/** A lookup as the planner builds one: the built-ins, then pipelines of the
 *  person's own. `ui-flow`: code then review, the review on its own model. */
const uiFlow = {
  steps: [
    { kind: 'code', role: 'code' },
    { kind: 'review', role: 'review', backend: 'claude', model: 'opus', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' },
  ],
};
/** Its review step runs on the `merge` project role: the dispatcher reads the
 *  series choice of `merge` for it (`stepRoleOf`), never that of `review`. */
const reviewOnMerge = {
  steps: [
    { kind: 'code', role: 'code' },
    { kind: 'review', role: 'merge', model: 'opus' },
    { kind: 'merge', role: 'merge', model: 'haiku' },
  ],
};
/** Its code step runs on the `research` role; its review and doc steps share
 *  the `review` role, each with its own model; a pilot step runs on its kind. */
const shared = {
  steps: [
    { kind: 'code', role: 'research', backend: 'codex' },
    { kind: 'review', role: 'review', model: 'opus', fallbackBackend: 'none' },
    { kind: 'doc', role: 'review', model: 'haiku', fallbackBackend: 'claude' },
    { kind: 'merge', role: 'doc', scope: 'job', createdBy: 'pilot', model: 'ignored' },
  ],
};
const userPipelines: Record<string, { steps: readonly Record<string, string>[] }> = {
  'ui-flow': uiFlow, 'review-on-merge': reviewOnMerge, shared,
};
const lookup = (id: string) => BUILTIN_PIPELINES.find((p) => p.id === id) ?? userPipelines[id] ?? null;

const grouped = [
  { title: 'Filters', group: 'complex' },
  { title: 'Labels', group: 'simple' },
  { title: 'Empty states', group: 'complex' },
];

test('a group runs its parts through its own pipeline, the others through the series one', () => {
  const commands = seriesPlanCommands(
    { mode: 'kanban-full', roles: {}, groups: { complex: { pipeline: 'ui-flow' } } },
    grouped, null, lookup,
  );
  assert.deepEqual(commands, [
    "timon task create --type code --pipeline ui-flow --plan-group complex --title Filters --description '<part brief>'",
    "timon task create --type code --pipeline full --plan-group simple --title Labels --description '<part brief>'",
    "timon task create --type code --pipeline ui-flow --plan-group complex --title 'Empty states' --description '<part brief>'",
  ]);
  const selfMerged = seriesPlanCommands(
    { mode: 'kanban-full', roles: {}, pipeline: 'ui-flow', groups: { simple: { pipeline: 'code-self' } } },
    grouped, null, lookup,
  );
  assert.deepEqual(selfMerged.map((c) => c.split(' --plan-group')[0]), [
    'timon task create --type code --pipeline ui-flow',
    'timon task create --type code --pipeline code-self',
    'timon task create --type code --pipeline ui-flow',
  ]);
});

test('the built-ins give the same commands with the planner lookup as without, to the byte', () => {
  const answers = [
    { mode: 'kanban-full', roles: { review: { model: 'opus' }, doc: { fallbackBackend: 'codex' } } },
    { mode: 'kanban-code-self', roles: { code: { backend: 'claude', model: 'sonnet' } } },
    { mode: 'kanban-code-group', roles: { merge: { model: 'haiku' } }, groups: { simple: { code: { model: 'haiku' } } } },
    { mode: 'kanban-full', roles: {}, pipeline: 'full', groups: { complex: { review: { model: 'opus', fallbackBackend: 'codex' } } } },
  ] as const;
  for (const answer of answers) {
    assert.deepEqual(seriesPlanCommands(answer, grouped, null, lookup), seriesPlanCommands(answer, grouped));
  }
  // And to the very bytes they had before pipelines existed.
  assert.deepEqual(seriesPlanCommands(answers[0], [{ title: 'Front' }], null, lookup), [
    'timon series fallback set --scope doc --backend codex',
    'timon series role set --scope review --model opus',
    "timon task create --type code --pipeline full --title Front --description '<part brief>'",
  ]);
});

test('the roles follow the project role each step runs on, as the dispatcher reads it', () => {
  assert.deepEqual(planRoles('kanban-full', 'ui-flow', lookup), ['orchestrator', 'code', 'review']);
  assert.deepEqual(planRoles('kanban-full', 'full', lookup), ['orchestrator', 'code', 'review', 'merge', 'doc']);
  assert.deepEqual(planRoles('kanban-code-self', undefined, lookup), ['orchestrator', 'code', 'doc']);
  // Without the lookup (or an id it does not know), the earlier `full` roles.
  assert.deepEqual(planRoles('kanban-full', 'ui-flow'), ['orchestrator', 'code', 'review', 'merge', 'doc']);
  // A review step on the `merge` role: no `review` row, one `merge` row.
  assert.deepEqual(planRoles('kanban-full', 'review-on-merge', lookup), ['orchestrator', 'code', 'merge']);
  // A step on `research`, two steps sharing `review`, a pilot step on its kind.
  assert.deepEqual(planRoles('kanban-full', 'shared', lookup), ['orchestrator', 'review', 'merge', 'research']);
  assert.deepEqual(planGroupRoles('kanban-full', undefined, 'ui-flow', lookup), ['code', 'review']);
  assert.deepEqual(planGroupRoles('kanban-full', 'ui-flow', undefined, lookup), ['code', 'review']);
  assert.deepEqual(planGroupRoles('kanban-full', 'ui-flow', 'full', lookup), ['code', 'review', 'merge', 'doc']);
  assert.deepEqual(planGroupRoles('kanban-code-self', undefined, 'full', lookup), ['code', 'review', 'merge', 'doc']);
  assert.deepEqual(planGroupRoles('kanban-full', undefined, 'shared', lookup), ['review', 'merge', 'research']);

  // A role no step runs on is a setting for nothing: refused.
  assert.match(
    validateSeriesPlanAnswer({ mode: 'kanban-full', roles: { merge: { model: 'haiku' } }, pipeline: 'ui-flow' }, [], lookup) ?? '',
    /role `merge` is not a step of the chosen pipeline/,
  );
  assert.match(
    validateSeriesPlanAnswer({ mode: 'kanban-full', roles: { review: { model: 'opus' } }, pipeline: 'review-on-merge' }, [], lookup) ?? '',
    /role `review` is not a step of the chosen pipeline/,
  );
  assert.match(
    validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, groups: { simple: { pipeline: 'ui-flow', doc: { model: 'haiku' } } } }, ['simple'], lookup) ?? '',
    /group `simple`: role `doc` is not a step of the group's pipeline/,
  );
  assert.equal(
    validateSeriesPlanAnswer({ mode: 'kanban-full', roles: { research: { model: 'opus' } }, pipeline: 'shared', groups: { simple: { research: { model: 'haiku' } } } }, ['simple'], lookup),
    null,
  );
  // `research` is never a row of a built-in.
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: { research: { model: 'opus' } } }, [], lookup) ?? '', /outside mode/);
  // A group on `full` under a code-self series may set its reviewer.
  assert.equal(
    validateSeriesPlanAnswer({ mode: 'kanban-code-self', roles: {}, groups: { simple: { pipeline: 'full', review: { model: 'opus' } } } }, ['simple'], lookup),
    null,
  );
  const commands = seriesPlanCommands(
    { mode: 'kanban-full', roles: { review: { model: 'opus' }, merge: { model: 'haiku' } }, pipeline: 'ui-flow', groups: { simple: { pipeline: 'full', merge: { model: 'haiku' } } } },
    [{ title: 'Labels', group: 'simple' }], null, lookup,
  );
  assert.deepEqual(commands.filter((c) => c.startsWith('timon series role set')), [
    'timon series role set --scope review --model opus',
    'timon series role set --scope merge --group simple --model haiku',
  ]);
});

test('a model choice goes on the role a step runs on, its fallback on the kinds that run there', () => {
  // The `merge` row of `review-on-merge` covers its review and merge steps.
  const onMerge = seriesPlanCommands(
    { mode: 'kanban-full', roles: { merge: { model: 'sonnet', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' } }, pipeline: 'review-on-merge' },
    [{ title: 'Front' }], null, lookup,
  );
  assert.deepEqual(onMerge, [
    'timon series fallback set --scope review --backend codex --model gpt-5.5',
    'timon series fallback set --scope merge --backend codex --model gpt-5.5',
    'timon series role set --scope merge --model sonnet',
    "timon task create --type code --pipeline review-on-merge --title Front --description '<part brief>'",
  ]);
  // A group of `shared`: `research` reaches its code step, the `review` row
  // its review and doc steps.
  const inGroup = seriesPlanCommands(
    {
      mode: 'kanban-full', roles: {},
      groups: { simple: { pipeline: 'shared', research: { model: 'gpt-5.5', fallbackBackend: 'claude' }, review: { fallbackBackend: 'none' } } },
    },
    [{ title: 'Labels', group: 'simple' }], null, lookup,
  );
  assert.deepEqual(inGroup.filter((c) => c.startsWith('timon series')), [
    'timon series fallback set --scope review --group simple --backend none',
    'timon series fallback set --scope doc --group simple --backend none',
    'timon series fallback set --scope code --group simple --backend claude',
    'timon series role set --scope research --group simple --model gpt-5.5',
  ]);
});

test('the steps of a pipeline come back with the role each runs on and the models it sets', () => {
  assert.deepEqual(pipelineRoleBindings(uiFlow.steps), [
    { role: 'code', steps: [{ kind: 'code' }] },
    { role: 'review', steps: [{ kind: 'review', backend: 'claude', model: 'opus', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' }] },
  ]);
  assert.deepEqual(pipelineRoleBindings(shared.steps), [
    { role: 'review', steps: [{ kind: 'review', model: 'opus', fallbackBackend: 'none' }, { kind: 'doc', model: 'haiku', fallbackBackend: 'claude' }] },
    // A step the pilot creates runs on its kind and reads no step models.
    { role: 'merge', steps: [{ kind: 'merge' }] },
    { role: 'research', steps: [{ kind: 'code', backend: 'codex' }] },
  ]);
  // A role that is not a task type falls back to the kind, as `stepRoleOf` does.
  assert.deepEqual(pipelineRoleBindings([{ kind: 'review', role: 'security' }]), [{ role: 'review', steps: [{ kind: 'review' }] }]);
  assert.deepEqual(pipelineRoleBindings(BUILTIN_PIPELINES[0]!.steps).map((r) => r.role), ['code', 'review', 'merge', 'doc']);
});

test('a group pipeline is checked: an id, a mode whose parts are chains of their own, never code-group', () => {
  const groups = (pipeline: unknown) => ({ simple: { pipeline } });
  assert.equal(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, groups: groups('ui-flow') }, ['simple']), null);
  assert.equal(validateSeriesPlanAnswer({ mode: 'kanban-code-self', roles: {}, groups: groups('full') }, ['simple']), null);
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, groups: groups('code-group') }, ['simple']) ?? '', /cannot follow `code-group`/);
  assert.match(validateSeriesPlanAnswer({ mode: 'kanban-code-group', roles: {}, groups: groups('full') }, ['simple']) ?? '', /needs mode `kanban-full` or `kanban-code-self`/);
  assert.match(validateSeriesPlanAnswer({ mode: 'sequential-here', roles: {}, groups: groups('full') }, ['simple']) ?? '', /needs mode/);
  const secretish = 'sk-ant-api03 NOT AN ID';
  const refusal = validateSeriesPlanAnswer({ mode: 'kanban-full', roles: {}, groups: groups(secretish) }, ['simple']) ?? '';
  assert.match(refusal, /group `simple`: field `pipeline` is not a pipeline id/);
  assert.ok(!refusal.includes(secretish));
});

test('a form may propose pipelines: their shape is checked, what the account cannot use is dropped', () => {
  const form = (extra: Record<string, unknown>) => ({
    kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front', group: 'ui' }, { title: 'Core' }], ...extra,
  });
  assert.equal(validateSeriesPlanForm(form({ pipeline: 'ui-flow', group_pipelines: { ui: 'code-self' } })), null);
  const secretish = 'sk-ant-api03 NOT AN ID';
  const bad = validateSeriesPlanForm(form({ pipeline: secretish })) ?? '';
  assert.match(bad, /field `pipeline` is not a pipeline id/);
  assert.ok(!bad.includes(secretish));
  assert.match(validateSeriesPlanForm(form({ group_pipelines: { nope: 'full' } })) ?? '', /names a group no part has/);
  assert.match(validateSeriesPlanForm(form({ group_pipelines: { ui: 'code-group' } })) ?? '', /cannot follow `code-group`/);
  assert.match(validateSeriesPlanForm(form({ group_pipelines: ['full'] })) ?? '', /not an object/);

  const usable = (id: string) => id !== 'hidden';
  assert.deepEqual(usableFormPipelines({ pipeline: 'hidden', group_pipelines: { ui: 'ui-flow' } }, usable), { group_pipelines: { ui: 'ui-flow' } });
  assert.deepEqual(usableFormPipelines({ pipeline: 'ui-flow', group_pipelines: { ui: 'hidden', core: 'ui-flow' } }, usable), { pipeline: 'ui-flow' });
  // Under `code-group` every part keeps the series pipeline.
  assert.deepEqual(usableFormPipelines({ pipeline: 'code-group', group_pipelines: { ui: 'full' } }, usable), { pipeline: 'code-group' });
});

test('the planner checks every group pipeline against the account, and hands back the roles and models of each', async () => {
  const carol = createTestAccount(dbApi, { email: 'carol@example.test', name: 'Carol', passwordHash: 'x' });
  const dave = createTestAccount(dbApi, { email: 'dave@example.test', name: 'Dave', passwordHash: 'x' });
  for (const user of [carol, dave]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write']);
  const viewer = { id: carol.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(carol.id) };
  createKanbanPipeline({
    id: 'carol-flow', name: 'Carol flow',
    steps: [{ ...steps[0], model: 'opus' }, { ...steps[1], role: 'merge' }],
  }, viewer, { checkModels: () => [] });

  const form = { form: { kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front', group: 'ui' }, { title: 'Core' }] } };
  async function answer(missionId: string, owner: string, plan: Record<string, unknown>) {
    dbApi.createMission(missionId, 'acme.main', 'pilot', undefined, owner);
    const pending = requestPermission({ mission_id: missionId, agent: 'acme.main', tool_name: 'ask_user', input: form, tool_use_id: `tu-${missionId}` });
    resolvePermission(listPending(missionId)[0]!.id, { behavior: 'allow', updatedInput: { plan } });
    return pending;
  }

  const own = await answer('carol-pilot', carol.id, {
    mode: 'kanban-full', roles: {}, groups: { ui: { pipeline: 'carol-flow', merge: { model: 'sonnet', fallbackBackend: 'codex' } } },
  });
  assert.equal(own.behavior, 'allow');
  const out = own.behavior === 'allow' ? own.updatedInput as { commands: string[]; pipelines?: unknown } : { commands: [] };
  assert.deepEqual(out.commands, [
    'timon series fallback set --scope review --group ui --backend codex',
    'timon series role set --scope merge --group ui --model sonnet',
    "timon task create --type code --pipeline carol-flow --plan-group ui --title Front --description '<part brief>'",
    "timon task create --type code --pipeline full --title Core --description '<part brief>'",
  ]);
  assert.deepEqual(out.pipelines, {
    series: {
      id: 'full',
      roles: ['code', 'review', 'merge', 'doc'].map((role) => ({ role, steps: [{ kind: role }] })),
    },
    groups: { ui: { id: 'carol-flow', roles: [{ role: 'code', steps: [{ kind: 'code', model: 'opus' }] }, { role: 'merge', steps: [{ kind: 'review' }] }] } },
  });

  // A plan that names no pipeline hands back what it did before the field.
  const plain = await answer('carol-pilot-2', carol.id, { mode: 'kanban-full', roles: {} });
  assert.ok(plain.behavior === 'allow' && !('pipelines' in (plain.updatedInput as object)));

  const refused = await answer('dave-pilot', dave.id, { mode: 'kanban-full', roles: {}, groups: { ui: { pipeline: 'carol-flow' } } });
  assert.equal(refused.behavior, 'deny');
  const message = refused.behavior === 'deny' ? refused.message : '';
  assert.match(message, /unknown or not visible/);
  assert.ok(!message.includes('carol-flow'));
});

test('the card opens on the pipelines the agent proposed, only those the account may use', async () => {
  const erin = createTestAccount(dbApi, { email: 'erin@example.test', name: 'Erin', passwordHash: 'x' });
  const frank = createTestAccount(dbApi, { email: 'frank@example.test', name: 'Frank', passwordHash: 'x' });
  for (const user of [erin, frank]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write']);
  const viewer = { id: erin.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(erin.id) };
  createKanbanPipeline({ id: 'erin-flow', name: 'Erin flow', steps }, viewer, { checkModels: () => [] });

  function opened(missionId: string, owner: string): Record<string, unknown> {
    dbApi.createMission(missionId, 'acme.main', 'pilot', undefined, owner);
    void requestPermission({
      mission_id: missionId, agent: 'acme.main', tool_name: 'ask_user', tool_use_id: `tu-${missionId}`,
      input: { form: { kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front', group: 'ui' }], pipeline: 'erin-flow', group_pipelines: { ui: 'code-self' } } },
    });
    const card = listPending(missionId)[0]!;
    const form = (card.input as { form: Record<string, unknown> }).form;
    resolvePermission(card.id, { behavior: 'deny', message: 'done' });
    return form;
  }

  const own = opened('erin-pilot', erin.id);
  assert.equal(own.pipeline, 'erin-flow');
  assert.deepEqual(own.group_pipelines, { ui: 'code-self' });
  // Another account's pipeline is dropped without a word; a built-in stays.
  const other = opened('frank-pilot', frank.id);
  assert.equal('pipeline' in other, false);
  assert.deepEqual(other.group_pipelines, { ui: 'code-self' });
  assert.ok(!JSON.stringify(other).includes('erin-flow'), 'the card never names a pipeline the account does not see');
});

test('a bloc keeps a pipeline the account has, and names one it does not have as not found', async () => {
  const gina = createTestAccount(dbApi, { email: 'gina@example.test', name: 'Gina', passwordHash: 'x' });
  grantTestPermissions(dbApi, gina.id, ['kanban:read', 'kanban:write']);
  const viewer = { id: gina.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(gina.id) };
  // Its fallback names a model the backend's catalogue does not list (yet):
  // the card used to swap such a pipeline for `full` without a word.
  const odd = [{ ...steps[0]!, fallbackBackend: 'codex', fallbackModel: 'gpt-not-listed' }, steps[1]!];
  createKanbanPipeline({ id: 'gina-copy', name: 'Gina copy', steps: odd }, viewer, { checkModels: () => [] });

  dbApi.createMission('gina-pilot', 'acme.main', 'pilot', undefined, gina.id);
  const volets = [{ title: 'Docs' }, { title: 'Core' }, { title: 'UI' }];
  const pending = requestPermission({
    mission_id: 'gina-pilot', agent: 'acme.main', tool_name: 'ask_user', tool_use_id: 'tu-gina-pilot',
    input: { form: { kind: 'series_plan', chantier: 'Feature', volets, blocs: {
      Docs: { destination: 'gina-copy' }, Core: { destination: 'ghost-flow' }, UI: { destination: 'code-self' },
    } } },
  });
  const card = listPending('gina-pilot')[0]!;
  const blocs = (card.input as { form: { blocs: Record<string, unknown> } }).form.blocs;
  assert.deepEqual(blocs, {
    Docs: { destination: 'gina-copy', ready: true },
    Core: { destination: 'full', ready: true, not_found: 'ghost-flow' },
    UI: { destination: 'code-self', ready: true },
  });
  // The answer is still judged: launching on it says why, instead of the
  // card having picked another pipeline for the person.
  resolvePermission(card.id, {
    behavior: 'allow',
    updatedInput: { plan: { mode: 'kanban-full', roles: {}, blocs: { Docs: { kind: 'pipeline', pipeline: 'gina-copy' } } } },
  });
  const decision = await pending;
  assert.equal(decision.behavior, 'deny');
  assert.match(decision.behavior === 'deny' ? decision.message : '', /may not use/);
});

test('a group whose pipeline runs a kind on another role gets the fallback its card shows for that kind', () => {
  // Series `full`: review on `review`, merge on `merge`. The group's
  // `review-on-merge` runs its review on `merge`: the series rule of scope
  // `review` was written for the review role, so the group gets the merge
  // fallback its Merger row shows. Its code and merge map as the series': no rule.
  const remapped = seriesPlanCommands(
    {
      mode: 'kanban-full',
      roles: { review: { fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' }, merge: { fallbackBackend: 'claude', fallbackModel: 'opus' } },
      groups: { ui: { pipeline: 'review-on-merge' } },
    },
    [{ title: 'Front', group: 'ui' }], null, lookup,
  );
  assert.deepEqual(remapped.filter((c) => c.startsWith('timon series')), [
    'timon series fallback set --scope review --backend codex --model gpt-5.5',
    'timon series fallback set --scope merge --backend claude --model opus',
    'timon series fallback set --scope review --group ui --backend claude --model opus',
  ]);

  // A fallback of the group's own for the role: its kinds, nothing more.
  const overridden = seriesPlanCommands(
    {
      mode: 'kanban-full',
      roles: { review: { fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' }, merge: { fallbackBackend: 'claude', fallbackModel: 'opus' } },
      groups: { ui: { pipeline: 'review-on-merge', merge: { fallbackBackend: 'grok' } } },
    },
    [{ title: 'Front', group: 'ui' }], null, lookup,
  );
  assert.deepEqual(overridden.filter((c) => c.includes('--group')), [
    'timon series fallback set --scope review --group ui --backend grok',
    'timon series fallback set --scope merge --group ui --backend grok',
  ]);

  // The other way: a series on `review-on-merge` writes its merge fallback on
  // scope review; a group on `full` shows no review fallback (the series has
  // no Reviewer row), which no rule can say: the card is told, no command.
  const series = seriesPlanCommands(
    { mode: 'kanban-full', pipeline: 'review-on-merge', roles: { merge: { fallbackBackend: 'codex' } }, groups: { simple: { pipeline: 'full' } } },
    [{ title: 'Labels', group: 'simple' }], null, lookup,
  );
  assert.deepEqual(series.filter((c) => c.includes('--group')), []);
  const steps = lookup('review-on-merge')!.steps;
  assert.deepEqual(
    groupKindFallbacks(['orchestrator', 'code', 'merge'], steps, { merge: { fallbackBackend: 'codex' } }, ['code', 'review', 'merge', 'doc'], null, {}),
    { set: [], unsure: ['review'] },
  );
  // A group pick for its Reviewer settles it.
  assert.deepEqual(
    groupKindFallbacks(['orchestrator', 'code', 'merge'], steps, { merge: { fallbackBackend: 'codex' } }, ['code', 'review', 'merge', 'doc'], null, { review: { fallbackBackend: 'claude' } }),
    { set: [], unsure: [] },
  );
});

test('built-in groups under a built-in series add no fallback command', () => {
  const answer = {
    mode: 'kanban-code-self' as const,
    roles: { code: { fallbackBackend: 'codex' } },
    groups: { simple: { pipeline: 'full', review: { model: 'opus' } } },
  };
  assert.deepEqual(seriesPlanCommands(answer, [{ title: 'A', group: 'simple' }], null, lookup).filter((c) => c.startsWith('timon series fallback')), [
    'timon series fallback set --scope code --backend codex',
  ]);
});

test('a pipeline is offered and accepted only where an agent of the job\'s project runs each step', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { agentDir, agentConfig } = await import('./paths.js');
  const { execFileSync } = await import('node:child_process');
  // A named agent runs only in its project's Git repository: both projects share one.
  const repo = join(TMP_HOME, 'plan-repo');
  execFileSync('git', ['init', '-q', repo]);
  for (const [name, project] of [['plan.main', 'planacme'], ['plan.tester', 'planacme'], ['plan.other', 'planother']] as const) {
    mkdirSync(agentDir(name), { recursive: true });
    writeFileSync(agentConfig(name), JSON.stringify({ name, project, cwd: repo }));
  }
  for (const slug of ['planacme', 'planother']) dbApi.upsertProject(slug, { cwd: repo });
  const withAgent = (step: string, agent: string) => steps.map((s) => (s.id === step ? { ...s, agent } : s));
  createKanbanPipeline({ id: 'in-flow', name: 'In', steps: withAgent('review', 'plan.tester') }, null, { checkModels: () => [] });
  createKanbanPipeline({ id: 'out-flow', name: 'Out', steps: withAgent('review', 'plan.other') }, null, { checkModels: () => [] });
  createKanbanPipeline({ id: 'coder-flow', name: 'Coder', steps: withAgent('code', 'plan.tester') }, null, { checkModels: () => [] });

  const form = { form: { kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front' }] } };
  let n = 0;
  function open(): { form: Record<string, unknown>; answer: (pipeline: string) => void; pending: ReturnType<typeof requestPermission> } {
    const missionId = `plan-avail-${n++}`;
    dbApi.createMission(missionId, 'plan.main', 'pilot');
    const pending = requestPermission({ mission_id: missionId, agent: 'plan.main', tool_name: 'ask_user', input: form, tool_use_id: `tu-${missionId}` });
    const card = listPending(missionId)[0]!;
    return {
      form: (card.input as { form: Record<string, unknown> }).form,
      answer: (pipeline) => resolvePermission(card.id, { behavior: 'allow', updatedInput: { plan: { mode: 'kanban-full', roles: {}, pipeline } } }),
      pending,
    };
  }

  // The card knows which pipelines cannot run in the job's project, and why.
  const card = open();
  assert.deepEqual((card.form.pipeline_availability as Record<string, unknown>)['out-flow'],
    { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'plan.other' });
  assert.equal('in-flow' in (card.form.pipeline_availability as Record<string, unknown>), false);
  card.answer('in-flow');
  assert.equal((await card.pending).behavior, 'allow');

  const out = open();
  out.answer('out-flow');
  const refused = await out.pending;
  assert.equal(refused.behavior, 'deny');
  const message = refused.behavior === 'deny' ? refused.message : '';
  assert.match(message, /not available in this project: plan\.other, who runs the review step, is not in this project/);
  assert.ok(!message.includes('out-flow'), 'the id sent is not repeated');

  // A named code agent rides on the plan's code tasks.
  const coder = open();
  coder.answer('coder-flow');
  const allowed = await coder.pending;
  const commands = allowed.behavior === 'allow' ? (allowed.updatedInput as { commands: string[] }).commands : [];
  assert.deepEqual(commands, ["timon task create --type code --pipeline coder-flow --agent plan.tester --title Front --description '<part brief>'"]);
});
