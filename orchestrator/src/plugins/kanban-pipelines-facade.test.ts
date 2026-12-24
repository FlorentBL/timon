/**
 * `ctx.kanban.pipelines` and `ctx.approvals` (API 37): refusals first (each
 * method and each register call without its permission, an anonymous
 * request, an account without `kanban-pipelines:manage`), then what a plugin
 * sees and changes (its own pipelines only), the REST routes' error shapes,
 * the approvals filtered by what the caller reads, and the events with their
 * origin.
 */
import { createTestAccount } from '../../tests/helpers/accounts.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-plugin-kanban-pipelines-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { readManifest, PLUGIN_API_VERSION } = await import('./manifest.js');
const { createPluginContext, daemonHost, PluginPermissionError, PluginCallerError } = await import('./context.js');
const { PluginKanbanPipelineError } = await import('./kanban-pipelines-facade.js');
const { runPluginRequest } = await import('./als.js');
const { dbApi } = await import('../db.js');
const { bus } = await import('../bus.js');
const { hashPassword } = await import('../users/password.js');
const { createKanbanPipeline, updateKanbanPipeline } = await import('../kanban-pipelines.js');
const { emitKanbanPipelineEvent } = await import('../kanban-pipeline-events.js');
const { registeredStepKind, registeredProof } = await import('../kanban-step-registry.js');

const ada = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: await hashPassword('ada-secret'), isSuperadmin: false });
const bob = createTestAccount(dbApi, { email: 'bob@example.com', name: 'Bob', passwordHash: await hashPassword('bob-secret'), isSuperadmin: false });

type Who = { id: string; email: string; name: string };
const request = (user: Who, permissions: string[] = []) => ({
  viewer: { id: user.id, isSuperadmin: false, permissions },
  user: { id: user.id, email: user.email, name: user.name, is_superadmin: false },
  ownerUserId: user.id,
});
const asAda = <T>(fn: () => Promise<T>) => runPluginRequest(request(ada, ['kanban-pipelines:manage']), fn);
const asAdaReader = <T>(fn: () => Promise<T>) => runPluginRequest(request(ada), fn);
const asBob = <T>(fn: () => Promise<T>) => runPluginRequest(request(bob, ['kanban-pipelines:manage']), fn);
const anonymous = <T>(fn: () => Promise<T>) => runPluginRequest({ viewer: null, user: undefined, ownerUserId: null }, fn);

async function pluginWith(permissions: string[], id = 'acme-flow') {
  const root = new Context();
  let inner!: Context;
  await root.plugin({ name: `holder-${id}`, apply(ctx: Context) { inner = ctx; } });
  const res = readManifest({ timon: { id, apiVersion: PLUGIN_API_VERSION, permissions } });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.4.0' }, daemonHost(root));
  return { plugin, dispose: () => root.fiber.dispose() };
}

