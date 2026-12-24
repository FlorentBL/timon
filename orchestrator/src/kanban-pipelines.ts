/**
 * Kanban pipelines written by an account: storage and the core operations
 * (list, get, create, update, duplicate, delete) the routes, the MCP tools and
 * the CLI share.
 *
 * The built-ins (`full`, `code-self`, `code-group`) live in code
 * (`pipeline-modes.ts`): they are listed and readable here, never stored, never
 * written; duplicating one is how an account starts from it. A user pipeline
 * is a row of `kanban_pipelines`, owned by the account that created it.
 *
 * A chain follows the frozen copy its root took when it started
 * (`pipeline-chain.ts`), never the row: updating or deleting a pipeline
 * changes nothing for a chain in flight. A root that names a deleted pipeline
 * and has not started yet falls back to `full` when it does (`definitionFor`),
 * like any old row naming an unknown id.
 *
 * Visibility follows the tasks a pipeline is named by: its owner sees it, and
 * an account that sees every task (`tasks:read:all`, a superadmin) sees every
 * pipeline those tasks may name. Writing is its owner's or a superadmin's:
 * seeing everything does not grant changing it. No viewer = an internal,
 * unscoped caller (the daemon, a single-user install with no accounts).
 */
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { agentConfig } from './paths.js';
import { getRole } from './agent-roles.js';
import { agentProjectOf, inProjectRepository } from './pipeline-step-runner.js';
import { dbApi, TASK_TYPES, viewerSeesAll, type DbViewer, type KanbanPipelineRow } from './db.js';
import { catalogBackend, catalogClaimsModel } from './backends/catalog.js';
import { installedProfiles } from './backends/registry.js';
import { baseBackendId } from './backends/instance-id.js';
import {
  coveredRemoteSteps, executableEvents, isHumanStepKind, isPluginProof, isPluginStepKind, opensPullRequest, pipelineDefinitionSchema, pipelineStepSchema,
  type OutputField, type PipelineDefinition, type PipelineStep, type PluginConfigValue,
} from './pipeline-definition.js';
import {
  outputContractOf, registeredProof, registeredStepKind, withPluginRecord, type ExtensionField,
} from './kanban-step-registry.js';
import { typeDefect } from './pipeline-step-output.js';
import { BUILTIN_PIPELINES, builtinDefinitionFor, isBuiltinPipelineId, PIPELINES, withBuiltinTemplateRefs } from './pipeline-modes.js';
import { readPipelineCopy } from './pipeline-chain.js';
import { resolveStepTemplates, type TemplateLookup } from './step-template-definition.js';
import { ownerViewer, stepTemplateLookup, stepTemplateLookupForAccount } from './kanban-step-templates.js';

/** A pipeline as the operations return it. */
export type KanbanPipeline = {
  definition: PipelineDefinition;
  builtin: boolean;
  /** Null for a built-in, and for a row an unscoped caller created. */
  owner_user_id: string | null;
  /** Null for a built-in. */
  created_at: number | null;
  updated_at: number | null;
};

export type KanbanPipelineIssue = { path: (string | number)[]; message: string };

/**
 * `invalid` (400): the body or the definition is refused, `issues` names each
 * faulty field by its path. `not_found` (404): unknown, or not visible to the
 * caller (the two are not told apart, so an id cannot be probed). `forbidden`
 * (403): visible but not the caller's to change, a built-in included.
 * `denied` (403): its steps select a backend the caller may not
 * (`KanbanPipelineWriteOptions.authorize`).
 * `conflict` (409): the id is taken, or the pipeline changed meanwhile.
 */
export class KanbanPipelineError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'forbidden' | 'denied' | 'conflict',
    message: string,
    readonly issues: KanbanPipelineIssue[] = [],
  ) {
    super(message);
    this.name = 'KanbanPipelineError';
  }
}

/** Judges the LLM ids of a step; returns the problems, empty when fine. */
export type StepModelCheck = (step: PipelineStep) => KanbanPipelineIssue[];

/** Does the agent a step names exist? (`agentOnDisk`, or a test's own.) */
export type StepAgentCheck = (name: string) => boolean;

/**
 * An agent a step may name: one that exists. Every account sees the whole
 * agent list (`GET /api/agents` scopes it for a mission only, and a mission
 * never writes a pipeline), so existing is what "visible to the writer" means.
 */
export const agentOnDisk: StepAgentCheck = (name) => {
  try {
    return existsSync(agentConfig(name));
  } catch {
    // `agentConfig` refuses a name that is not one plain path segment.
    return false;
  }
};

/** Does the account a person's step names exist? (`activeAccountExists`, or a test's own.) */
export type StepUserCheck = (id: string) => boolean;

/**
 * An account a person's step may wait for: one of the instance that is not
 * disabled. Every account may name any other, as a named agent is any agent:
 * the step only says who is asked, and that person alone can close it.
 */
