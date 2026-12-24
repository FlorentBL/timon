/**
 * Kanban step templates written by an account: storage and the core
 * operations (list, get, create, update, duplicate, delete) the routes, the
 * MCP tools and the CLI share, and the lookup a pipeline resolves its steps
 * with (`resolveStepTemplates`).
 *
 * The built-ins (`code`, `review`, `merge`, `doc`) live in code
 * (`step-template-definition.ts`): listed and readable here, never stored,
 * never written; duplicating one is how an account starts from it.
 *
 * Every version of a template is kept: a pipeline step names the version it
 * was resolved from, and saving a pipeline is when it takes a template's
 * changes. A chain freezes the resolved steps with its definition, so nothing
 * done to a template changes a chain in flight. A template some pipeline uses
 * cannot be deleted.
 *
 * Visibility and writing follow the pipelines' rules (`kanban-pipelines.ts`):
 * its owner sees it, an account that sees every task sees every template;
 * writing is its owner's or a superadmin's.
 */
import { z } from 'zod';
import { dbApi, viewerSeesAll, TASK_TYPES, type DbViewer, type KanbanStepTemplateRow } from './db.js';
import {
  agentInOwnRepository, agentOnDisk, catalogueModelCheck, KanbanPipelineError,
  type KanbanPipelineIssue, type StepAgentCheck, type StepModelCheck,
} from './kanban-pipelines.js';
import type { PipelineDefinition, PipelineStep, StepProof } from './pipeline-definition.js';
import { getRole } from './agent-roles.js';
import {
  BUILTIN_STEP_TEMPLATES, BUILTIN_TEMPLATE_IDS, defaultRepositoryOf, isBuiltinTemplateId, parseTemplateRef, stepTemplateSchema,
  type StepTemplate, type TemplateLookup,
} from './step-template-definition.js';
import { OPERATOR_VIEWER_ID, operatorViewer } from './users/identity.js';

/** A template as the operations return it. */
export type KanbanStepTemplate = {
  template: StepTemplate;
  builtin: boolean;
  /** Null for a built-in, and for a row an unscoped caller created. */
  owner_user_id: string | null;
  created_at: number | null;
  updated_at: number | null;
};

export type KanbanStepTemplateWriteOptions = {
  checkModels?: StepModelCheck;
  agentKnown?: StepAgentCheck;
  agentRepository?: StepAgentCheck;
  /** Is there an agent role of this id? (a step's agent type; tests). */
  roleKnown?: (id: string) => boolean;
  /** Does an account of this id exist? (a person's step assignee; tests). */
  userKnown?: (id: string) => boolean;
  now?: () => number;
  /** As for a pipeline: whether the writer may select the models it names. */
  authorize?: (template: StepTemplate) => string | null;
  /** Checks everything a write checks (an id already taken included) and answers the template it would
   *  store, storing nothing: an agent's proposal (`kanban-proposals.ts`). */
  dryRun?: boolean;
};

// ── Issues ──────────────────────────────────────────────────────────────────

/** The keys a template's schema declares, beside the step's own: only these
 *  are repeated in an issue (`kanban-pipelines.ts` explains why). */
const TEMPLATE_KEYS: ReadonlySet<string> = new Set([
  'id', 'name', 'version', 'builtin', 'icon', 'description', 'executor', 'kind', 'runner', 'assignee', 'role', 'agent', 'user',
  'agentType', 'repository', 'passWhen', 'rule', 'passing',
  'instructions', 'backend', 'model', 'fallbackBackend', 'fallbackModel', 'output', 'proof', 'capabilities',
  'type', 'values', 'required', 'field', 'equals', 'settings',
  'owner_user_id', 'created_at', 'updated_at', 'reset', 'expectedCreatedAt',
]);

function safeKey(key: PropertyKey): string | number {
  if (typeof key === 'number') return key;
  const text = String(key);
  return TEMPLATE_KEYS.has(text) ? text : '(field)';
}