const code = (c: string) => (e: unknown) => e instanceof PluginKanbanPipelineError && e.code === c;
const STEPS = [
  { id: 'code', kind: 'code' as const, role: 'code', on: { pass: 'review' } },
  {
    id: 'review', kind: 'review' as const, role: 'review',
    output: { verdict: { type: 'enum' as const, values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict' as const, field: 'verdict', equals: 'pass' }],
    on: { fail: 'code' }, terminal: true,
  },
];
const KIND = {
  id: 'post_summary', label: 'Post a summary', scope: 'job' as const,
  outputFields: { posted: { type: 'boolean' as const } },
  run: async () => ({ outcome: 'pass' as const, output: { posted: true } }),
};
const PROOF = { id: 'is_true', label: 'Is true', fieldType: 'boolean' as const, check: (v: unknown) => v === true };

test('every method and register call needs its permission, never implied by pipelines:*', async () => {
  const legacy = await pluginWith(['pipelines:read', 'pipelines:write', 'pipelines:run', 'events:subscribe']);
  const p = legacy.plugin;
  await assert.rejects(asAda(() => p.kanban.pipelines.list()), PluginPermissionError);
  await assert.rejects(asAda(() => p.kanban.pipelines.get('full')), PluginPermissionError);
  await assert.rejects(asAda(() => p.kanban.pipelines.create({ name: 'x', steps: STEPS })), PluginPermissionError);
  await assert.rejects(asAda(() => p.kanban.pipelines.update('x', { name: 'y' })), PluginPermissionError);
  await assert.rejects(asAda(() => p.kanban.pipelines.duplicate('full')), PluginPermissionError);
  await assert.rejects(asAda(() => p.kanban.pipelines.delete('x')), PluginPermissionError);
  assert.throws(() => p.kanban.pipelines.registerStepKind(KIND), PluginPermissionError);
  assert.throws(() => p.kanban.pipelines.registerProof(PROOF), PluginPermissionError);
  await assert.rejects(asAda(() => p.approvals.list()), PluginPermissionError);
  assert.throws(() => p.events.on('kanban_pipeline_created', () => {}), PluginPermissionError);
  assert.throws(() => p.events.on('approval_pending', () => {}), PluginPermissionError);
  await legacy.dispose();

  const reader = await pluginWith(['kanban-pipelines:read']);
  assert.ok((await asAda(() => reader.plugin.kanban.pipelines.list())).length >= 3);
  await assert.rejects(asAda(() => reader.plugin.kanban.pipelines.create({ name: 'x', steps: STEPS })), PluginPermissionError);
  assert.throws(() => reader.plugin.kanban.pipelines.registerStepKind(KIND), PluginPermissionError);
  await reader.dispose();
});

test('an anonymous request is refused, and writing in a request needs the account\'s kanban-pipelines:manage', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:write', 'approvals:read']);
  await assert.rejects(anonymous(() => plugin.kanban.pipelines.list()), PluginCallerError);
  await assert.rejects(anonymous(() => plugin.approvals.list()), PluginCallerError);
  await assert.rejects(asAdaReader(() => plugin.kanban.pipelines.create({ name: 'Mine', steps: STEPS })), PluginCallerError);
  // Reading needs no account right beyond the plugin's.
  assert.ok((await asAdaReader(() => plugin.kanban.pipelines.list())).length >= 3);
  await dispose();
});

test('the plugin sees and changes only the pipelines it owns, with the routes\' error shapes', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:write']);
  const other = await pluginWith(['kanban-pipelines:write'], 'other-flow');
  // A person's pipeline: invisible to the plugin, even in that person's request.
  const adas = createKanbanPipeline({ name: 'Ada flow', steps: STEPS }, { id: ada.id, isSuperadmin: false, permissions: [] }, { checkModels: () => [] });

  const mine = await asAda(() => plugin.kanban.pipelines.create({ name: 'Release flow', steps: STEPS }));
  assert.equal(mine.mine, true);
  assert.equal(mine.version, 1);
  assert.equal(dbApi.getKanbanPipeline(mine.id)?.owner_user_id, 'plugin:acme-flow');

  const list = await asAda(() => plugin.kanban.pipelines.list());
  assert.deepEqual(list.map((p) => [p.id, p.builtin, p.mine]), [
    ['full', true, false], ['code-self', true, false], ['code-group', true, false], [mine.id, false, true],
  ]);
  assert.equal(await asAda(() => plugin.kanban.pipelines.get(adas.definition.id)), undefined);
  await assert.rejects(asAda(() => plugin.kanban.pipelines.update(adas.definition.id, { name: 'x' })), code('not_found'));
  assert.equal(await asAda(() => plugin.kanban.pipelines.delete(adas.definition.id)), false);
  // Another plugin's: the same.
  assert.equal(await asAda(() => other.plugin.kanban.pipelines.get(mine.id)), undefined);
  assert.equal(await other.plugin.kanban.pipelines.delete(mine.id), false);
  // A built-in is read-only.
  await assert.rejects(asAda(() => plugin.kanban.pipelines.update('full', { name: 'x' })), code('forbidden'));

  // Optimistic concurrency, like the PATCH route.
  const renamed = await asAda(() => plugin.kanban.pipelines.update(mine.id, { name: 'Renamed', version: 1 }));
  assert.equal(renamed.version, 2);
  await assert.rejects(asAda(() => plugin.kanban.pipelines.update(mine.id, { name: 'Stale', version: 1 })), code('conflict'));

  // A refused definition names the path and the step, never the value.
  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  await assert.rejects(
    asAda(() => plugin.kanban.pipelines.create({ name: 'Bad', steps: [{ ...STEPS[0]!, [secret]: 1 } as never, STEPS[1]!] })),
    (e: unknown) => {
      assert.ok(e instanceof PluginKanbanPipelineError && e.code === 'invalid');
      assert.ok(e.issues.some((i) => i.step === 'code' && i.path.join('.') === 'steps.0'));
      assert.ok(!e.message.includes(secret) && !JSON.stringify(e.issues).includes(secret));
      return true;
    });
  // A plugin never chooses a step's LLM.
  await assert.rejects(asAda(() => plugin.kanban.pipelines.create({
    name: 'Model', steps: [{ ...STEPS[0]!, model: 'any' } as never, STEPS[1]!],
  })), code('denied'));
  // Nor who a person's step waits for: that step waits for the chain's owner.
  const sign = { id: 'sign', kind: 'human' as const, on: { pass: 'review' } };
  const signed = [{ ...STEPS[0]!, on: { pass: 'sign' } }, sign, STEPS[1]!];
  await assert.rejects(asAda(() => plugin.kanban.pipelines.create({
    name: 'Named', steps: signed.map((s) => (s.id === 'sign' ? { ...s, assignee: { user: bob.id } } : s)) as never,
  })), code('denied'));
  const owned = await asAda(() => plugin.kanban.pipelines.create({ name: 'Signed', steps: signed as never }));
  assert.equal(owned.steps[1]!.kind, 'human');
  assert.equal(await asAda(() => plugin.kanban.pipelines.delete(owned.id)), true);

  // A duplicate of a built-in is the plugin's.
  const copy = await asAda(() => plugin.kanban.pipelines.duplicate('full', { name: 'My full' }));
  assert.equal(copy.mine, true);
  assert.equal(await asAda(() => plugin.kanban.pipelines.delete(copy.id)), true);
  await dispose();
  await other.dispose();
});