export const activeAccountExists: StepUserCheck = (id) => {
  const user = dbApi.getUserById(id);
  return user !== undefined && user.status !== 'disabled';
};

/**
 * Does the agent a step names work in its own project's repository
 * (`inProjectRepository`)? One that does not can run a step in no project at
 * all, so the save refuses it. An agent of no project, or one that does not
 * exist (the other check's to say), is not judged here: where it may run is
 * the launch's to say (`pipelineUnavailable`).
 */
export const agentInOwnRepository: StepAgentCheck = (name) => {
  const project = agentProjectOf(name);
  return !project || inProjectRepository(name, project);
};

export type KanbanPipelineWriteOptions = {
  /** Replaces the catalogue check (tests, or a caller with its own catalogue). */
  checkModels?: StepModelCheck;
  /** Replaces the check that the agents the steps name exist (tests). */
  agentKnown?: StepAgentCheck;
  /** Replaces the check that they work in their project's repository (tests). */
  agentRepository?: StepAgentCheck;
  /** Replaces the check that the account a person's step names exists (tests). */
  userKnown?: StepUserCheck;
  /** Clock, for the tests. */
  now?: () => number;
  /**
   * How the steps' templates resolve (tests). Absent: the step templates the
   * pipeline's owner sees (`kanban-step-templates.ts`), the writer on a
   * creation or a duplicate.
   */
  templates?: TemplateLookup;
  /**
   * Whether the writer may select what the steps name (a backend, a fallback
   * backend): a refusal text, or null. Run on the definition about to be
   * stored, once it is valid; a refusal is a `denied` error and nothing is
   * stored. Absent: no judgement (the operator's CLI, the tests).
   */
  authorize?: (definition: PipelineDefinition) => string | null;
  /**
   * Whether this writer may decide that the pipeline writes on a remote
   * (default: yes, a person through the routes, the operator's CLI). `false`
   * for a plugin: a definition that needs a new decision (a remote-writing
   * step created, changed or added) is then `denied`, so only a person
   * ever allows a remote write.
   */
  decidesRemoteWrites?: boolean;
  /**
   * Checks everything a write checks (the body, the rights on the stored
   * pipeline, the version, the definition, an id already taken) and answers the definition it
   * would store, storing nothing: an agent's proposal (`kanban-proposals.ts`).
   * Nobody decided on remote writes yet, so the answer records none.
   */
  dryRun?: boolean;
};

/** Runs `opts.authorize` on a definition about to be stored. */
function authorized(def: PipelineDefinition, opts: KanbanPipelineWriteOptions): PipelineDefinition {
  const refusal = opts.authorize?.(def);
  if (refusal) throw new KanbanPipelineError('denied', refusal);
  return def;
}

/** A user pipeline may only run on agents of a project role, which are named
 *  after the task types (`timon project roles`). */
const KNOWN_ROLES: readonly string[] = TASK_TYPES;

/** A backend the catalogue serves now, or one installed but inactive right
 *  now (no credentials yet, CLI missing): the pipeline outlives that state. */
function backendKnown(backend: string): boolean {
  if (catalogBackend(backend)) return true;
  const base = baseBackendId(backend);
  return installedProfiles().some((p) => p.id === base);
}

/**
 * The catalogue check of a step's LLM ids, with no network call: an unknown
 * backend is refused, and a model is refused only when its backend is in the
 * catalogue with a model list that does not claim it. A model with no backend,
 * or on a backend whose list is not known (a blank custom profile, an inactive
 * one), is accepted here and judged when the step's task is created.
 */
export const catalogueModelCheck: StepModelCheck = (step) => {
  const issues: KanbanPipelineIssue[] = [];
  const pairs = [
    { backend: step.backend, model: step.model, backendKey: 'backend', modelKey: 'model' },
    { backend: step.fallbackBackend, model: step.fallbackModel, backendKey: 'fallbackBackend', modelKey: 'fallbackModel' },
  ] as const;
  for (const pair of pairs) {
    if (!pair.backend || pair.backend === 'none' && pair.backendKey === 'fallbackBackend') continue;
    // The messages never repeat the value: a credential pasted into the wrong
    // field would otherwise travel back in the error, its issues and any log
    // of them. The path names the field; the caller knows what it sent.
    if (!backendKnown(pair.backend)) {
      issues.push({ path: [pair.backendKey], message: 'unknown backend (see timon backends)' });
      continue;
    }
    const entry = catalogBackend(pair.backend);
    if (pair.model && entry && entry.models.length > 0 && !catalogClaimsModel(pair.backend, pair.model)) {
      issues.push({ path: [pair.modelKey], message: 'model not served by this backend (see timon backends)' });
    }
  }
  return issues;
};