function issuesOf(error: z.ZodError): KanbanPipelineIssue[] {
  return error.issues.map((i) => {
    const path = i.path.map(safeKey);
    if (i.code === 'unrecognized_keys') {
      const named = i.keys.filter((k) => TEMPLATE_KEYS.has(k));
      const hidden = i.keys.length - named.length;
      const parts = [...named, ...(hidden ? [hidden === 1 ? 'one other' : `${hidden} others`] : [])];
      return { path, message: `unknown field${i.keys.length > 1 ? 's' : ''}: ${parts.join(', ')}` };
    }
    return { path, message: i.message };
  });
}

function invalid(issues: KanbanPipelineIssue[]): KanbanPipelineError {
  const text = issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
  return new KanbanPipelineError('invalid', `invalid step template: ${text}`, issues);
}

const KNOWN_ROLES: readonly string[] = TASK_TYPES;

/** Is there an agent role of this id, built-in or created on the roles page? */
export function roleExists(id: string): boolean {
  return getRole(id) !== null;
}

function accountExists(id: string): boolean {
  return dbApi.getUserById(id) !== undefined;
}

/**
 * Checks a template about to be stored: its schema, then what only the store
 * can judge (not a built-in id, a post that exists, LLM ids the catalogue
 * knows, a named agent or assignee that exists). Returns it with every
 * default applied.
 */
export function validateStepTemplate(input: unknown, opts: KanbanStepTemplateWriteOptions = {}): StepTemplate {
  const parsed = stepTemplateSchema.safeParse(input);
  if (!parsed.success) throw invalid(issuesOf(parsed.error));
  const t = parsed.data;
  const issues: KanbanPipelineIssue[] = [];
  if (isBuiltinTemplateId(t.id)) issues.push({ path: ['id'], message: `"${t.id}" is a built-in step template id` });
  if (t.builtin) issues.push({ path: ['builtin'], message: 'a step template of an account is never built-in' });
  // Picked among the roles that exist: the step editor creates none.
  if (t.agentType !== undefined && !(opts.roleKnown ?? roleExists)(t.agentType)) {
    issues.push({ path: ['agentType'], message: 'unknown agent type: pick a role of the roles page' });
  }
  if (t.runner) {
    if (!KNOWN_ROLES.includes(t.runner.role)) {
      issues.push({ path: ['runner', 'role'], message: `unknown role (expected: ${KNOWN_ROLES.join(' | ')})` });
    }
    // Never repeated: the path names the field, the caller knows what it sent.
    const agent = t.runner.agent;
    if (agent !== undefined && !(opts.agentKnown ?? agentOnDisk)(agent)) {
      issues.push({ path: ['runner', 'agent'], message: 'unknown agent (see timon agent list)' });
    } else if (agent !== undefined && !(opts.agentRepository ?? agentInOwnRepository)(agent)) {
      issues.push({ path: ['runner', 'agent'], message: 'this agent works outside its project\'s repository: it can run no step' });
    }
  }
  if (t.assignee && t.assignee !== 'owner' && !(opts.userKnown ?? accountExists)(t.assignee.user)) {
    issues.push({ path: ['assignee', 'user'], message: 'unknown account' });
  }
  const asStep = { id: t.id, backend: t.backend, model: t.model, fallbackBackend: t.fallbackBackend, fallbackModel: t.fallbackModel } as PipelineStep;
  for (const issue of (opts.checkModels ?? catalogueModelCheck)(asStep)) issues.push(issue);
  if (issues.length) throw invalid(issues);
  return t;
}

// ── Visibility and ownership ────────────────────────────────────────────────

export function stepTemplateVisibleTo(row: Pick<KanbanStepTemplateRow, 'owner_user_id'>, viewer: DbViewer | null | undefined): boolean {
  if (!viewer || viewerSeesAll(viewer, 'tasks')) return true;
  return row.owner_user_id !== null && row.owner_user_id === viewer.id;
}

export function stepTemplateWritableBy(row: Pick<KanbanStepTemplateRow, 'owner_user_id'>, viewer: DbViewer | null | undefined): boolean {
  if (!viewer || viewer.isSuperadmin) return true;
  return row.owner_user_id !== null && row.owner_user_id === viewer.id;
}

// ── Reading ─────────────────────────────────────────────────────────────────

function fromBuiltin(t: StepTemplate): KanbanStepTemplate {
  return { template: structuredClone(t), builtin: true, owner_user_id: null, created_at: null, updated_at: null };
}

