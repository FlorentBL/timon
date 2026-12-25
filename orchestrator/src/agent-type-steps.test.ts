/**
 * Steps run by an agent type (slice 11a), at the schema and the store: a
 * template names its agent type, its repository setting and its pass rule
 * instead of a kind and a post; the engine kind follows from the repository
 * setting; the pass rule compiles to the proof the engine reads; the entry
 * step is chosen freely, with one rule left (a step that writes the worktree
 * comes before any step that reads or lands it); and what was stored with a
 * kind, a post or a named agent keeps reading as written.
 *
 * `npm test -- src/agent-type-steps.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-agent-type-steps-test-'));
await import('../tests/helpers/paid-license.js');
const { createTestAccount } = await import('../tests/helpers/accounts.js');
const { dbApi } = await import('./db.js');
const {
  executableEvents, pipelineDefinitionSchema, rootTaskTypeOf, storedPipelineDefinitionSchema, verdictPasses,
} = await import('./pipeline-definition.js');
const { agentTypeDefaults, BUILTIN_STEP_TEMPLATES, stepTemplateSchema } = await import('./step-template-definition.js');
const { createStepTemplate, duplicateStepTemplate, updateStepTemplate, validateStepTemplate } = await import('./kanban-step-templates.js');
const { KanbanPipelineError, createKanbanPipeline } = await import('./kanban-pipelines.js');
const { createRole } = await import('./agent-roles.js');
type Viewer = import('./db.js').DbViewer;

const alice = createTestAccount(dbApi, { email: 'alice@example.test', name: 'Alice', passwordHash: 'x' });
const A = (): Viewer => ({ id: alice.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(alice.id) });
const opts = { checkModels: () => [], now: () => 1000 };

function refused(fn: () => unknown, pattern: RegExp): string {
  try { fn(); } catch (error) {
    assert.ok(error instanceof KanbanPipelineError, String(error));
    assert.equal(error.code, 'invalid', error.message);
    assert.match(error.message, pattern);
    return error.message;
  }
  assert.fail('expected a refusal');
}

function messagesOf(raw: unknown, schema = pipelineDefinitionSchema): string[] {
  const parsed = schema.safeParse(raw);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };

// ── Template schema ─────────────────────────────────────────────────────────

test('a template names its agent type, and gets the type\'s repository setting and the pass rule its proofs say', () => {
  const writer = stepTemplateSchema.parse({ id: 'article', name: 'Write the article', version: 1, builtin: false, executor: 'agent', agentType: 'research' });
  assert.equal(writer.kind, undefined);
  assert.equal(writer.runner, undefined);
  assert.deepEqual([writer.repository, writer.passWhen, writer.capabilities], ['none', { rule: 'contract' }, ['none']]);
  const coder = stepTemplateSchema.parse({ id: 'c', name: 'C', version: 1, builtin: false, executor: 'agent', agentType: 'coder' });
  assert.deepEqual([coder.repository, coder.capabilities], ['writes_worktree', ['writes_worktree']]);
  // A reviewer's decision compiles to the verdict proof the engine reads.
  const reviewer = stepTemplateSchema.parse({
    id: 'r', name: 'R', version: 1, builtin: false, executor: 'agent', agentType: 'reviewer',
    output: verdict, passWhen: { rule: 'decision', field: 'verdict', passing: ['pass'] },
  });
  assert.equal(reviewer.repository, 'reads_worktree');
  assert.deepEqual(reviewer.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  // Every setting stays editable: a coder that only reads.
  const reader = stepTemplateSchema.parse({ id: 'x', name: 'X', version: 1, builtin: false, executor: 'agent', agentType: 'coder', repository: 'reads_worktree' });
  assert.equal(reader.repository, 'reads_worktree');
});

test('agentTypeDefaults pre-fill a reviewer\'s decision and a merger\'s sha; every other type passes on its contract', () => {
  assert.deepEqual(agentTypeDefaults('reviewer').passWhen, { rule: 'decision', field: 'verdict', passing: ['pass'] });
  assert.deepEqual(agentTypeDefaults('merger').proof, [{ id: 'merged_sha', field: 'merged_sha' }]);
  assert.deepEqual([agentTypeDefaults('coder').repository, agentTypeDefaults('coder').passWhen], ['writes_worktree', { rule: 'contract' }]);
  assert.deepEqual([agentTypeDefaults('writer').repository, agentTypeDefaults('writer').passWhen], ['none', { rule: 'contract' }]);
  // The defaults are a valid template of their type.
  for (const type of ['coder', 'reviewer', 'merger', 'research']) {
    const parsed = stepTemplateSchema.safeParse({ id: 't', name: 'T', version: 1, builtin: false, executor: 'agent', agentType: type, ...agentTypeDefaults(type) });
    assert.ok(parsed.success, `${type}: ${parsed.error?.message}`);
  }
});

test('a template\'s settings are judged: a decision on a missing or non-enum field, passing values outside the enum, a merge without its sha', () => {
  const base = { id: 't', name: 'T', version: 1, builtin: false, executor: 'agent', agentType: 'reviewer' };
  for (const [extra, pattern] of [
    [{ passWhen: { rule: 'decision', field: 'nope', passing: ['pass'] } }, /passWhen\.field: a decision reads an enum field/],
    [{ output: { verdict: { type: 'text' } }, passWhen: { rule: 'decision', field: 'verdict', passing: ['pass'] } }, /passWhen\.field: a decision reads an enum field/],
    [{ output: verdict, passWhen: { rule: 'decision', field: 'verdict', passing: ['maybe'] } }, /passWhen\.passing\.0: not a value of the enum field/],
    [{ repository: 'merges_branch' }, /proof: a step that lands the branch needs a merged_sha proof/],
    [{ kind: 'review' }, /kind: a step run by an agent type has no kind/],
    [{ runner: { role: 'review' } }, /runner: a step run by an agent type has no runner/],
    [{ repository: 'everywhere' }, /repository/],
  ] as const) {
    const messages = messagesOf({ ...base, ...extra }, stepTemplateSchema as unknown as typeof pipelineDefinitionSchema);
    assert.ok(messages.some((m) => pattern.test(m)), `${JSON.stringify(extra)}\n${messages.join('\n')}`);
  }
  // A person's template names no agent type.
  const person = messagesOf({ id: 'h', name: 'H', version: 1, builtin: false, executor: 'human', agentType: 'coder' }, stepTemplateSchema as unknown as typeof pipelineDefinitionSchema);
  assert.ok(person.some((m) => /agentType: a person's step has no agent type/.test(m)), person.join('\n'));
});

test('the store refuses an agent type no role has, and knows a custom role', () => {
  const message = refused(() => validateStepTemplate({ id: 't', name: 'T', version: 1, builtin: false, executor: 'agent', agentType: 'wizard' }, opts),
    /agentType: unknown agent type: pick a role of the roles page/);
  assert.doesNotMatch(message, /wizard/);
  createRole({ id: 'writer', label: 'Writer', iconName: 'PenLine', iconSvg: '<path d="M12 20h9"/>', color: '#123456', default_directives: '' });
  assert.equal(validateStepTemplate({ id: 't', name: 'T', version: 1, builtin: false, executor: 'agent', agentType: 'writer' }, opts).repository, 'none');
});

test('the built-in templates show their agent type and keep running as their kind; a copy runs as the built-in does', () => {
  assert.deepEqual(BUILTIN_STEP_TEMPLATES.map((t) => [t.id, t.agentType, t.kind]), [
    ['code', 'coder', 'code'], ['review', 'reviewer', 'review'], ['merge', 'merger', 'merge'], ['doc', 'librarian', 'doc'],
  ]);
  const copy = duplicateStepTemplate('review', { id: 'review-mine' }, A(), opts);
  assert.equal(copy.template.agentType, undefined);
  assert.deepEqual([copy.template.kind, copy.template.runner], ['review', { role: 'review' }]);
});

test('a template stored with a kind converts to an agent type on a change: its kind and post go', () => {
  createStepTemplate({
    id: 'audit', name: 'Audit', executor: 'agent', kind: 'review', output: verdict,
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  }, A(), opts);
  const changed = updateStepTemplate('audit', { version: 1, agentType: 'reviewer' }, A(), opts).template;
  assert.deepEqual([changed.kind, changed.runner, changed.agentType, changed.repository], [undefined, undefined, 'reviewer', 'reads_worktree']);
  assert.deepEqual(changed.passWhen, { rule: 'decision', field: 'verdict', passing: ['pass'] });
  // A new pass rule replaces the proof the old one compiled to.
  const approved = updateStepTemplate('audit', { version: 2, passWhen: { rule: 'approved_by_human' } }, A(), opts).template;
  assert.deepEqual(approved.proof, [{ id: 'approved_by_human' }]);
});

// ── Pipeline steps ──────────────────────────────────────────────────────────

test('a pipeline step made from an agent-type template carries its type, settings and engine kind', () => {
  createStepTemplate({ id: 'draft', name: 'Draft', executor: 'agent', agentType: 'research', instructions: 'Write it.', output: { summary: { type: 'markdown' } } }, A(), opts);
  createStepTemplate({
    id: 'edit', name: 'Edit', executor: 'agent', agentType: 'research', output: { call: { type: 'enum', values: ['publish', 'polish', 'drop'] } },
    passWhen: { rule: 'decision', field: 'call', passing: ['publish', 'polish'] },
  }, A(), opts);
  const flow = createKanbanPipeline({
    id: 'article', name: 'Article',
    steps: [{ id: 'draft', template: 'draft', on: { pass: 'edit' } }, { id: 'edit', template: 'edit', terminal: true, on: { fail: 'draft' } }],
  }, A(), opts).definition;
  const [draft, edit] = flow.steps;
  assert.deepEqual([draft!.kind, draft!.agentType, draft!.repository, draft!.role, draft!.capabilities], ['chore', 'research', 'none', undefined, ['none']]);
  assert.deepEqual(edit!.proof, [{ id: 'review_verdict', field: 'call', equals: 'publish', passing: ['publish', 'polish'] }]);
  assert.deepEqual(executableEvents(edit!), ['pass', 'fail']);
  assert.deepEqual(executableEvents(draft!), ['pass']);
  assert.equal(verdictPasses(edit!.proof[0] as { equals: string; passing?: string[] }, 'polish'), true);
  assert.equal(verdictPasses(edit!.proof[0] as { equals: string; passing?: string[] }, 'drop'), false);
  // No Git step at all: a chore root.
  assert.equal(rootTaskTypeOf(flow), 'chore');
  // The template fixes the type and settings: a step cannot change them.
  refused(() => createKanbanPipeline({ name: 'X', steps: [{ id: 'draft', template: 'draft', agentType: 'coder', terminal: true }] }, A(), opts),
    /steps\.0\.agentType: the step template fixes the agentType of the step/);
});

test('an inline step names its agent type: the kind follows its repository, and a post or named agent beside it is refused', () => {
  const parsed = pipelineDefinitionSchema.parse({
    id: 'p', name: 'P', version: 1, builtin: false,
    steps: [{ id: 'write', agentType: 'coder', repository: 'writes_worktree', terminal: true }],
  });
  assert.deepEqual([parsed.steps[0]!.kind, parsed.steps[0]!.passWhen], ['code', { rule: 'contract' }]);
  const step = (extra: Record<string, unknown>) => ({ id: 'p', name: 'P', version: 1, builtin: false, steps: [{ id: 'write', agentType: 'coder', terminal: true, ...extra }] });
  for (const [extra, pattern] of [
    [{ repository: 'writes_worktree', role: 'code' }, /steps\.0\.role: a step run by an agent type has no post/],
    [{ repository: 'writes_worktree', agent: 'someone' }, /steps\.0\.agent: a step run by an agent type names no agent/],
    [{ repository: 'none', kind: 'code' }, /steps\.0\.kind: a step whose repository setting is none is a chore step/],
    [{ repository: 'none', passWhen: { rule: 'contract' }, proof: [{ id: 'approved_by_human' }] }, /waits for no approval/],
  ] as const) {
    const messages = messagesOf(step(extra));
    assert.ok(messages.some((m) => pattern.test(m)), `${JSON.stringify(extra)}\n${messages.join('\n')}`);
  }
  // A built-in names no agent type; a chore is only a step run by one.
  assert.ok(messagesOf({ id: 'full', name: 'F', version: 1, builtin: true, steps: [{ id: 'write', agentType: 'coder', repository: 'writes_worktree', terminal: true }] })
    .some((m) => /a built-in pipeline runs its steps on the project roles/.test(m)));
  assert.ok(messagesOf({ id: 'p', name: 'P', version: 1, builtin: false, steps: [{ id: 'x', kind: 'chore', role: 'chore', terminal: true }] })
    .some((m) => /steps\.0\.kind: a step that touches no repository names the agent type/.test(m)));
});

test('the entry step is free: a step of any agent type or a person\'s, never one that reads or lands a branch nothing wrote', () => {
  const writer = { id: 'notes', agentType: 'research', repository: 'none' };
  const code = { id: 'code', agentType: 'coder', repository: 'writes_worktree' };
  const read = { id: 'read', agentType: 'reviewer', repository: 'reads_worktree', output: verdict, passWhen: { rule: 'decision', field: 'verdict', passing: ['pass'] } };
  const land = { id: 'land', agentType: 'merger', repository: 'merges_branch', output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }] };
  const def = (steps: Record<string, unknown>[]) => ({ id: 'p', name: 'P', version: 1, builtin: false, steps });
  // A writer first, then the code, its review and its merge.
  assert.deepEqual(messagesOf(def([
    { ...writer, on: { pass: 'code' } }, { ...code, on: { pass: 'read' } }, { ...read, on: { pass: 'land', fail: 'code' } }, { ...land, terminal: true },
  ])), []);
  // A person first.
  assert.deepEqual(messagesOf(def([
    { id: 'brief', kind: 'human', output: { go: { type: 'enum', values: ['yes', 'no'] } }, on: { pass: 'notes' } }, { ...writer, terminal: true },
  ])), []);
  // A review reached before anything wrote the worktree.
  const early = messagesOf(def([{ ...writer, on: { pass: 'read' } }, { ...read, on: { pass: 'code' } }, { ...code, terminal: true }]));
  assert.ok(early.some((m) => /^steps\.1\.kind: a step that reads the worktree reads what a step that writes it produced/.test(m)), early.join('\n'));
  // A merge on one path only.
  const skip = messagesOf(def([
    { ...writer, on: { pass: 'code' } }, { ...code, on: { pass: 'land' } }, { ...land, terminal: true },
    { id: 'alt', kind: 'human', on: { pass: 'land' } },
  ]));
  assert.ok(skip.length > 0);
  // The root task follows the entry step.
  assert.equal(rootTaskTypeOf(pipelineDefinitionSchema.parse(def([{ ...code, terminal: true }]))), 'code');
  assert.equal(rootTaskTypeOf(pipelineDefinitionSchema.parse(def([{ ...writer, terminal: true }]))), 'chore');
});

test('stored definitions and templates with a kind, a post or a named agent keep reading as written', () => {
  const stored = {
    id: 'old', name: 'Old', version: 3, builtin: false,
    steps: [
      { id: 'code', kind: 'code', role: 'code', agent: 'acme.coder', template: 'code@1', on: { pass: 'review' } },
      { id: 'review', kind: 'review', role: 'review', output: verdict, proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], on: { pass: 'merge', fail: 'code' } },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }] },
    ],
  };
  const parsed = storedPipelineDefinitionSchema.parse(stored);
  assert.deepEqual(parsed.steps.map((s) => [s.kind, s.role, s.agent, s.agentType]), [
    ['code', 'code', 'acme.coder', undefined], ['review', 'review', undefined, undefined], ['merge', 'merge', undefined, undefined],
  ]);
  assert.deepEqual(executableEvents(parsed.steps[1]!), ['pass', 'fail']);
  const template = stepTemplateSchema.parse({
    id: 'old-review', name: 'Old review', version: 2, builtin: false, executor: 'agent', kind: 'review', runner: { role: 'review', agent: 'acme.reviewer' },
    output: verdict, proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  });
  assert.deepEqual([template.kind, template.runner, template.agentType], ['review', { role: 'review', agent: 'acme.reviewer' }, undefined]);
});
