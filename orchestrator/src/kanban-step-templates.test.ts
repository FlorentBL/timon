/**
 * Tests of the Kanban step library (`kanban-step-templates.ts`,
 * `step-template-definition.ts`): the template schema, the built-in templates
 * the built-in pipelines come from, the store (versions, visibility, owner
 * writes, duplicate, delete refused while a pipeline uses the template), a
 * pipeline step resolved from a template (overrides, added contract), the
 * chain freezing the resolved steps, and a template that no longer resolves
 * making the pipeline unavailable and its root blocked at first start.
 *
 * `npm test -- src/kanban-step-templates.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-step-templates-test-'));
await import('../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../tests/helpers/accounts.js');
const { db, dbApi } = await import('./db.js');
const { BUILTIN_PIPELINES, definitionFor, withBuiltinTemplateRefs } = await import('./pipeline-modes.js');
const { capabilitiesOf, pipelineDefinitionSchema } = await import('./pipeline-definition.js');
const {
  BUILTIN_STEP_TEMPLATES, resolveStepTemplates, stepTemplateSchema,
} = await import('./step-template-definition.js');
const {
  createStepTemplate, deleteStepTemplate, duplicateStepTemplate, getStepTemplate, listStepTemplates,
  stepTemplateLookup, unresolvedTemplateStep, updateStepTemplate, validateStepTemplate,
} = await import('./kanban-step-templates.js');
const {
  KanbanPipelineError, createKanbanPipeline, duplicateKanbanPipeline, getKanbanPipeline, updateKanbanPipeline,
} = await import('./kanban-pipelines.js');
const { pipelineUnavailable, describePipelineUnavailable } = await import('./pipeline-step-runner.js');
const { pendingRootDefinitionOf, pendingRootOf } = await import('./user-pipeline-step.js');
const { blockIfPipelineUnresolved } = await import('./dispatcher.js');
const { decodeDaemonMessage } = await import('./daemon-message.js');
const { freezePipelineCopy } = await import('./pipeline-chain.js');
type Viewer = import('./db.js').DbViewer;

const alice = createTestAccount(dbApi, { email: 'alice@example.test', name: 'Alice', passwordHash: 'x' });
const bob = createTestAccount(dbApi, { email: 'bob@example.test', name: 'Bob', passwordHash: 'x' });
const auditor = createTestAccount(dbApi, { email: 'auditor@example.test', name: 'Auditor', passwordHash: 'x' });
grantTestPermissions(dbApi, auditor.id, ['tasks:read:all']);
const viewerOf = (id: string, isSuperadmin = false): Viewer => ({ id, isSuperadmin, permissions: dbApi.listPermissionsForUser(id) });
const A = () => viewerOf(alice.id);
const B = () => viewerOf(bob.id);
const admin: Viewer = { id: 'admin', isSuperadmin: true };

/** Accepts any LLM id: the catalogue of a test home is not the point here. */
const opts = { checkModels: () => [], now: () => 1000 };

function refused(fn: () => unknown, code: string, pattern?: RegExp): InstanceType<typeof KanbanPipelineError> {
  try { fn(); } catch (error) {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, code, error.message);
    if (pattern) assert.match(error.message, pattern);
    return error;
  }
  assert.fail(`expected a ${code} refusal`);
}

function reset(): void {
  db.exec('DELETE FROM kanban_pipelines');
  db.exec('DELETE FROM kanban_step_templates');
}

/** A security review an account writes once and reuses. */
function securityReview(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'security-review', name: 'Security review', icon: 'shield', description: 'Looks for injection and secrets.',
    executor: 'agent', kind: 'review', instructions: 'Check for injection, secrets in logs, missing auth.',
    model: 'some-model', backend: 'claude',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] }, threats: { type: 'list', required: false } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
    ...extra,
  };
}

/** code → <template review> → merge. */
function stepsWith(review: Record<string, unknown>): unknown[] {
  return [
    { id: 'code', template: 'code@1', on: { pass: 'audit' } },
    { id: 'audit', on: { pass: 'merge', fail: 'code' }, ...review },
    { id: 'merge', template: 'merge@1', terminal: true },
  ];
}

// ── Schema and built-ins ────────────────────────────────────────────────────