test('a plugin\'s pipeline takes its steps from the built-in templates, never from a person\'s', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:write'], 'acme-library');
  // The built-ins read with the template of each step.
  const full = await plugin.kanban.pipelines.get('full');
  assert.deepEqual(full?.steps.map((s) => s.template), ['code@1', 'review@1', 'merge@1', 'doc@1']);
  const flow = await plugin.kanban.pipelines.create({
    name: 'From the library',
    steps: [
      { id: 'code', kind: 'code', template: 'code', on: { pass: 'review' } },
      { id: 'review', kind: 'review', template: 'review@1', on: { pass: 'merge', fail: 'code' } },
      { id: 'merge', kind: 'merge', template: 'merge@1', terminal: true },
    ],
  });
  assert.deepEqual(flow.steps.map((s) => [s.template, s.role, s.capabilities]), [
    ['code@1', 'code', undefined], ['review@1', 'review', undefined], ['merge@1', 'merge', undefined],
  ]);
  // A person's template answers as one that does not exist, even in their request.
  const { createStepTemplate } = await import('../kanban-step-templates.js');
  createStepTemplate({
    id: 'ada-review', name: 'Ada review', executor: 'agent', kind: 'review',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  }, { id: ada.id, isSuperadmin: false, permissions: [] }, { checkModels: () => [] });
  await assert.rejects(asAda(() => plugin.kanban.pipelines.create({
    name: 'Borrowed',
    steps: [
      { id: 'code', kind: 'code', template: 'code@1', on: { pass: 'review' } },
      { id: 'review', kind: 'review', template: 'ada-review@1', on: { fail: 'code' }, terminal: true },
    ],
  })), (e: unknown) => {
    assert.ok(e instanceof PluginKanbanPipelineError && e.code === 'invalid');
    assert.ok(e.issues.some((i) => i.step === 'review' && i.path.join('.') === 'steps.1.template'));
    return true;
  });
  await dispose();
});

