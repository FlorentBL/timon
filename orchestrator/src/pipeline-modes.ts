/**
 * Pipeline modes of a `code` task: the built-in pipeline definitions, the
 * lookup that resolves `tasks.pipeline` to one of them, and the predicates
 * that read them.
 *
 * Pure on purpose (no SQLite, no I/O, no runtime import): the dispatch gates
 * (`merge-gate.ts`) and the wake digest (`wake-digest.ts`) must stay testable
 * without opening the database, and they used to keep private copies of the
 * mode logic for that reason. One module removes the copies, so they can no
 * longer drift apart. The schema the built-ins follow is in
 * `pipeline-definition.ts` (checked by the tests, not at import time, so this
 * module does not load zod).
 */
import type { ChainStepKind, PipelineDefinition, PipelineStep } from './pipeline-definition.js';

/** Accepted values for `tasks.pipeline` (null = 'full'). Validated at the API
 *  boundary: an unknown value that slipped through would silently disable the
 *  review. */
export const PIPELINES = ['full', 'code-self', 'code-group'] as const;
export type PipelineId = (typeof PIPELINES)[number];

/** The definition used when a task names no pipeline, or one that is not known. */
export const DEFAULT_PIPELINE: PipelineId = 'full';

function step(s: Pick<PipelineStep, 'id' | 'kind' | 'role'> & Partial<PipelineStep>): PipelineStep {
  return {
    instructions: '',
    output: {},
    proof: [],
    on: {},
    maxIterations: 3,
    terminal: false,
    scope: 'part',
    createdBy: 'daemon',
    ...s,
  };
}

const summary = { type: 'markdown', required: false } as const;
const mergedSha = { type: 'git_sha', required: true } as const;

/** Today's rules, written as definitions. The kind behaviours (review only
 *  with changes, nothing but the code step outside Git, doc only with a
 *  librarian) stay in code: see `STEP_KIND_BEHAVIOURS`. */
const BUILTIN_DEFINITIONS: Record<PipelineId, PipelineDefinition> = {
  // code → review (loops back to code, 3 rounds) → merge → doc.
  full: {
    id: 'full',
    name: 'Code, review, merge, doc',
    version: 1,
    builtin: true,
    steps: [
      step({ id: 'code', kind: 'code', role: 'code', output: { summary }, on: { pass: 'review' } }),
      step({
        id: 'review', kind: 'review', role: 'review',
        output: {
          verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true },
          findings: { type: 'list', required: false },
          suggested_fixes: { type: 'markdown', required: false },
        },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        on: { pass: 'merge', fail: 'code' },
      }),
      step({
        id: 'merge', kind: 'merge', role: 'merge',
        output: { merged_sha: mergedSha },
        proof: [{ id: 'merged_sha', field: 'merged_sha' }],
        on: { pass: 'doc' },
        terminal: true,
      }),
      step({ id: 'doc', kind: 'doc', role: 'doc', output: { summary } }),
    ],
  },
  // The coder integrates its own branch: no review, no doc.
  'code-self': {
    id: 'code-self',
    name: 'Code and self-merge',
    version: 1,
    builtin: true,
    steps: [
      step({
        id: 'code', kind: 'code', role: 'code',
        output: { summary, merged_sha: mergedSha },
        proof: [{ id: 'merged_sha', field: 'merged_sha' }],
        terminal: true,
      }),
    ],
  },
  // One code step per part; the grouped merge is created by the pilot (plan
  // command), declared here read-only: the daemon never creates it.
  'code-group': {
    id: 'code-group',
    name: 'Code in parts, one grouped merge',
    version: 1,
    builtin: true,
    steps: [
      step({ id: 'code', kind: 'code', role: 'code', output: { summary }, terminal: true }),
      step({
        id: 'group-merge', kind: 'merge', role: 'merge',
        output: { merged_sha: mergedSha },
        proof: [{ id: 'merged_sha', field: 'merged_sha' }],
        scope: 'job',
        createdBy: 'pilot',
      }),
    ],
  },
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

// Frozen: every caller shares these objects, none may alter a built-in.
for (const def of Object.values(BUILTIN_DEFINITIONS)) deepFreeze(def);

/** The built-in definitions, in `PIPELINES` order. */
export const BUILTIN_PIPELINES: readonly PipelineDefinition[] = Object.freeze(PIPELINES.map((id) => BUILTIN_DEFINITIONS[id]));