/**
 * The field names the schemas themselves declare, and the read-only fields a
 * pipeline answers with (a client may send a read back unchanged). Only these
 * are repeated in an issue. Any other key came from the caller: an output
 * field it named (a record key) or an unknown property, and a short string
 * there can be a credential as well as a field name, so it is replaced by
 * `HIDDEN_KEY`. Zod puts the caller's keys in two places, the path and the
 * message of an unknown field; its own messages never carry a value.
 */
const SCHEMA_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(pipelineDefinitionSchema.shape),
  ...Object.keys(pipelineStepSchema.shape),
  // Output fields, proofs and transitions (schemas `pipeline-definition.ts`
  // keeps to itself).
  'type', 'values', 'required', 'field', 'equals', 'passing', 'rule', 'pass', 'fail', 'timeout',
  // Who allowed the remote writes (set by the store, read back by a client).
  'userId', 'at',
  // The pipeline's landing (`pipelineLandingSchema`).
  'branch', 'finish',
  // A plugin proof's settings, and the plugin record (set by the store).
  'settings', 'plugin',
  // What a pipeline answers with beside its definition (the route's view).
  'owner_user_id', 'created_at', 'updated_at',
  // The stored record a change was made from (`kanbanPipelineUpdateSchema`).
  'expectedCreatedAt',
]);
const HIDDEN_KEY = '(field)';

function safeKey(key: PropertyKey): string | number {
  if (typeof key === 'number') return key;
  const text = String(key);
  return SCHEMA_KEYS.has(text) ? text : HIDDEN_KEY;
}

function issuesOf(error: z.ZodError, prefix: (string | number)[] = []): KanbanPipelineIssue[] {
  return error.issues.map((i) => {
    const path = [...prefix, ...i.path.map(safeKey)];
    if (i.code === 'unrecognized_keys') {
      const named = i.keys.filter((k) => SCHEMA_KEYS.has(k));
      const hidden = i.keys.length - named.length;
      const parts = [...named, ...(hidden ? [hidden === 1 ? 'one other' : `${hidden} others`] : [])];
      return { path, message: `unknown field${i.keys.length > 1 ? 's' : ''}: ${parts.join(', ')}` };
    }
    return { path, message: i.message };
  });
}

function describe(issues: KanbanPipelineIssue[]): string {
  return issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

function invalid(issues: KanbanPipelineIssue[]): KanbanPipelineError {
  return new KanbanPipelineError('invalid', `invalid pipeline: ${describe(issues)}`, issues);
}

/**
 * What the daemon needs to run a user pipeline's chain, beyond its shape (the
 * order of the steps is free: the schema checks the graph their transitions
 * draw). The built-in behaviours of each step kind stay in code
 * (`STEP_KIND_BEHAVIOURS`), so a chain only runs when its steps meet them
 * (a doc step may sit anywhere on the graph: one on the way to the terminal
 * step, or the terminal step itself, is created as the chain goes, one past
 * it once the chain ended, `doc-task.ts`):
 *  - a review hands over a verdict its `review_verdict` proof reads, the only
 *    outcome a review can fail on, and a merge proves its `merged_sha`, which
 *    the merge guard refuses a DONE without;
 *  - only a review can fail, so only a review carries a `fail` transition,
 *    and a step a person approves: their request for changes takes it;
 *  - the dependency gate refuses a merge after a refused review, so a
 *    review's `fail` never leads to a merge step.
 * Each message names the faulty step and field, never a value the caller sent.
 */
function runIssues(def: PipelineDefinition): KanbanPipelineIssue[] {
  const issues: KanbanPipelineIssue[] = [];
  def.steps.forEach((step, index) => {
    if (step.scope !== 'part' || step.createdBy !== 'daemon') return;
    const failTarget = step.on.fail === undefined ? undefined : def.steps.find((s) => s.id === step.on.fail);
    if (step.kind === 'review' && failTarget?.kind === 'merge') {
      issues.push({ path: ['steps', index, 'on', 'fail'], message: 'a refused review never leads to a merge step: the merge waits for a passing review' });
    }
    // A step run by an agent type that reads the worktree may pass on its
    // contract alone: its pass rule says how it leaves.
    if (step.kind === 'review' && step.agentType === undefined && !step.proof.some((p) => p.id === 'review_verdict')) {
      issues.push({ path: ['steps', index, 'proof'], message: 'a review step needs a review_verdict proof: its verdict is what it passes or fails on' });
    }
    if (step.kind === 'merge' && !step.proof.some((p) => p.id === 'merged_sha')) {
      issues.push({ path: ['steps', index, 'proof'], message: 'a merge step needs a merged_sha proof: the merge guard refuses a merge closed without its sha' });
    }
    // A person's step fails only on the verdict its proof reads from what
    // they hand over (`executableEvents`).
    if (!executableEvents(step).includes('fail') && step.on.fail !== undefined) {
      issues.push({
        path: ['steps', index, 'on', 'fail'],
        message: isHumanStepKind(step.kind)
          ? 'a person\'s step fails only on a review_verdict proof: add one, or remove the fail transition'
          : `a ${step.kind} step never fails: only a review step, or a step a person approves, has a fail transition`,
      });
    }
  });
  return issues;
}

/**
 * Why `values` do not meet `fields` (a plugin step's config, a plugin proof's
 * settings), each issue under `at`. A key the plugin did not declare came
 * from the caller: counted, never named. A declared key is the plugin's
 * word, safe to name.
 */
function declaredValueIssues(
  fields: Record<string, ExtensionField>, values: Record<string, PluginConfigValue>, at: (string | number)[],
): KanbanPipelineIssue[] {
  const issues: KanbanPipelineIssue[] = [];
  const unknown = Object.keys(values).filter((k) => !Object.hasOwn(fields, k));
  if (unknown.length > 0) {
    const declared = Object.keys(fields);
    issues.push({
      path: at,
      message: `${unknown.length === 1 ? 'one field' : `${unknown.length} fields`} not declared by the plugin `
        + `(it reads: ${declared.length ? declared.join(', ') : 'nothing'})`,
    });
  }
  const contract = outputContractOf(fields);
  for (const [key, field] of Object.entries(contract)) {
    const value = values[key];
    const empty = value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (field.required) issues.push({ path: [...at, key], message: `required (${field.type})` });
      continue;
    }
    const defect = typeDefect(field, value);
    if (defect) issues.push({ path: [...at, key], message: defect });
  }
  return issues;
}