test('a plugin never allows a remote write, in a job or in a person\'s request', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:write', 'kanban-pipelines:extend'], 'acme-forge');
  plugin.kanban.pipelines.registerStepKind({ ...KIND, id: 'open_mr', writesRemote: true });
  const codeStep = { id: 'code', kind: 'code', role: 'code', terminal: true } as const;
  const mr = { id: 'mr', kind: 'acme-forge:open_mr', scope: 'job', output: { posted: { type: 'boolean' } } } as const;
  // In a job: nobody stands behind the call.
  await assert.rejects(Promise.resolve().then(() => plugin.kanban.pipelines.create({ name: 'MR', steps: [codeStep, mr] })), code('denied'));
  // In a request: the caller's identity is not their consent to what the plugin saves.
  await assert.rejects(asAda(() => plugin.kanban.pipelines.create({ name: 'MR', steps: [codeStep, mr] })), code('denied'));
  // Nor by growing a pipeline it owns, nor by duplicating one.
  const local = await plugin.kanban.pipelines.create({ name: 'Local', steps: [codeStep] });
  await assert.rejects(Promise.resolve().then(() => plugin.kanban.pipelines.update(local.id, { steps: [codeStep, mr] })), code('denied'));
  await assert.rejects(asAda(() => plugin.kanban.pipelines.update(local.id, { steps: [codeStep, mr] })), code('denied'));
  assert.equal((await plugin.kanban.pipelines.get(local.id))?.version, 1);
  assert.equal((await plugin.kanban.pipelines.list()).some((p) => p.mine && p.remoteWrites), false);
  await dispose();
});

test('registered kinds and proofs are namespaced, validated, and go when the plugin unloads', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:extend'], 'acme-notes');
  const offKind = plugin.kanban.pipelines.registerStepKind(KIND);
  plugin.kanban.pipelines.registerProof(PROOF);
  assert.equal(registeredStepKind('acme-notes:post_summary')?.pluginVersion, '1.4.0');
  assert.equal(registeredProof('acme-notes:is_true')?.fieldType, 'boolean');
  assert.throws(() => plugin.kanban.pipelines.registerStepKind(KIND), code('conflict'));
  assert.throws(() => plugin.kanban.pipelines.registerStepKind({ ...KIND, id: 'other', scope: 'part' as never }), code('invalid'));
  assert.throws(() => plugin.kanban.pipelines.registerStepKind({ ...KIND, id: 'norun', run: undefined as never }), code('invalid'));
  offKind();
  assert.equal(registeredStepKind('acme-notes:post_summary'), undefined);
  await dispose();
  assert.equal(registeredProof('acme-notes:is_true'), undefined);
});

/** A code root owned by `owner`, a review closed on it, and its pending approval. */
function pendingApproval(owner: string | null, project: string | null = null): { approvalId: string; rootId: string } {
  const rootId = randomUUID();
  const reviewId = randomUUID();
  dbApi.createTask(rootId, 'Root', 'tester', { type: 'code', ownerUserId: owner, project });
  dbApi.createTask(reviewId, 'Review', 'tester', { type: 'review', deps: [rootId], ownerUserId: owner, project });
  const approvalId = randomUUID();
  dbApi.createChainApproval({ id: approvalId, rootTaskId: rootId, taskId: reviewId, stepId: 'review', iteration: 1 });
  return { approvalId, rootId };
}

test('approvals: a request lists what that account reads, a job what the plugin owns', async () => {
  const { plugin, dispose } = await pluginWith(['approvals:read'], 'acme-inbox');
  const adaApproval = pendingApproval(ada.id);
  const bobApproval = pendingApproval(bob.id);
  const ownApproval = pendingApproval('plugin:acme-inbox');
  const ids = (list: { id: string }[]) => list.map((a) => a.id).sort();
  assert.deepEqual(ids(await asAda(() => plugin.approvals.list())), [adaApproval.approvalId]);
  assert.deepEqual(ids(await asBob(() => plugin.approvals.list())), [bobApproval.approvalId]);
  assert.deepEqual(ids(await plugin.approvals.list()), [ownApproval.approvalId]);
  const [view] = await asAda(() => plugin.approvals.list());
  assert.deepEqual(Object.keys(view!).sort(), ['id', 'iteration', 'kind', 'missionId', 'project', 'requestedAt', 'rootTaskId', 'stepId', 'taskId']);
  assert.equal(view!.kind, 'step');
  await dispose();
});