/** A row as a template; null when it can no longer be trusted. */
function fromRow(row: KanbanStepTemplateRow): KanbanStepTemplate | null {
  let raw: unknown;
  try { raw = JSON.parse(row.definition); } catch { return null; }
  const parsed = stepTemplateSchema.safeParse(raw);
  if (!parsed.success || parsed.data.id !== row.id || parsed.data.version !== row.version || parsed.data.builtin) return null;
  return { template: parsed.data, builtin: false, owner_user_id: row.owner_user_id, created_at: row.created_at, updated_at: row.updated_at };
}

/** Built-ins first, then the latest version of every template the viewer sees. */
export function listStepTemplates(viewer: DbViewer | null | undefined): KanbanStepTemplate[] {
  const users = dbApi.listKanbanStepTemplates()
    .filter((row) => stepTemplateVisibleTo(row, viewer))
    .map(fromRow)
    .filter((t): t is KanbanStepTemplate => t !== null);
  return [...BUILTIN_STEP_TEMPLATES.map(fromBuiltin), ...users];
}

/** A template by id (its latest version, or `version`), null when unknown or
 *  not visible to the viewer. */
export function getStepTemplate(id: string, viewer: DbViewer | null | undefined, version: number | null = null): KanbanStepTemplate | null {
  if (isBuiltinTemplateId(id)) {
    const builtin = BUILTIN_STEP_TEMPLATES.find((t) => t.id === id)!;
    return version === null || version === builtin.version ? fromBuiltin(builtin) : null;
  }
  const row = dbApi.getKanbanStepTemplate(id, version);
  if (!row || !stepTemplateVisibleTo(row, viewer)) return null;
  return fromRow(row);
}

/**
 * The viewer an owner id reads with: null for no account (unscoped), the
 * operator for the id the daemon-token writes with before any account exists
 * (a superadmin, as on the request that wrote the row), undefined when the
 * account no longer exists.
 */
export function ownerViewer(userId: string | null): DbViewer | null | undefined {
  if (!userId) return null;
  if (userId === OPERATOR_VIEWER_ID) return operatorViewer();
  const user = dbApi.getUserById(userId);
  if (!user) return undefined;
  return { id: user.id, isSuperadmin: user.is_superadmin, permissions: dbApi.listPermissionsForUser(user.id) };
}

/** How a pipeline of `viewer` resolves its steps' templates. */
export function stepTemplateLookup(viewer: DbViewer | null | undefined): TemplateLookup {
  return (id, version) => getStepTemplate(id, viewer, version)?.template ?? null;
}

/** As `stepTemplateLookup`, for the account `userId` (null: unscoped); an
 *  account that no longer exists resolves the built-ins only. */
export function stepTemplateLookupForAccount(userId: string | null): TemplateLookup {
  const viewer = ownerViewer(userId);
  if (viewer === undefined) return (id, version) => (isBuiltinTemplateId(id) ? getStepTemplate(id, null, version)?.template ?? null : null);
  return stepTemplateLookup(viewer);
}

/**
 * The first step of a user pipeline whose template no longer resolves for
 * the pipeline's owner, or null: the pipeline cannot be launched, and a root
 * created with it is blocked at its first start. A built-in never has one.
 */
export function unresolvedTemplateStep(def: PipelineDefinition): PipelineStep | null {
  if (def.builtin) return null;
  if (!def.steps.some((s) => s.template !== undefined)) return null;
  const owner = dbApi.getKanbanPipeline(def.id)?.owner_user_id ?? null;
  const lookup = stepTemplateLookupForAccount(owner);
  for (const step of def.steps) {
    if (step.template === undefined) continue;
    const ref = parseTemplateRef(step.template);
    if (!ref || !lookup(ref.id, ref.version)) return step;
  }
  return null;
}

/** The visible row, or why the viewer may not write it. */
function writableRow(id: string, viewer: DbViewer | null | undefined): KanbanStepTemplateRow {
  if (isBuiltinTemplateId(id)) throw new KanbanPipelineError('forbidden', `"${id}" is a built-in step template: duplicate it to change it`);
  const row = dbApi.getKanbanStepTemplate(id);
  if (!row || !stepTemplateVisibleTo(row, viewer)) throw new KanbanPipelineError('not_found', `unknown step template "${id}"`);
  if (!stepTemplateWritableBy(row, viewer)) throw new KanbanPipelineError('forbidden', `step template "${id}" belongs to another account`);
  return row;
}