function sameField(a: OutputField | undefined, b: OutputField): boolean {
  if (!a || a.type !== b.type || a.required !== b.required) return false;
  if (a.type === 'enum' && b.type === 'enum') return a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
  return true;
}

/**
 * What a plugin step needs beyond the schema: a kind some plugin registers
 * now, config values its declared fields accept, the output contract the
 * kind declares (the proofs read it, the runner checks what `run` hands back
 * against it), and registered proofs reading a field of their type. A
 * definition naming a kind no plugin provides is refused here; one saved
 * before its plugin went away keeps running into `plugin_missing`.
 */
function pluginIssues(def: PipelineDefinition): KanbanPipelineIssue[] {
  const issues: KanbanPipelineIssue[] = [];
  def.steps.forEach((step, index) => {
    if (!isPluginStepKind(step.kind)) return;
    const kind = registeredStepKind(step.kind);
    if (!kind) {
      issues.push({ path: ['steps', index, 'kind'], message: 'no plugin provides this step kind now: install or enable it first' });
      return;
    }
    issues.push(...declaredValueIssues(kind.configFields, step.config ?? {}, ['steps', index, 'config']));
    const contract = outputContractOf(kind.outputFields);
    const keys = Object.keys(step.output);
    if (keys.length !== Object.keys(contract).length || !Object.entries(contract).every(([key, field]) => sameField(step.output[key], field))) {
      issues.push({
        path: ['steps', index, 'output'],
        message: `a ${kind.label} step hands over what its kind declares: ${Object.keys(contract).join(', ') || 'nothing'}`,
      });
    }
    step.proof.forEach((proof, p) => {
      if (!isPluginProof(proof)) return;
      const registered = registeredProof(proof.id);
      if (!registered) {
        issues.push({ path: ['steps', index, 'proof', p, 'id'], message: 'no plugin provides this proof now: install or enable it first' });
        return;
      }
      const field = step.output[proof.field];
      if (field && field.type !== registered.fieldType) {
        issues.push({ path: ['steps', index, 'proof', p, 'field'], message: `proof ${registered.label} reads a ${registered.fieldType} field` });
      }
      issues.push(...declaredValueIssues(registered.settingsFields, proof.settings ?? {}, ['steps', index, 'proof', p, 'settings']));
    });
  });
  return issues;
}

/** The steps of `def` through which the daemon writes on a remote: an
 *  `open_pr` step, or a plugin step whose kind declares `writesRemote`. */
export function remoteWritingSteps(def: Pick<PipelineDefinition, 'steps'>): PipelineStep[] {
  return def.steps.filter((s) => s.kind === 'open_pr' || (isPluginStepKind(s.kind) && registeredStepKind(s.kind)?.writesRemote === true));
}

/** Does saving `def` decide that the daemon writes on a remote (a forge, a
 *  plugin's remote system)? Then the store records who allowed it. */
export function writesRemotely(def: Pick<PipelineDefinition, 'steps'>): boolean {
  return opensPullRequest(def) || remoteWritingSteps(def).length > 0;
}

/**
 * Checks a definition that is about to be stored: its steps' templates
 * resolved first (`resolveStepTemplates`: a step that names one gets its
 * kind, runner, contract and proofs from it), then the slice 1 schema, then
 * what only matters for a user pipeline (not a built-in id, roles that exist,
 * LLM ids the catalogue knows). Returns the parsed definition, every default
 * applied. `templates` defaults to an unscoped lookup (the built-ins and
 * every stored template): the store's writes pass the owner's.
 */