test('events carry their origin and reach only who may read them', async () => {
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:write', 'approvals:read', 'events:subscribe'], 'acme-sync');
  const pipelineEvents: { kind: string; id: string; origin: { kind: string; id: string | null } }[] = [];
  const approvalEvents: { kind: string; approvalId: string; origin: { kind: string; id: string | null }; status?: string }[] = [];
  plugin.events.on('kanban_pipeline_created', (ev) => { pipelineEvents.push({ kind: ev.kind, id: ev.pipelineId, origin: ev.origin }); });
  plugin.events.on('kanban_pipeline_updated', (ev) => { pipelineEvents.push({ kind: ev.kind, id: ev.pipelineId, origin: ev.origin }); });
  plugin.events.on('approval_pending', (ev) => { approvalEvents.push({ kind: ev.kind, approvalId: ev.approvalId, origin: ev.origin }); });
  plugin.events.on('approval_resolved', (ev) => { approvalEvents.push({ kind: ev.kind, approvalId: ev.approvalId, origin: ev.origin, status: ev.status }); });

  const own = await plugin.kanban.pipelines.create({ name: 'Synced', steps: STEPS });
  // A person's write on the plugin's pipeline (a superadmin in the editor).
  const updated = updateKanbanPipeline(own.id, { name: 'Edited by a person' }, null, { checkModels: () => [] });
  emitKanbanPipelineEvent({ kind: 'kanban_pipeline_updated', pipeline: updated, origin: { kind: 'user', id: ada.id } });
  // A person's own pipeline never reaches the plugin.
  const adas = createKanbanPipeline({ name: 'Private', steps: STEPS }, { id: ada.id, isSuperadmin: false, permissions: [] }, { checkModels: () => [] });
  emitKanbanPipelineEvent({ kind: 'kanban_pipeline_created', pipeline: adas, origin: { kind: 'user', id: ada.id } });

  const own2 = pendingApproval('plugin:acme-sync');
  const foreign = pendingApproval('plugin:someone-else');
  bus.publish({ kind: 'approval_pending', approvalId: own2.approvalId, taskId: own2.rootId, rootId: own2.rootId, stepId: 'review', missionId: null });
  bus.publish({ kind: 'approval_pending', approvalId: foreign.approvalId, taskId: foreign.rootId, rootId: foreign.rootId, stepId: 'review', missionId: null });
  dbApi.resolveChainApproval(own2.approvalId, 'approved', ada.id, null);
  bus.publish({ kind: 'approval_resolved', approvalId: own2.approvalId, taskId: own2.rootId, rootId: own2.rootId, stepId: 'review', missionId: null, status: 'approved' });

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(pipelineEvents, [
    { kind: 'kanban_pipeline_created', id: own.id, origin: { kind: 'plugin', id: 'acme-sync' } },
    { kind: 'kanban_pipeline_updated', id: own.id, origin: { kind: 'user', id: ada.id } },
  ]);
  assert.deepEqual(approvalEvents, [
    { kind: 'approval_pending', approvalId: own2.approvalId, origin: { kind: 'system', id: null } },
    { kind: 'approval_resolved', approvalId: own2.approvalId, origin: { kind: 'user', id: ada.id }, status: 'approved' },
  ]);
  await dispose();
});

test('a step runs in its job owner\'s identity when they may use the plugin, else as the plugin\'s job', async () => {
  const { grantTestPermissions, clearTestPermissions } = await import('../../tests/helpers/accounts.js');
  const { plugin, dispose } = await pluginWith(['kanban-pipelines:extend'], 'acme-owner');
  const seen: (string | undefined)[] = [];
  plugin.kanban.pipelines.registerStepKind({ ...KIND, run: async () => { seen.push(plugin.user()?.id); return { outcome: 'pass', output: { posted: true } }; } });
  const kind = registeredStepKind('acme-owner:post_summary')!;
  const job = { id: 'j', project: null, pipeline: { id: 'p', version: 1 }, parts: [], outputs: {} };
  const step = { stepId: 'summary', config: {}, signal: new AbortController().signal };
  try {
    grantTestPermissions(dbApi, ada.id, ['plugin:acme-owner']);
    await kind.run(step, job, ada.id);
    // Bob may not use the plugin: the step reaches nothing of his.
    await kind.run(step, job, bob.id);
    await kind.run(step, job, null);
    assert.deepEqual(seen, [ada.id, undefined, undefined]);
  } finally {
    clearTestPermissions();
    await dispose();
  }
});