// ── Writing ─────────────────────────────────────────────────────────────────

const idSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, 'lowercase letters, digits, "-" or "_", 40 characters at most');
const nameSchema = z.string().trim().min(1).max(120);

/** The fields of a template a caller writes; `id`, `version` and `builtin`
 *  are the store's to set (an id may be chosen on creation). */
const TEMPLATE_FIELDS = [
  'icon', 'description', 'executor', 'agentType', 'repository', 'passWhen', 'kind', 'runner', 'assignee', 'instructions',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'output', 'proof', 'capabilities',
] as const;
const fields = Object.fromEntries(TEMPLATE_FIELDS.map((k) => [k, z.unknown().optional()])) as Record<(typeof TEMPLATE_FIELDS)[number], z.ZodOptional<z.ZodUnknown>>;

export const stepTemplateCreateSchema = z.strictObject({ id: idSchema.optional(), name: nameSchema, ...fields });

/** The fields a change may reset: each one is optional or has a default,
 *  which a reset brings back (no icon, an empty description or instructions,
 *  the post named after the kind, the chain root's owner, the agent's own
 *  models, the capabilities the kind and proofs give). */
export const RESETTABLE_TEMPLATE_FIELDS = [
  'icon', 'description', 'runner', 'assignee', 'instructions',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'capabilities',
] as const;

/** A change replaces the template's fields with the ones sent (the others
 *  are kept, so a field left out is never a reset); `reset` names the fields
 *  that go back to their default; `version` is the version it was made from,
 *  and `expectedCreatedAt` the creation date of the stored template it was
 *  made from (one deleted and created again starts at version 1 again). */
export const stepTemplateUpdateSchema = z.strictObject({
  name: nameSchema.optional(),
  version: z.number().int().min(1).optional(),
  expectedCreatedAt: z.number().int().min(0).optional(),
  reset: z.array(z.enum(RESETTABLE_TEMPLATE_FIELDS)).max(RESETTABLE_TEMPLATE_FIELDS.length).optional(),
  ...fields,
}).superRefine((body, ctx) => {
  for (const key of new Set(body.reset ?? [])) {
    if (body[key] !== undefined) ctx.addIssue({ code: 'custom', path: ['reset'], message: `${key} is both sent and reset: send one or the other` });
  }
});

export const stepTemplateDuplicateSchema = z.strictObject({ id: idSchema.optional(), name: nameSchema.optional() });

function parseBody<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw invalid(issuesOf(parsed.error));
  return parsed.data;
}

function freeIdFrom(base: string): string {
  let stem = base.toLowerCase().normalize('NFKD').replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 32);
  if (!stem) stem = 'step';
  const taken = (id: string) => isBuiltinTemplateId(id) || dbApi.getKanbanStepTemplate(id) !== undefined;
  if (!taken(stem)) return stem;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  throw new KanbanPipelineError('conflict', `no free id left for "${stem}": choose one`);
}

function claimedId(id: string): void {
  if (isBuiltinTemplateId(id)) {
    throw new KanbanPipelineError('invalid', `"${id}" is a built-in step template id`, [
      { path: ['id'], message: `reserved for the built-in step templates (${BUILTIN_TEMPLATE_IDS.join(', ')})` },
    ]);
  }
}