/**
 * A built-in definition as it is shown: every step names the
 * built-in step template of its kind (`<kind>@1`, `step-template-definition.ts`,
 * whose templates are read back from `full`; the tests pin that each built-in
 * step is what its template resolves to). A fresh copy, never frozen.
 *
 * The definitions themselves carry no reference: a chain root freezes them
 * whole (`freezePipelineCopy`), and the version-1 copies must stay the bytes
 * every chain started on them holds. Only a read for a person or a plugin
 * goes through here, never a freeze nor a duplicate (which copies the steps
 * inline, as it always did).
 */
export function withBuiltinTemplateRefs(def: PipelineDefinition): PipelineDefinition {
  const copy = structuredClone(def);
  return { ...copy, steps: copy.steps.map((s) => ({ ...s, template: `${s.kind}@1` })) };
}

/** Is `id` one of the built-in pipelines? */
export function isBuiltinPipelineId(id: unknown): id is PipelineId {
  return typeof id === 'string' && (PIPELINES as readonly string[]).includes(id);
}

/** Reads a stored user pipeline by id; undefined when there is none, or when
 *  it can no longer be trusted (it does not pass the schema any more). */
export type UserPipelineResolver = (id: string) => PipelineDefinition | undefined;

let userPipelineResolver: UserPipelineResolver | null = null;

/**
 * Plugs in the storage of user pipelines. Registered by `db.ts` when the
 * database opens, so this module keeps no SQLite import: without a resolver
 * (the gates' own tests) only the built-ins are known, as before. Null
 * unplugs it.
 */
export function setUserPipelineResolver(resolver: UserPipelineResolver | null): void {
  userPipelineResolver = resolver;
}

/** The built-in definition of a `tasks.pipeline` value, never a stored one:
 *  any other value, a user pipeline id included, falls back to `full`. Every
 *  gate that decides from a row rather than from a chain's frozen copy reads
 *  this one (the dependency gate, the code-only and self-merge predicates, the
 *  fallbacks of `chainDefinitionOf`): a user pipeline's live row can be edited
 *  or deleted while its chain runs, and a gate must not move with it. Only the
 *  root's first start reads the stored definition, to freeze it (`db.ts`); the
 *  gates that resolve the chain then follow that copy. */
export function builtinDefinitionFor(pipeline: unknown): PipelineDefinition {
  return BUILTIN_DEFINITIONS[isBuiltinPipelineId(pipeline) ? pipeline : DEFAULT_PIPELINE];
}

/** The definition of a `tasks.pipeline` value: a built-in first, then a
 *  stored user pipeline. Null, undefined and any unknown value (a typo,
 *  another case, an inherited prototype key, a user pipeline deleted since)
 *  fall back to `full`: a guard is only disabled on an explicitly recognised
 *  value. Only old rows reach that fallback; creating a task with an unknown
 *  id is refused at the API. It reads the LIVE row: only the freezing of a
 *  root's copy may use it, never a gate (`builtinDefinitionFor`). */
export function definitionFor(pipeline: unknown): PipelineDefinition {
  if (isBuiltinPipelineId(pipeline)) return BUILTIN_DEFINITIONS[pipeline];
  if (typeof pipeline === 'string' && userPipelineResolver) {
    // A lookup that throws (database closed during shutdown) must not take a
    // dispatch gate down with it: it falls back like an unknown id.
    let stored: PipelineDefinition | undefined;
    try { stored = userPipelineResolver(pipeline); } catch { stored = undefined; }
    if (stored) return stored;
  }
  return BUILTIN_DEFINITIONS[DEFAULT_PIPELINE];
}

/** Does the daemon create a step of this kind for each part of the chain? */
export function hasDaemonStep(def: PipelineDefinition, kind: ChainStepKind): boolean {
  return def.steps.some((s) => s.kind === kind && s.scope === 'part' && s.createdBy === 'daemon');
}

/** "Code-only" pipelines: no auto review, no auto doc. Any other value —
 *  including null, 'full', any typo and a user pipeline id — falls back to
 *  the full pipeline: a user chain is judged from its frozen copy. */
export function isCodeOnlyPipeline(pipeline: string | null | undefined): boolean {
  return !hasDaemonStep(builtinDefinitionFor(pipeline), 'review');
}

/** The coder integrates their own branch: the `merged_commit_sha` guard applies
 *  to the `code` task itself (otherwise nothing detects a never-merged branch —
 *  see incident 2026-05-25). */
export function isSelfMergePipeline(pipeline: string | null | undefined): boolean {
  const code = builtinDefinitionFor(pipeline).steps.find((s) => s.kind === 'code' && s.scope === 'part');
  return code?.proof.some((p) => p.id === 'merged_sha') ?? false;
}