export function validateUserPipeline(
  input: unknown,
  checkModels: StepModelCheck = catalogueModelCheck,
  agentKnown: StepAgentCheck = agentOnDisk,
  agentRepository: StepAgentCheck = agentInOwnRepository,
  templates: TemplateLookup = stepTemplateLookup(null),
  userKnown: StepUserCheck = activeAccountExists,
): PipelineDefinition {
  const resolved = resolveStepTemplates(input, templates);
  if (resolved.issues.length) throw invalid(resolved.issues);
  const parsed = pipelineDefinitionSchema.safeParse(resolved.raw);
  if (!parsed.success) throw invalid(issuesOf(parsed.error));
  const def = parsed.data;
  const issues: KanbanPipelineIssue[] = [];
  // `id` is checked against the built-ins by the callers too, but a stored
  // definition must never claim a built-in id: `definitionFor` would never
  // reach it, and a chain could not tell the two apart.
  if (isBuiltinPipelineId(def.id)) issues.push({ path: ['id'], message: `"${def.id}" is a built-in pipeline id` });
  if (def.builtin) issues.push({ path: ['builtin'], message: 'a user pipeline is never built-in' });
  def.steps.forEach((step, i) => {
    // A person's step waits for an account of the instance: one that does
    // not exist (or no longer signs in) would leave its chain waiting for
    // nobody. Never repeated: the caller knows what it sent.
    if (step.assignee && step.assignee !== 'owner' && !userKnown(step.assignee.user)) {
      issues.push({ path: ['steps', i, 'assignee', 'user'], message: 'unknown account' });
    }
    // A step run by an agent type: a role that exists (the step editor
    // creates none), and models the catalogue knows.
    if (step.agentType !== undefined) {
      if (getRole(step.agentType) === null) issues.push({ path: ['steps', i, 'agentType'], message: 'unknown agent type: pick a role of the roles page' });
      for (const issue of checkModels(step)) issues.push({ path: ['steps', i, ...issue.path], message: issue.message });
      return;
    }
    // A step the daemon runs, or a person's, has no role, which the schema
    // already checked.
    if (step.role === undefined) return;
    if (!KNOWN_ROLES.includes(step.role)) {
      issues.push({ path: ['steps', i, 'role'], message: `unknown role (expected: ${KNOWN_ROLES.join(' | ')})` });
    } else if (step.kind !== 'doc' && step.role === 'doc') {
      // The doc post is the librarian, who only writes docs: a doc step runs
      // on it by default, or on another post (`doc-task.ts`); no other step
      // runs on it.
      issues.push({ path: ['steps', i, 'role'], message: 'only a doc step has the doc role' });
    }
    for (const issue of checkModels(step)) issues.push({ path: ['steps', i, ...issue.path], message: issue.message });
    // Never repeated: the path names the field, the caller knows what it sent.
    if (step.agent !== undefined && !agentKnown(step.agent)) {
      issues.push({ path: ['steps', i, 'agent'], message: 'unknown agent (see timon agent list)' });
    } else if (step.agent !== undefined && !agentRepository(step.agent)) {
      issues.push({ path: ['steps', i, 'agent'], message: 'this agent works outside its project\'s repository: it can run no step' });
    }
  });
  issues.push(...runIssues(def), ...pluginIssues(def));
  if (issues.length) throw invalid(issues);
  // Which plugin provides each extension, at which version: the store's to say.
  return withPluginRecord(def);
}

// ── Visibility and ownership ────────────────────────────────────────────────

export function kanbanPipelineVisibleTo(row: Pick<KanbanPipelineRow, 'owner_user_id'>, viewer: DbViewer | null | undefined): boolean {
  if (!viewer || viewerSeesAll(viewer, 'tasks')) return true;
  return row.owner_user_id !== null && row.owner_user_id === viewer.id;
}

export function kanbanPipelineWritableBy(row: Pick<KanbanPipelineRow, 'owner_user_id'>, viewer: DbViewer | null | undefined): boolean {
  if (!viewer || viewer.isSuperadmin) return true;
  return row.owner_user_id !== null && row.owner_user_id === viewer.id;
}

// ── Reading ─────────────────────────────────────────────────────────────────

function fromBuiltin(def: PipelineDefinition): KanbanPipeline {
  // A copy (the built-ins are frozen and shared by every caller) naming the
  // template of each step. The dispatcher freezes a built-in from
  // `builtinDefinitionFor`, never from here, and a duplicate copies that one
  // too: neither carries the references.
  return { definition: withBuiltinTemplateRefs(def), builtin: true, owner_user_id: null, created_at: null, updated_at: null };
}