test('the built-in templates are the steps of full, and every built-in step is what its template resolves to', () => {
  assert.deepEqual(BUILTIN_STEP_TEMPLATES.map((t) => [t.id, t.version, t.kind, t.runner?.role, t.capabilities]), [
    ['code', 1, 'code', 'code', ['writes_worktree']],
    ['review', 1, 'review', 'review', ['none']],
    ['merge', 1, 'merge', 'merge', ['merges_branch']],
    ['doc', 1, 'doc', 'doc', ['none']],
  ]);
  for (const t of BUILTIN_STEP_TEMPLATES) assert.deepEqual(stepTemplateSchema.parse(structuredClone(t)), t, t.id);
  for (const def of BUILTIN_PIPELINES.map(withBuiltinTemplateRefs)) {
    for (const step of def.steps) {
      assert.equal(step.template, `${step.kind}@1`, `${def.id}.${step.id}`);
      // Resolving the bare reference with the step's own place in the graph
      // and its added contract gives the step back, field for field.
      const bare = {
        id: step.id, template: step.template, on: step.on, terminal: step.terminal, scope: step.scope, createdBy: step.createdBy,
        maxIterations: step.maxIterations, output: step.output, proof: step.proof,
      };
      const { raw, issues } = resolveStepTemplates({ steps: [bare] }, stepTemplateLookup(null));
      assert.deepEqual(issues, []);
      const resolved = (raw as { steps: Record<string, unknown>[] }).steps[0]!;
      const parsed = pipelineDefinitionSchema.shape.steps.element.parse(resolved);
      assert.deepEqual(parsed, step, `${def.id}.${step.id}`);
    }
  }
});

test('the built-ins are frozen and still parse as they are', () => {
  assert.throws(() => { (BUILTIN_STEP_TEMPLATES[0] as { name: string }).name = 'x'; }, TypeError);
  for (const def of BUILTIN_PIPELINES) assert.equal(pipelineDefinitionSchema.safeParse(structuredClone(def)).success, true, def.id);
  for (const def of BUILTIN_PIPELINES.map(withBuiltinTemplateRefs)) {
    assert.equal(pipelineDefinitionSchema.safeParse(def).success, true, def.id);
  }
});

/** sha256 of each version-1 built-in as a chain root freezes it, taken before
 *  the step library existed: a chain started on a built-in since slice 0
 *  holds these bytes, and a new one must hold the same. */
const BUILTIN_V1_FROZEN_SHA256: Record<string, string> = {
  full: '9c24bd22d457cc3b08d7c8a4b67fb591c3faba7a35b5ef82f906c90a2ba5d255',
  'code-self': '22ba2c36a14f3004ce3b8334423a6b3cec6fae79a5e3fc94ef44b6ddae068b37',
  'code-group': '88b684b24f8bfe69530474cdf988283a4729d931f97f1fa083c015634c1d4301',
};

test('a built-in root freezes the version-1 bytes it always froze, without template references', () => {
  reset();
  for (const pipeline of Object.keys(BUILTIN_V1_FROZEN_SHA256)) {
    const id = randomUUID();
    dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline, ownerUserId: alice.id });
    // The dispatcher's own path: the pending read, then the first start.
    const missionId = randomUUID();
    dbApi.createMission(missionId, 'worker', 'built-in root', undefined, alice.id);
    dbApi.assignTaskMission(id, missionId, undefined, pendingRootDefinitionOf(dbApi.getTask(id)!));
    const stored = dbApi.getChainPipeline(id)!;
    assert.equal(createHash('sha256').update(stored.definition).digest('hex'), BUILTIN_V1_FROZEN_SHA256[pipeline], pipeline);
    assert.doesNotMatch(stored.definition, /"template"/, pipeline);
    // What a person or a plugin reads names the templates all the same.
    assert.ok(getKanbanPipeline(pipeline, A())!.definition.steps.every((s) => s.template === `${s.kind}@1`), pipeline);
  }
});

test('capabilities follow the kind and the proofs, unless the step carries its template\'s', () => {
  assert.deepEqual(capabilitiesOf({ kind: 'code', proof: [] }), ['writes_worktree']);
  assert.deepEqual(capabilitiesOf({ kind: 'code', proof: [{ id: 'merged_sha' }] }), ['writes_worktree', 'merges_branch']);
  assert.deepEqual(capabilitiesOf({ kind: 'merge', proof: [{ id: 'merged_sha' }] }), ['merges_branch']);
  assert.deepEqual(capabilitiesOf({ kind: 'open_pr', proof: [] }), ['opens_pr']);
  assert.deepEqual(capabilitiesOf({ kind: 'review', proof: [] }), ['none']);
  assert.deepEqual(capabilitiesOf({ kind: 'review', proof: [], capabilities: ['merges_branch'] }), ['merges_branch']);
});