/** Only the fields that were sent: an absent one is not written as undefined. */
function sentFields(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(TEMPLATE_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
}

function authorized(t: StepTemplate, opts: KanbanStepTemplateWriteOptions): StepTemplate {
  const refusal = opts.authorize?.(t);
  if (refusal) throw new KanbanPipelineError('denied', refusal);
  return t;
}

function store(t: StepTemplate, ownerUserId: string | null, createdAt: number, now: number): void {
  const row: KanbanStepTemplateRow = {
    id: t.id, version: t.version, name: t.name, owner_user_id: ownerUserId, definition: JSON.stringify(t),
    created_at: createdAt, updated_at: now,
  };
  if (!dbApi.insertKanbanStepTemplate(row)) {
    throw new KanbanPipelineError('conflict', t.version === 1
      ? `the step template id "${t.id}" is already taken`
      : `step template "${t.id}" changed meanwhile: reload it`);
  }
}

/** Creates a step template owned by the viewer, at version 1. */
export function createStepTemplate(input: unknown, viewer: DbViewer | null | undefined, opts: KanbanStepTemplateWriteOptions = {}): KanbanStepTemplate {
  const body = parseBody(stepTemplateCreateSchema, input);
  if (body.id !== undefined) claimedId(body.id);
  const id = body.id ?? freeIdFrom(body.name);
  const t = authorized(validateStepTemplate({ ...sentFields(body), id, name: body.name, version: 1, builtin: false }, opts), opts);
  if (opts.dryRun) {
    // The insert is what finds a taken id: a dry run, which skips it, asks.
    if (dbApi.getKanbanStepTemplate(t.id)) throw new KanbanPipelineError('conflict', `the step template id "${t.id}" is already taken`);
    return { template: t, builtin: false, owner_user_id: viewer?.id ?? null, created_at: null, updated_at: null };
  }
  const now = (opts.now ?? Date.now)();
  store(t, viewer?.id ?? null, now, now);
  return { template: t, builtin: false, owner_user_id: viewer?.id ?? null, created_at: now, updated_at: now };
}

/**
 * Writes a new version of a step template: the fields sent replace the
 * current version's, the fields named in `reset` go back to their default,
 * the others are kept. Earlier versions stay, so the
 * pipelines that use them keep meaning what they meant until they are saved
 * again.
 */
export function updateStepTemplate(id: string, input: unknown, viewer: DbViewer | null | undefined, opts: KanbanStepTemplateWriteOptions = {}): KanbanStepTemplate {
  const body = parseBody(stepTemplateUpdateSchema, input);
  const row = writableRow(id, viewer);
  if (body.version !== undefined && body.version !== row.version) {
    throw new KanbanPipelineError('conflict', `step template "${id}" is at version ${row.version}, not ${body.version}: reload it`);
  }
  if (body.expectedCreatedAt !== undefined && body.expectedCreatedAt !== row.created_at) {
    throw new KanbanPipelineError('conflict', `step template "${id}" was deleted and created again since: reload it`);
  }
  const current = fromRow(row);
  let base: Record<string, unknown> = {};
  if (current) {
    const { id: _id, name: _name, version: _version, builtin: _builtin, ...rest } = current.template;
    base = rest;
    // What the store derived from the fields a change replaces is derived
    // again, unless the change sends it too: the capabilities from the kind
    // and the proofs, the default runner from the kind, and whatever belongs
    // only to the other executor.
    const settingsSent = body.agentType !== undefined || body.repository !== undefined || body.passWhen !== undefined;
    if ((body.kind !== undefined || body.proof !== undefined || settingsSent) && body.capabilities === undefined) delete base.capabilities;
    // An agent type sent converts a template stored with a kind: its kind and
    // post go, and a repository setting that was the old type's default
    // follows the new type.
    if (body.agentType !== undefined) {
      if (body.kind === undefined) delete base.kind;
      if (body.runner === undefined) delete base.runner;
      const old = current.template.agentType;
      if (body.repository === undefined && (old === undefined || current.template.repository === defaultRepositoryOf(old))) delete base.repository;
    }
    // A new pass rule replaces the proof the old one compiled to.
    if (body.passWhen !== undefined && body.proof === undefined && Array.isArray(base.proof)) {
      base.proof = (base.proof as StepProof[]).filter((p) => p.id !== 'review_verdict' && p.id !== 'approved_by_human');
    }
    const runner = current.template.runner;
    if (body.kind !== undefined && body.runner === undefined && runner && runner.agent === undefined && runner.role === current.template.kind) {
      delete base.runner;
    }
    if (body.executor !== undefined && body.executor !== current.template.executor) {
      for (const key of ['agentType', 'repository', 'passWhen', 'kind', 'runner', 'assignee', 'backend', 'model', 'fallbackBackend', 'fallbackModel', 'capabilities']) {
        if (body[key as (typeof TEMPLATE_FIELDS)[number]] === undefined) delete base[key];
      }
    }
    // The template's schema fills a default for what is not there: removed
    // from the current version, a field takes it again.
    for (const key of body.reset ?? []) delete base[key];
  } else if (body.executor === undefined) {
    throw invalid([{ path: [], message: 'the stored step template is no longer valid: send all its fields again' }]);
  }
  const t = authorized(validateStepTemplate({
    ...base, ...sentFields(body), id, name: body.name ?? row.name, version: row.version + 1, builtin: false,
  }, opts), opts);
  if (opts.dryRun) return { template: t, builtin: false, owner_user_id: row.owner_user_id, created_at: row.created_at, updated_at: row.updated_at };
  const now = (opts.now ?? Date.now)();
  store(t, row.owner_user_id, row.created_at, now);
  return { template: t, builtin: false, owner_user_id: row.owner_user_id, created_at: row.created_at, updated_at: now };
}

/** A new template owned by the viewer, copied from a built-in or a template
 *  the viewer sees (its latest version): a new id, version 1. */
export function duplicateStepTemplate(
  sourceId: string, input: unknown, viewer: DbViewer | null | undefined, opts: KanbanStepTemplateWriteOptions = {},
): KanbanStepTemplate {
  const body = parseBody(stepTemplateDuplicateSchema, input ?? {});
  const source = getStepTemplate(sourceId, viewer);
  if (!source) throw new KanbanPipelineError('not_found', `unknown step template "${sourceId}"`);
  if (body.id !== undefined) claimedId(body.id);
  const { id: _id, name: sourceName, version: _version, builtin: _builtin, ...rest } = structuredClone(source.template);
  // A built-in names its agent type only to show it: the copy runs exactly
  // as the built-in does, on its kind and post.
  if (source.builtin) delete rest.agentType;
  const name = body.name ?? `${sourceName} (copy)`.slice(0, 120);
  const id = body.id ?? freeIdFrom(`${source.template.id}-copy`);
  const t = authorized(validateStepTemplate({ ...rest, id, name, version: 1, builtin: false }, opts), opts);
  const now = (opts.now ?? Date.now)();
  store(t, viewer?.id ?? null, now, now);
  return { template: t, builtin: false, owner_user_id: viewer?.id ?? null, created_at: now, updated_at: now };
}

/** The stored pipelines that name a version of the template `id`. */
function pipelinesUsing(id: string): { id: string; owner_user_id: string | null }[] {
  const prefix = `${id}@`;
  return dbApi.listKanbanPipelines().filter((row) => {
    let raw: unknown;
    try { raw = JSON.parse(row.definition); } catch { return false; }
    const steps = (raw as { steps?: unknown } | null)?.steps;
    return Array.isArray(steps) && steps.some((s) => typeof (s as { template?: unknown } | null)?.template === 'string'
      && (s as { template: string }).template.startsWith(prefix));
  }).map((row) => ({ id: row.id, owner_user_id: row.owner_user_id }));
}

/**
 * Deletes every version of a step template, refused while a stored pipeline
 * uses one: the pipeline would no longer resolve. The refusal names the
 * pipelines the caller owns (or sees, as a superadmin) and only counts the
 * others, whose names are their owners'. A started chain is never in the way:
 * it carries its resolved steps in its frozen copy.
 */
export function deleteStepTemplate(id: string, viewer: DbViewer | null | undefined): void {
  writableRow(id, viewer);
  const users = pipelinesUsing(id);
  if (users.length > 0) {
    const named = users.filter((p) => !viewer || viewer.isSuperadmin || (p.owner_user_id !== null && p.owner_user_id === viewer.id)).map((p) => p.id);
    const others = users.length - named.length;
    const parts = [
      ...(named.length ? [`${named.length === 1 ? 'pipeline' : 'pipelines'} ${named.map((p) => `"${p}"`).join(', ')}`] : []),
      ...(others ? [`${others} ${others === 1 ? 'pipeline' : 'pipelines'} of other accounts`] : []),
    ];
    throw new KanbanPipelineError('conflict', `step template "${id}" is used by ${parts.join(' and ')}: change them first`);
  }
  dbApi.deleteKanbanStepTemplate(id);
}