/** A row as a pipeline; null when its definition can no longer be trusted. */
function fromRow(row: KanbanPipelineRow): KanbanPipeline | null {
  const def = readPipelineCopy({ pipeline_id: row.id, version: row.version, definition: row.definition });
  if (!def || def.id !== row.id || def.builtin) return null;
  return { definition: def, builtin: false, owner_user_id: row.owner_user_id, created_at: row.created_at, updated_at: row.updated_at };
}

/** Built-ins first (in their usual order), then the user pipelines the viewer
 *  sees, oldest first. A stored row that no longer passes the schema is left
 *  out rather than shown as something it cannot run. */
export function listKanbanPipelines(viewer: DbViewer | null | undefined): KanbanPipeline[] {
  const users = dbApi.listKanbanPipelines()
    .filter((row) => kanbanPipelineVisibleTo(row, viewer))
    .map(fromRow)
    .filter((p): p is KanbanPipeline => p !== null);
  return [...BUILTIN_PIPELINES.map(fromBuiltin), ...users];
}

/** A pipeline by id, null when unknown or not visible to the viewer. */
export function getKanbanPipeline(id: string, viewer: DbViewer | null | undefined): KanbanPipeline | null {
  if (isBuiltinPipelineId(id)) return fromBuiltin(BUILTIN_PIPELINES.find((d) => d.id === id)!);
  const row = dbApi.getKanbanPipeline(id);
  if (!row || !kanbanPipelineVisibleTo(row, viewer)) return null;
  return fromRow(row);
}

/**
 * A pipeline by id as the account `ownerUserId` sees it, for the moments no
 * request is left to read the viewer from (a series plan answered for a
 * mission, a task the dispatcher launches for its owner). No owning account
 * (a single-user install) reads unscoped, as every other read of such a row
 * does; the operator (the daemon-token before any account) reads as the
 * superadmin it wrote as; an account that no longer exists sees nothing.
 */
export function getKanbanPipelineForAccount(id: string, ownerUserId: string | null): KanbanPipeline | null {
  const viewer = ownerViewer(ownerUserId);
  if (viewer === undefined) return null;
  return getKanbanPipeline(id, viewer);
}

/** Every pipeline the account `ownerUserId` sees (`getKanbanPipelineForAccount`
 *  for one), built-ins first: what a series plan card offers that account. */
export function listKanbanPipelinesForAccount(ownerUserId: string | null): KanbanPipeline[] {
  const viewer = ownerViewer(ownerUserId);
  if (viewer === undefined) return BUILTIN_PIPELINES.map(fromBuiltin);
  return listKanbanPipelines(viewer);
}

/** The visible row, or why the viewer may not write it. */
function writableRow(id: string, viewer: DbViewer | null | undefined): KanbanPipelineRow {
  if (isBuiltinPipelineId(id)) throw new KanbanPipelineError('forbidden', `"${id}" is a built-in pipeline: duplicate it to change it`);
  const row = dbApi.getKanbanPipeline(id);
  if (!row || !kanbanPipelineVisibleTo(row, viewer)) throw new KanbanPipelineError('not_found', `unknown pipeline "${id}"`);
  if (!kanbanPipelineWritableBy(row, viewer)) throw new KanbanPipelineError('forbidden', `pipeline "${id}" belongs to another account`);
  return row;
}

// ── Writing ─────────────────────────────────────────────────────────────────

const idSchema = pipelineDefinitionSchema.shape.id;
const nameSchema = pipelineDefinitionSchema.shape.name;

/** What a caller sends to create a pipeline: the id is derived from the name
 *  when absent; version and `builtin` are the store's to set. */
export const kanbanPipelineCreateSchema = z.strictObject({
  id: idSchema.optional(),
  name: nameSchema,
  steps: z.array(z.unknown()),
  /** How the work lands (`pipelineLandingSchema`); absent or null = the
   *  project decides. Judged with the steps, so a refusal is located. */
  landing: z.unknown().optional(),
});

/** What a caller sends to change a pipeline. `version`, when sent, is the
 *  version the change was made from: a newer stored one is a conflict
 *  instead of a silent overwrite. `expectedCreatedAt`, when sent, is the
 *  creation date of the stored record it was made from: a pipeline deleted
 *  and created again under its id starts at version 1 again, and only that
 *  date tells it from the one the change was made on. */
export const kanbanPipelineUpdateSchema = z.strictObject({
  name: nameSchema.optional(),
  steps: z.array(z.unknown()).optional(),
  /** Absent keeps the stored landing, null removes it. */
  landing: z.unknown().optional(),
  version: z.number().int().min(1).optional(),
  expectedCreatedAt: z.number().int().min(0).optional(),
});

/** The raw `landing` field of a definition about to be judged: none when null. */
function landingField(landing: unknown): { landing?: unknown } {
  return landing === undefined || landing === null ? {} : { landing };
}

export const kanbanPipelineDuplicateSchema = z.strictObject({
  id: idSchema.optional(),
  name: nameSchema.optional(),
});

function parseBody<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw invalid(issuesOf(parsed.error));
  return parsed.data;
}