/** A stored code → review definition whose entry step is `entry`. */
function storedWithEntry(entry: Record<string, unknown>): unknown {
  return {
    id: 'probe', name: 'Probe', version: 1, builtin: false, steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'audit' }, ...entry },
      {
        id: 'audit', kind: 'review', role: 'review', terminal: true, on: { fail: 'code' },
        output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      },
    ],
  };
}

function messagesOf(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }): string[] {
  return result.success ? [] : result.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

test('graph: the rules read the capabilities a step carries from its template', () => {
  // Carried and right: accepted.
  assert.deepEqual(messagesOf(pipelineDefinitionSchema.safeParse(storedWithEntry({ template: 'my-code@1', capabilities: ['writes_worktree'] }))), []);
  // Carried and wrong: refused, and the graph judged the merge after the
  // entry on what the entry carries (`none`), not on its kind's name.
  const wrong = messagesOf(pipelineDefinitionSchema.safeParse(storedWithEntry({ template: 'my-code@1', capabilities: ['none'] })));
  assert.ok(wrong.some((m) => /^steps\.0\.capabilities: a code step with these proofs has the capabilities writes_worktree$/.test(m)), wrong.join('\n'));
  // An inline step's follow from its kind: it carries none.
  const inline = messagesOf(pipelineDefinitionSchema.safeParse(storedWithEntry({ capabilities: ['writes_worktree'] })));
  assert.ok(inline.some((m) => /^steps\.0\.capabilities: only a step made from a step template carries capabilities/.test(m)), inline.join('\n'));
});

test('graph: a job step that opens a pull request needs a part step that writes the worktree', () => {
  const review = {
    id: 'audit', kind: 'review', role: 'review', terminal: true,
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  };
  const pr = { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' };
  const none = messagesOf(pipelineDefinitionSchema.safeParse({ id: 'p', name: 'P', version: 1, builtin: false, steps: [review, pr] }));
  assert.ok(none.some((m) => /^steps\.1\.kind: a step that opens a pull request needs the branch a code step produces/.test(m)), none.join('\n'));
  const withCode = messagesOf(pipelineDefinitionSchema.safeParse({
    id: 'p', name: 'P', version: 1, builtin: false,
    steps: [{ id: 'code', kind: 'code', role: 'code', on: { pass: 'audit' } }, { ...review, on: { fail: 'code' } }, pr],
  }));
  assert.equal(withCode.filter((m) => /opens a pull request/.test(m)).length, 0, withCode.join('\n'));
});

test('schema: an agent template names its kind and gets its default runner and capabilities', () => {
  const t = validateStepTemplate({ ...securityReview(), version: 1, builtin: false }, opts);
  assert.deepEqual(t.runner, { role: 'review' });
  assert.deepEqual(t.capabilities, ['none']);
  refused(() => validateStepTemplate({ ...securityReview({ kind: undefined }), version: 1, builtin: false }, opts), 'invalid', /agentType: an agent's step names the agent type that runs it/);
  refused(() => validateStepTemplate({ ...securityReview({ proof: [] }), version: 1, builtin: false }, opts), 'invalid', /proof: a review step needs a review_verdict proof/);
  refused(() => validateStepTemplate({ ...securityReview({ capabilities: ['writes_worktree'] }), version: 1, builtin: false }, opts),
    'invalid', /capabilities: a review step with these proofs has the capabilities none/);
  refused(() => validateStepTemplate({ ...securityReview({ capabilities: ['none', 'opens_pr'] }), version: 1, builtin: false }, opts), 'invalid', /"none" stands alone/);
  refused(() => validateStepTemplate({ ...securityReview({ assignee: 'owner' }), version: 1, builtin: false }, opts), 'invalid', /assignee: only a person's step/);
  // The contract rules of a step: a proof on a missing field.
  refused(() => validateStepTemplate({ ...securityReview({ proof: [{ id: 'review_verdict', field: 'nope', equals: 'pass' }] }), version: 1, builtin: false }, opts),
    'invalid', /proof\.0\.field: proof on a field missing from the output/);
  // A runner the store judges: an unknown post, an unknown agent, never repeated.
  refused(() => validateStepTemplate({ ...securityReview({ runner: { role: 'wizard' } }), version: 1, builtin: false }, opts), 'invalid', /runner\.role: unknown role/);
  const agent = refused(() => validateStepTemplate({ ...securityReview({ runner: { role: 'review', agent: 'ghost-agent' } }), version: 1, builtin: false }, opts),
    'invalid', /runner\.agent: unknown agent/);
  assert.doesNotMatch(agent.message, /ghost-agent/);
});

test('schema: a person\'s template is accepted, assigned to the owner by default, with no kind, runner or model', () => {
  const t = validateStepTemplate({
    id: 'design-ok', name: 'Design approval', version: 1, builtin: false, executor: 'human',
    output: { decision: { type: 'enum', values: ['approved', 'rejected'] }, notes: { type: 'markdown', required: false } },
  }, opts);
  assert.equal(t.assignee, 'owner');
  assert.deepEqual(t.capabilities, ['none']);
  assert.equal(t.kind, undefined);
  for (const [extra, pattern] of [
    [{ kind: 'review' }, /kind: a person's step has no kind/],
    [{ runner: { role: 'review' } }, /runner: a person's step has no runner/],
    [{ model: 'm' }, /model: a person's step takes no model/],
    [{ capabilities: ['writes_worktree'] }, /never writes the worktree/],
    [{ proof: [{ id: 'approved_by_human' }] }, /never waits for another approval/],
    [{
      output: { decision: { type: 'enum', values: ['ok', 'redo'] }, severity: { type: 'enum', values: ['minor', 'major'] } },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }, { id: 'review_verdict', field: 'severity', equals: 'minor' }],
    }, /proof\.1\.id: a person's step template proves one review_verdict at most/],
  ] as const) {
    refused(() => validateStepTemplate({ id: 'h', name: 'H', version: 1, builtin: false, executor: 'human', ...extra }, opts), 'invalid', pattern);
  }
  // A named assignee must be an account of the instance; never repeated.
  const unknown = refused(() => validateStepTemplate({ id: 'h', name: 'H', version: 1, builtin: false, executor: 'human', assignee: { user: 'nobody-42' } }, opts),
    'invalid', /assignee\.user: unknown account/);
  assert.doesNotMatch(unknown.message, /nobody-42/);
  assert.deepEqual(validateStepTemplate({ id: 'h', name: 'H', version: 1, builtin: false, executor: 'human', assignee: { user: bob.id } }, opts).assignee, { user: bob.id });
});

test('schema: no message repeats an unknown key or a value the caller sent', () => {
  const error = refused(() => createStepTemplate({ ...securityReview(), id: undefined, 'sk-secret-key': 1 }, A(), opts), 'invalid');
  assert.doesNotMatch(error.message, /sk-secret-key/);
  const output = refused(() => createStepTemplate({ ...securityReview(), id: undefined, output: { 'sk-secret': { type: 'nope' } } }, A(), opts), 'invalid');
  assert.doesNotMatch(output.message, /sk-secret/);
});

// ── Store ───────────────────────────────────────────────────────────────────

test('list starts with the four built-ins; a built-in is read-only and duplicates into an editable copy', () => {
  reset();
  assert.deepEqual(listStepTemplates(A()).map((t) => [t.template.id, t.builtin]), [['code', true], ['review', true], ['merge', true], ['doc', true]]);
  refused(() => updateStepTemplate('review', { name: 'x' }, admin, opts), 'forbidden', /built-in step template: duplicate it/);
  refused(() => deleteStepTemplate('review', admin), 'forbidden');
  refused(() => createStepTemplate({ ...securityReview(), id: 'review' }, A(), opts), 'invalid', /built-in step template id/);
  const copy = duplicateStepTemplate('review', {}, A(), opts);
  assert.equal(copy.template.id, 'review-copy');
  assert.equal(copy.template.name, 'Review (copy)');
  assert.equal(copy.template.version, 1);
  assert.equal(copy.builtin, false);
  assert.equal(copy.owner_user_id, alice.id);
  assert.deepEqual(copy.template.proof, BUILTIN_STEP_TEMPLATES[1]!.proof);
  assert.deepEqual(updateStepTemplate('review-copy', { instructions: 'Be strict.' }, A(), opts).template.instructions, 'Be strict.');
});

test('versions: every change writes a new version and keeps the earlier ones; a stale version is a conflict', () => {
  reset();
  const v1 = createStepTemplate(securityReview(), A(), opts);
  assert.equal(v1.template.version, 1);
  const v2 = updateStepTemplate('security-review', { instructions: 'Also check the dependencies.', version: 1 }, A(), { ...opts, now: () => 2000 });
  assert.equal(v2.template.version, 2);
  assert.equal(v2.created_at, 1000);
  assert.equal(v2.updated_at, 2000);
  // Fields not sent are kept.
  assert.equal(v2.template.model, 'some-model');
  assert.equal(getStepTemplate('security-review', A())?.template.version, 2);
  assert.equal(getStepTemplate('security-review', A(), 1)?.template.instructions, 'Check for injection, secrets in logs, missing auth.');
  assert.equal(getStepTemplate('security-review', A(), 3), null);
  assert.deepEqual(listStepTemplates(A()).filter((t) => !t.builtin).map((t) => [t.template.id, t.template.version]), [['security-review', 2]]);
  refused(() => updateStepTemplate('security-review', { instructions: 'x', version: 1 }, A(), opts), 'conflict', /at version 2, not 1/);
  // A kind change derives the runner and the capabilities again.
  const asCode = updateStepTemplate('security-review', { kind: 'code', output: {}, proof: [] }, A(), opts);
  assert.deepEqual([asCode.template.runner, asCode.template.capabilities], [{ role: 'code' }, ['writes_worktree']]);
});

test('versions: a reset puts optional fields back to their default; leaving a field out keeps it; earlier versions stay', () => {
  reset();
  const withAgent = { ...opts, agentKnown: () => true, agentRepository: () => true };
  createStepTemplate(securityReview({ runner: { role: 'review', agent: 'auditor-bot' }, fallbackBackend: 'none' }), A(), withAgent);
  // The whole export sent back without its model fields: nothing is cleared.
  const { id: _id, name: _name, version: _v, builtin: _b, backend: _be, model: _m, icon: _i, ...exported } = getStepTemplate('security-review', A())!.template;
  const kept = updateStepTemplate('security-review', exported, A(), withAgent);
  assert.deepEqual([kept.template.backend, kept.template.model, kept.template.icon], ['claude', 'some-model', 'shield']);
  const cleared = updateStepTemplate('security-review', {
    reset: ['backend', 'model', 'icon', 'runner', 'fallbackBackend', 'description'], version: 2,
  }, A(), opts);
  const t = cleared.template;
  assert.equal(t.version, 3);
  assert.deepEqual([t.backend, t.model, t.icon, t.fallbackBackend, t.description], [undefined, undefined, undefined, undefined, '']);
  assert.deepEqual(t.runner, { role: 'review' }, 'the post named after the kind');
  assert.equal(t.instructions, 'Check for injection, secrets in logs, missing auth.', 'what is not reset is kept');
  const v1 = getStepTemplate('security-review', A(), 1)!.template;
  assert.deepEqual([v1.backend, v1.model, v1.icon, v1.runner?.agent], ['claude', 'some-model', 'shield', 'auditor-bot']);
  // A field sent and reset at once, or one that cannot be reset: refused, nothing written.
  refused(() => updateStepTemplate('security-review', { model: 'other', reset: ['model'] }, A(), opts), 'invalid', /both sent and reset/);
  refused(() => updateStepTemplate('security-review', { reset: ['kind'] }, A(), opts), 'invalid');
  refused(() => updateStepTemplate('security-review', { reset: ['secret-value-xyz'] }, A(), opts), 'invalid');
  try { updateStepTemplate('security-review', { reset: ['secret-value-xyz'] }, A(), opts); } catch (e) {
    assert.doesNotMatch(JSON.stringify((e as InstanceType<typeof KanbanPipelineError>).issues ?? []) + String(e), /secret-value-xyz/);
  }
  assert.equal(getStepTemplate('security-review', A())!.template.version, 3);
});

test('visibility and writing follow the pipelines: owner, an account that sees every task, a superadmin', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  assert.equal(getStepTemplate('security-review', B()), null);
  assert.equal(listStepTemplates(B()).some((t) => t.template.id === 'security-review'), false);
  assert.equal(getStepTemplate('security-review', viewerOf(auditor.id))?.template.id, 'security-review');
  refused(() => updateStepTemplate('security-review', { name: 'Mine' }, B(), opts), 'not_found');
  refused(() => updateStepTemplate('security-review', { name: 'Mine' }, viewerOf(auditor.id), opts), 'forbidden', /belongs to another account/);
  refused(() => deleteStepTemplate('security-review', B()), 'not_found');
  assert.equal(updateStepTemplate('security-review', { name: 'Audited' }, admin, opts).owner_user_id, alice.id);
  refused(() => createStepTemplate(securityReview(), B(), opts), 'conflict', /already taken/);
  assert.equal(createStepTemplate({ ...securityReview(), id: undefined }, B(), opts).template.id, 'security-review-2');
});

// ── Pipelines using templates ───────────────────────────────────────────────

test('a pipeline step resolves from its template: kind, runner, contract, proofs, models, reference pinned', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  const flow = createKanbanPipeline({ id: 'secure', name: 'Secure', steps: stepsWith({ template: 'security-review' }) }, A(), opts);
  const audit = flow.definition.steps[1]!;
  assert.equal(audit.template, 'security-review@1', 'a bare id takes the latest version, then is pinned');
  assert.equal(audit.kind, 'review');
  assert.equal(audit.role, 'review');
  assert.equal(audit.instructions, 'Check for injection, secrets in logs, missing auth.');
  assert.deepEqual([audit.backend, audit.model], ['claude', 'some-model']);
  assert.deepEqual(Object.keys(audit.output), ['verdict', 'threats']);
  assert.deepEqual(audit.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  // The code and merge steps come from the built-ins.
  assert.deepEqual([flow.definition.steps[0]!.kind, flow.definition.steps[2]!.kind], ['code', 'merge']);
  // Sent back as read, the definition resolves to itself.
  const again = updateKanbanPipeline('secure', { steps: structuredClone(flow.definition.steps) }, A(), opts);
  assert.deepEqual(again.definition.steps, flow.definition.steps);
});

test('a step overrides its template\'s instructions, models and runner, and adds to its contract, never changes it', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  const flow = createKanbanPipeline({
    id: 'secure', name: 'Secure', steps: stepsWith({
      template: 'security-review@1', instructions: 'Only the API layer.', backend: 'codex', role: 'merge',
      output: { score: { type: 'number' } },
    }),
  }, A(), opts);
  const audit = flow.definition.steps[1]!;
  assert.equal(audit.instructions, 'Only the API layer.');
  assert.deepEqual([audit.backend, audit.model], ['codex', undefined], 'the model pair is replaced as a whole');
  assert.equal(audit.role, 'merge');
  assert.deepEqual(Object.keys(audit.output), ['verdict', 'threats', 'score']);
  const changed = refused(() => createKanbanPipeline({
    name: 'Bad', steps: stepsWith({ template: 'security-review@1', output: { verdict: { type: 'text' } } }),
  }, A(), opts), 'invalid', /steps\.1\.output: a field of the step template is redeclared differently/);
  assert.equal(changed.issues[0]!.path.join('.'), 'steps.1.output');
  refused(() => createKanbanPipeline({ name: 'Bad', steps: stepsWith({ template: 'security-review@1', kind: 'code' }) }, A(), opts),
    'invalid', /steps\.1\.kind: the step template fixes the kind of the step: review/);
});

test('a resolved step carries its user template\'s capabilities, and a built-in template\'s step stays as the built-ins write it', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  duplicateStepTemplate('code', { id: 'my-code' }, A(), opts);
  const flow = createKanbanPipeline({
    id: 'secure', name: 'Secure',
    steps: [{ id: 'code', template: 'my-code@1', on: { pass: 'audit' } }, ...stepsWith({ template: 'security-review@1' }).slice(1)],
  }, A(), opts);
  assert.deepEqual(flow.definition.steps.map((s) => s.capabilities), [['writes_worktree'], ['none'], undefined]);
  // A proof the step adds gives its kind what it gives: a coder that merges its own branch.
  const self = createKanbanPipeline({
    id: 'self', name: 'Self', steps: [{
      id: 'code', template: 'my-code@1', terminal: true,
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    }],
  }, A(), opts);
  assert.deepEqual(self.definition.steps[0]!.capabilities, ['writes_worktree', 'merges_branch']);
  // Sent back as read, they are the same; other ones are not the caller's to set.
  assert.deepEqual(updateKanbanPipeline('self', { steps: structuredClone(self.definition.steps) }, A(), opts).definition.steps, self.definition.steps);
  refused(() => createKanbanPipeline({ name: 'Claims', steps: stepsWith({ template: 'security-review@1', capabilities: ['merges_branch'] }) }, A(), opts),
    'invalid', /steps\.1\.capabilities: the step template and the step's proofs give its capabilities: none/);
  refused(() => createKanbanPipeline({ name: 'Claims', steps: stepsWith({ template: 'security-review@1', capabilities: 'none' }) }, A(), opts),
    'invalid', /steps\.1\.capabilities/);
});

test('a malformed override is refused with a template as it is without one', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  const inline = securityReview();
  delete inline.name; delete inline.icon; delete inline.description; delete inline.executor;
  for (const [field, value] of [
    ['instructions', 42], ['instructions', null], ['instructions', { text: 'x' }], ['instructions', ['x']],
    ['output', 'verdict'], ['proof', { id: 'review_verdict' }], ['role', 7], ['backend', 3],
  ] as const) {
    const withTemplate = refused(() => createKanbanPipeline({ name: 'Bad', steps: stepsWith({ template: 'security-review@1', [field]: value }) }, A(), opts), 'invalid');
    const withoutTemplate = refused(() => createKanbanPipeline({ name: 'Bad', steps: stepsWith({ ...inline, [field]: value }) }, A(), opts), 'invalid');
    const paths = (e: InstanceType<typeof KanbanPipelineError>) => e.issues.map((i) => i.path.join('.'));
    assert.ok(paths(withTemplate).includes(`steps.1.${field}`), `${field}=${JSON.stringify(value)}: ${withTemplate.message}`);
    assert.ok(paths(withoutTemplate).includes(`steps.1.${field}`), `${field}=${JSON.stringify(value)} inline: ${withoutTemplate.message}`);
  }
  // An empty text is the one value that still inherits.
  const empty = createKanbanPipeline({ name: 'Empty', steps: stepsWith({ template: 'security-review@1', instructions: '' }) }, A(), opts);
  assert.equal(empty.definition.steps[1]!.instructions, 'Check for injection, secrets in logs, missing auth.');
});

test('a template the owner cannot use is refused at save, and a person\'s template resolves into a person\'s step', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  refused(() => createKanbanPipeline({ name: 'Theirs', steps: stepsWith({ template: 'security-review@1' }) }, B(), opts),
    'invalid', /steps\.1\.template: no step template of this id and version is available/);
  refused(() => createKanbanPipeline({ name: 'Later', steps: stepsWith({ template: 'security-review@7' }) }, A(), opts), 'invalid', /steps\.1\.template/);
  refused(() => createKanbanPipeline({ name: 'Typo', steps: stepsWith({ template: 'Not A Ref' }) }, A(), opts), 'invalid', /steps\.1\.template: a step template reference/);
  createStepTemplate({
    id: 'sign-off', name: 'Sign-off', executor: 'human', instructions: 'Check the copy.',
    output: { decision: { type: 'enum', values: ['ok', 'redo'] } }, proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }],
  }, A(), opts);
  const human = createKanbanPipeline({ name: 'Human', steps: stepsWith({ template: 'sign-off@1' }) }, A(), opts).definition.steps[1]!;
  assert.deepEqual(
    { kind: human.kind, template: human.template, assignee: human.assignee, role: human.role, instructions: human.instructions, capabilities: human.capabilities },
    { kind: 'human', template: 'sign-off@1', assignee: 'owner', role: undefined, instructions: 'Check the copy.', capabilities: ['none'] },
  );
  // A person's step proves no merge and runs on no post.
  refused(() => createKanbanPipeline({ name: 'Posted', steps: stepsWith({ template: 'sign-off@1', role: 'review' }) }, A(), opts),
    'invalid', /steps\.1\.role: a person's step has no role/);
  // Only a step of the part's chain comes from a template.
  refused(() => createKanbanPipeline({
    name: 'Forge', steps: [...stepsWith({ template: 'review@1' }), { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot', template: 'merge@1' }],
  }, A(), opts), 'invalid');
});

test('a template change does not move a saved pipeline; saving the pipeline again keeps its pinned version', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  createKanbanPipeline({ id: 'secure', name: 'Secure', steps: stepsWith({ template: 'security-review@1' }) }, A(), opts);
  updateStepTemplate('security-review', { instructions: 'Version two.' }, A(), opts);
  assert.equal(getKanbanPipeline('secure', A())!.definition.steps[1]!.instructions, 'Check for injection, secrets in logs, missing auth.');
  const renamed = updateKanbanPipeline('secure', { name: 'Secure flow' }, A(), opts);
  assert.equal(renamed.definition.steps[1]!.template, 'security-review@1');
  // Taking the new version is a choice: the step names it.
  const steps = structuredClone(renamed.definition.steps) as unknown as Record<string, unknown>[];
  steps[1] = { id: 'audit', template: 'security-review@2', on: { pass: 'merge', fail: 'code' } };
  assert.equal(updateKanbanPipeline('secure', { steps }, A(), opts).definition.steps[1]!.instructions, 'Version two.');
});

test('duplicating a built-in pipeline copies its steps inline, as they always were', () => {
  reset();
  const copy = duplicateKanbanPipeline('code-self', {}, A(), opts);
  assert.deepEqual(copy.definition.steps, definitionFor('code-self').steps);
  assert.equal(copy.definition.steps[0]!.template, undefined);
});

test('deleting a template a pipeline uses is refused, naming only the pipelines the caller may see', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  createKanbanPipeline({ id: 'alice-flow', name: 'Alice', steps: stepsWith({ template: 'security-review@1' }) }, A(), opts);
  // A superadmin's pipeline uses it too (a superadmin sees every template).
  createKanbanPipeline({ id: 'admin-flow', name: 'Admin', steps: stepsWith({ template: 'security-review@1' }) }, admin, opts);
  const mine = refused(() => deleteStepTemplate('security-review', A()), 'conflict', /used by pipeline "alice-flow" and 1 pipeline of other accounts/);
  assert.doesNotMatch(mine.message, /admin-flow/);
  refused(() => deleteStepTemplate('security-review', admin), 'conflict', /pipelines "admin-flow", "alice-flow"/);
  assert.ok(getStepTemplate('security-review', A()));
  // Once no pipeline uses it, every version goes.
  db.exec('DELETE FROM kanban_pipelines');
  updateStepTemplate('security-review', { name: 'Two' }, A(), opts);
  deleteStepTemplate('security-review', A());
  assert.equal(dbApi.getKanbanStepTemplate('security-review', 1), undefined);
  assert.equal(dbApi.getKanbanStepTemplate('security-review'), undefined);
});

test('a template the owner no longer sees makes the pipeline unavailable at launch and blocks its root at first start', () => {
  reset();
  // Bob writes a template; the auditor, who sees every task, builds a pipeline on it.
  createStepTemplate(securityReview(), B(), opts);
  const flow = createKanbanPipeline({ id: 'audited', name: 'Audited', steps: stepsWith({ template: 'security-review@1' }) }, viewerOf(auditor.id), opts);
  assert.equal(unresolvedTemplateStep(flow.definition), null);
  assert.equal(pipelineUnavailable(flow.definition, null), null);
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline: 'audited', ownerUserId: auditor.id });
  const task = dbApi.getTask(id)!;
  assert.ok(pendingRootOf(task) && 'definition' in pendingRootOf(task)!);

  // The auditor loses the right they saw it through.
  grantTestPermissions(dbApi, auditor.id, []);
  const read = getKanbanPipeline('audited', admin)!;
  assert.equal(unresolvedTemplateStep(read.definition)?.id, 'audit');
  const unavailable = pipelineUnavailable(read.definition, null);
  assert.deepEqual(unavailable, { step: 'audit', kind: 'review', reason: 'template_unresolved' });
  assert.match(describePipelineUnavailable(unavailable!), /step template of the review step "audit" no longer exists/);

  const pending = pendingRootOf(task);
  assert.deepEqual(pending, { unresolvedPipelineId: 'audited', templateStep: 'audit' });
  blockIfPipelineUnresolved(task, 'audited', 'audit');
  const blocked = dbApi.getTask(id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(decodeDaemonMessage(blocked.blocked_reason_code)?.code, 'kanban_pipeline_template_unresolved');
  assert.equal(dbApi.getChainPipeline(id), undefined, 'no copy frozen');
});