/** A free id from a name: `My flow!` → `my-flow`, then `my-flow-2`… when taken. */
function freeIdFrom(base: string): string {
  let stem = base.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 32);
  if (!stem) stem = 'pipeline';
  const taken = (id: string) => isBuiltinPipelineId(id) || dbApi.getKanbanPipeline(id) !== undefined;
  if (!taken(stem)) return stem;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  throw new KanbanPipelineError('conflict', `no free id left for "${stem}": choose one`);
}

function claimedId(id: string): void {
  if (isBuiltinPipelineId(id)) {
    throw new KanbanPipelineError('invalid', `"${id}" is a built-in pipeline id`, [{ path: ['id'], message: `reserved for the built-in pipelines (${PIPELINES.join(', ')})` }]);
  }
}


/**
 * Who allowed the pipeline to write on a remote, for a definition with an
 * `open_pr` step or a plugin step whose kind writes remotely. The record of
 * `current` (the stored definition, on an edit) is kept while every
 * remote-writing step of `def` is one it covers, unchanged: an edit elsewhere
 * keeps the first decision. Anything else (a new pipeline, a duplicate, a
 * remote-writing step added or changed) is a new decision: the writer's, now,
 * read from the caller of the write, never from the body (whose schemas have
 * no such field); the operator (the daemon token, an install without
 * accounts) is recorded with no user. A writer that may not decide
 * (`decidesRemoteWrites: false`, a plugin) is refused instead.
 */
function remoteWritesOf(
  def: PipelineDefinition, current: PipelineDefinition | undefined, viewer: DbViewer | null | undefined, now: number,
  opts: KanbanPipelineWriteOptions,
): PipelineDefinition {
  const { remoteWrites: _dropped, ...rest } = def;
  const remote = remoteWritingSteps(def);
  if (remote.length === 0) return rest;
  const steps = remote.map((s) => s.id);
  if (current?.remoteWrites) {
    const covered = new Set(coveredRemoteSteps(current));
    const before = new Map(current.steps.map((s) => [s.id, JSON.stringify(s)]));
    if (remote.every((s) => covered.has(s.id) && before.get(s.id) === JSON.stringify(s))) {
      return { ...rest, remoteWrites: { ...current.remoteWrites, steps } };
    }
  }
  if (opts.decidesRemoteWrites === false) {
    const step = remote.find((s) => !current?.remoteWrites || !coveredRemoteSteps(current).includes(s.id)) ?? remote[0]!;
    throw new KanbanPipelineError('denied', `step "${step.id}" writes on a remote: only a person allows that, by saving or duplicating the pipeline in the editor`);
  }
  const user = viewer ? dbApi.getUserById(viewer.id) : undefined;
  return { ...rest, remoteWrites: { userId: user?.id ?? null, name: (user?.name ?? '').slice(0, 200), at: now, steps } };
}

function store(def: PipelineDefinition, ownerUserId: string | null, now: number): KanbanPipeline {
  const row: KanbanPipelineRow = {
    id: def.id, name: def.name, owner_user_id: ownerUserId, definition: JSON.stringify(def),
    version: def.version, created_at: now, updated_at: now,
  };
  if (!dbApi.insertKanbanPipeline(row)) throw new KanbanPipelineError('conflict', `the pipeline id "${def.id}" is already taken`);
  return { definition: def, builtin: false, owner_user_id: ownerUserId, created_at: now, updated_at: now };
}

/** Creates a user pipeline owned by the viewer, at version 1. */
export function createKanbanPipeline(
  input: unknown,
  viewer: DbViewer | null | undefined,
  opts: KanbanPipelineWriteOptions = {},
): KanbanPipeline {
  const body = parseBody(kanbanPipelineCreateSchema, input);
  if (body.id !== undefined) claimedId(body.id);
  const id = body.id ?? freeIdFrom(body.name);
  const def = authorized(validateUserPipeline(
    { id, name: body.name, version: 1, builtin: false, steps: body.steps, ...landingField(body.landing) },
    opts.checkModels, opts.agentKnown, opts.agentRepository, opts.templates ?? stepTemplateLookup(viewer), opts.userKnown,
  ), opts);
  const now = (opts.now ?? Date.now)();
  if (opts.dryRun) {
    // The insert is what finds a taken id: a dry run, which skips it, asks.
    if (dbApi.getKanbanPipeline(def.id)) throw new KanbanPipelineError('conflict', `the pipeline id "${def.id}" is already taken`);
    return unstored(def, viewer?.id ?? null);
  }
  return store(remoteWritesOf(def, undefined, viewer, now, opts), viewer?.id ?? null, now);
}

/** What a dry run answers: the definition as it would be stored, without
 *  any remote-writes record (nobody decided yet), and no dates. */
function unstored(def: PipelineDefinition, ownerUserId: string | null): KanbanPipeline {
  const { remoteWrites: _none, ...rest } = def;
  return { definition: rest, builtin: false, owner_user_id: ownerUserId, created_at: null, updated_at: null };
}