test('a started chain keeps the resolved steps it froze, whatever happens to the template', () => {
  reset();
  createStepTemplate(securityReview(), A(), opts);
  createKanbanPipeline({ id: 'secure', name: 'Secure', steps: stepsWith({ template: 'security-review@1' }) }, A(), opts);
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline: 'secure', ownerUserId: alice.id });
  const pending = pendingRootOf(dbApi.getTask(id)!);
  assert.ok(pending && 'definition' in pending);
  // What the root's first start writes (`assignTaskMission`).
  const copy = freezePipelineCopy(pending.definition);
  db.prepare(`INSERT INTO chain_pipelines (root_task_id, pipeline_id, version, definition, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(id, copy.pipeline_id, copy.version, copy.definition, 1);
  // The template moves on and the pipeline is deleted: the copy stays.
  updateStepTemplate('security-review', { instructions: 'Changed.' }, A(), opts);
  db.exec('DELETE FROM kanban_pipelines');
  deleteStepTemplate('security-review', A());
  const frozen = dbApi.chainDefinitionOf(dbApi.getTask(id)!);
  assert.equal(frozen.source, 'frozen');
  assert.equal(frozen.definition.steps[1]!.instructions, 'Check for injection, secrets in logs, missing auth.');
  assert.equal(frozen.definition.steps[1]!.template, 'security-review@1');
});