/**
 * Changes the name and/or the steps of a user pipeline and increments its
 * version. A chain already started keeps the version it froze; the new one
 * applies to the roots that start from now on.
 */
export function updateKanbanPipeline(
  id: string,
  input: unknown,
  viewer: DbViewer | null | undefined,
  opts: KanbanPipelineWriteOptions = {},
): KanbanPipeline {
  const body = parseBody(kanbanPipelineUpdateSchema, input);
  const row = writableRow(id, viewer);
  const current = fromRow(row);
  // A stored row that no longer passes the schema can still be repaired by
  // sending its steps again; without them there is nothing valid to keep.
  if (!current && body.steps === undefined) {
    throw invalid([{ path: ['steps'], message: 'the stored definition is no longer valid: send the steps again' }]);
  }
  if (body.version !== undefined && body.version !== row.version) {
    throw new KanbanPipelineError('conflict', `pipeline "${id}" is at version ${row.version}, not ${body.version}: reload it`);
  }
  if (body.expectedCreatedAt !== undefined && body.expectedCreatedAt !== row.created_at) {
    throw new KanbanPipelineError('conflict', `pipeline "${id}" was deleted and created again since: reload it`);
  }
  let def = validateUserPipeline({
    id,
    name: body.name ?? row.name,
    version: row.version + 1,
    builtin: false,
    steps: body.steps ?? current!.definition.steps,
    ...landingField(body.landing === undefined ? current?.definition.landing : body.landing),
  // The templates its owner sees: whoever edits it, the pipeline runs for them.
  }, opts.checkModels, opts.agentKnown, opts.agentRepository, opts.templates ?? stepTemplateLookupForAccount(row.owner_user_id), opts.userKnown);
  authorized(def, opts);
  if (opts.dryRun) return { ...unstored(def, row.owner_user_id), created_at: row.created_at, updated_at: row.updated_at };
  const now = (opts.now ?? Date.now)();
  // A pipeline that already wrote on a remote keeps who allowed it while its
  // remote-writing steps stay as they were; one that starts to, or changes or
  // adds such a step, records this writer, and one that stops drops the record.
  def = remoteWritesOf(def, current?.definition, viewer, now, opts);
  if (!dbApi.updateKanbanPipeline(id, row.version, { name: def.name, definition: JSON.stringify(def), version: def.version, updated_at: now })) {
    throw new KanbanPipelineError('conflict', `pipeline "${id}" changed meanwhile: reload it`);
  }
  return { definition: def, builtin: false, owner_user_id: row.owner_user_id, created_at: row.created_at, updated_at: now };
}

/**
 * A new user pipeline, owned by the viewer, from a built-in or from a user
 * pipeline the viewer sees: same steps, a new id, version 1. The copy goes
 * through the user checks like any creation (a built-in's roles and kinds
 * pass them as they are).
 */
export function duplicateKanbanPipeline(
  sourceId: string,
  input: unknown,
  viewer: DbViewer | null | undefined,
  opts: KanbanPipelineWriteOptions = {},
): KanbanPipeline {
  const body = parseBody(kanbanPipelineDuplicateSchema, input ?? {});
  const source = getKanbanPipeline(sourceId, viewer);
  if (!source) throw new KanbanPipelineError('not_found', `unknown pipeline "${sourceId}"`);
  if (body.id !== undefined) claimedId(body.id);
  const name = body.name ?? `${source.definition.name} (copy)`.slice(0, 120);
  const id = body.id ?? freeIdFrom(`${source.definition.id}-copy`);
  // A built-in's copy keeps its steps as the built-in writes them, inline: a
  // step resolved from a built-in template is that same step, and a copy made
  // before the step library existed reads the same as one made today.
  const steps: unknown[] = structuredClone(source.builtin ? builtinDefinitionFor(source.definition.id).steps : source.definition.steps);
  const def = authorized(validateUserPipeline(
    { id, name, version: 1, builtin: false, steps, ...landingField(source.definition.landing) },
    opts.checkModels, opts.agentKnown, opts.agentRepository, opts.templates ?? stepTemplateLookup(viewer), opts.userKnown,
  ), opts);
  // The copy keeps the steps, not the decision: whoever duplicates allows it anew.
  const now = (opts.now ?? Date.now)();
  return store(remoteWritesOf(def, undefined, viewer, now, opts), viewer?.id ?? null, now);
}

/**
 * Deletes a user pipeline. Never refused because a chain uses it: every
 * started chain carries its own frozen copy (`chain_pipelines`), which this
 * does not touch, so it runs to its end on the definition it started with.
 */
export function deleteKanbanPipeline(id: string, viewer: DbViewer | null | undefined): void {
  writableRow(id, viewer);
  dbApi.deleteKanbanPipeline(id);
}
