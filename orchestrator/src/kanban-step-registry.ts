/**
 * The step kinds and proofs plugins contribute to Kanban pipelines
 * (`ctx.kanban.pipelines.registerStepKind` / `registerProof`, under
 * `kanban-pipelines:extend`).
 *
 * In memory only, like every other thing a plugin registers: an entry lives
 * as long as the plugin that registered it is loaded (its disposer runs when
 * the plugin is disabled, removed or reloaded). A definition keeps naming the
 * kind after that; the store refuses to SAVE one that names an unregistered
 * kind (`kanban-pipelines.ts`), and the runner makes a chain whose kind is
 * gone wait with `plugin_missing`, never falling back on a built-in
 * (`plugin-job-steps.ts`).
 *
 * The declarations use the closed field vocabulary of the definitions
 * (`FIELD_TYPES`): a plugin never ships a free JSON schema, and the editor
 * draws its fields from that vocabulary, never from plugin HTML.
 *
 * A leaf: no SQLite, no plugin host, so `db.ts` can stamp a frozen copy with
 * the versions of the plugins it names.
 */
import { z } from 'zod';
import {
  FIELD_TYPES, MAX_OUTPUT_FIELDS, MAX_PROOFS, pluginExtensionsOf, pluginIdOf,
  type FieldType, type OutputField, type PipelineDefinition, type PluginConfigValue, type PluginProofId,
  type PluginRecord, type PluginStepKind,
} from './pipeline-definition.js';
import type { PluginStepJob, PluginStepRunContext } from './plugins/sdk-contract/kanban-pipelines.js';

/** How long a step's `run` may take unless the kind asks for less or more. */
export const STEP_RUN_DEFAULT_TIMEOUT_MS = 60_000;
/** The most a kind may ask for: a job waits on it. */
export const STEP_RUN_MAX_TIMEOUT_MS = 10 * 60_000;
/** How long a proof's `check` may take: it should be pure and quick. */
export const PROOF_CHECK_DEFAULT_TIMEOUT_MS = 2_000;
export const PROOF_CHECK_MAX_TIMEOUT_MS = 10_000;

const localId = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, 'lowercase letters, digits, "-" or "_", 40 characters at most');
const enumValue = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/** One field a kind reads (config) or hands over (output), or a proof's setting. */
const fieldSpecSchema = z.strictObject({
  type: z.enum(FIELD_TYPES),
  /** What the editor shows; the field's name when absent. */
  label: z.string().trim().min(1).max(80).optional(),
  /** The values of an `enum` field; only on one. */
  values: z.array(enumValue).min(1).max(20).optional(),
  required: z.boolean().default(true),
}).superRefine((field, ctx) => {
  if (field.type === 'enum' && !field.values) ctx.addIssue({ code: 'custom', path: ['values'], message: 'an enum field lists its values' });
  if (field.type !== 'enum' && field.values) ctx.addIssue({ code: 'custom', path: ['values'], message: 'only an enum field has values' });
  if (field.values && new Set(field.values).size !== field.values.length) {
    ctx.addIssue({ code: 'custom', path: ['values'], message: 'enum values must be unique' });
  }
});
export type ExtensionField = z.output<typeof fieldSpecSchema>;

const fieldsSchema = z.record(localId, fieldSpecSchema)
  .refine((o) => Object.keys(o).length <= MAX_OUTPUT_FIELDS, `at most ${MAX_OUTPUT_FIELDS} fields`)
  .default({});

/** What a plugin declares for a step kind, its `run` aside. */
export const stepKindDeclarationSchema = z.strictObject({
  /** Local to the plugin: the kind is `<plugin-id>:<id>`. */
  id: localId,
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  /** Plugin kinds are job steps the daemon runs; nothing else yet. */
  scope: z.literal('job'),
  configFields: fieldsSchema,
  outputFields: fieldsSchema,
  /** The proofs a new step of this kind starts with in the editor. A local
   *  id names this plugin's proof. */
  proofs: z.array(z.strictObject({ id: z.string().min(1).max(81), field: localId })).max(MAX_PROOFS).default([]),
  /** The kind writes on a remote system (pushes, opens a pull request…):
   *  saving a pipeline that uses it records who allowed it, as `open_pr` does. */
  writesRemote: z.boolean().default(false),
  timeoutMs: z.number().int().min(1000).max(STEP_RUN_MAX_TIMEOUT_MS).default(STEP_RUN_DEFAULT_TIMEOUT_MS),
});
export type StepKindDeclaration = z.output<typeof stepKindDeclarationSchema>;

/** What a plugin declares for a proof, its `check` aside. */
export const proofDeclarationSchema = z.strictObject({
  id: localId,
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  /** The type of the output field it reads. */
  fieldType: z.enum(FIELD_TYPES),
  /** What a step may set beside the field (`settings`), handed to `check`. */
  settingsFields: fieldsSchema,
  timeoutMs: z.number().int().min(100).max(PROOF_CHECK_MAX_TIMEOUT_MS).default(PROOF_CHECK_DEFAULT_TIMEOUT_MS),
});
export type ProofDeclaration = z.output<typeof proofDeclarationSchema>;

// What a step's `run` receives and answers: the public contract's own types.
export type { PluginStepJob, PluginStepResult, PluginStepRunContext } from './plugins/sdk-contract/kanban-pipelines.js';

export type RegisteredStepKind = StepKindDeclaration & {
  kind: PluginStepKind;
  pluginId: string;
  pluginVersion: string;
  /** `ownerUserId`: whose job it is; the plugin host runs the step in that
   *  account's identity when it may use the plugin. */
  run(ctx: PluginStepRunContext, job: PluginStepJob, ownerUserId: string | null): unknown;
};

export type RegisteredProof = ProofDeclaration & {
  proof: PluginProofId;
  pluginId: string;
  pluginVersion: string;
  check(value: unknown, settings: Record<string, PluginConfigValue>): unknown;
};

export class StepRegistryError extends Error {
  constructor(readonly code: 'invalid' | 'conflict', message: string) {
    super(message);
    this.name = 'StepRegistryError';
  }
}

const kinds = new Map<string, RegisteredStepKind>();
const proofs = new Map<string, RegisteredProof>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (err) { console.error(`[kanban-steps] registry listener failed: ${(err as Error).message}`); }
  }
}

/** Called after every registration and removal (the runner retries waiting jobs). */
export function onStepRegistryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The issues of a declaration, one line each, naming paths only. */
function describeZod(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || 'declaration'}: ${i.code === 'unrecognized_keys' ? 'unknown field' : i.message}`).join('; ');
}

/** A proof id a kind names: a local id is the plugin's own. */
function proofIdFor(pluginId: string, id: string): string {
  return id.includes(':') ? id : `${pluginId}:${id}`;
}

/**
 * Registers a step kind for `pluginId`; returns its disposer. The kind is
 * named `<plugin-id>:<id>`, so a plugin registers only in its own namespace.
 */
export function registerPluginStepKind(
  pluginId: string, pluginVersion: string, declaration: unknown, run: unknown,
): { kind: PluginStepKind; dispose: () => void } {
  const parsed = stepKindDeclarationSchema.safeParse(declaration);
  if (!parsed.success) throw new StepRegistryError('invalid', `invalid step kind: ${describeZod(parsed.error)}`);
  if (typeof run !== 'function') throw new StepRegistryError('invalid', 'a step kind needs a run function');
  const decl = parsed.data;
  const kind = `${pluginId}:${decl.id}` as PluginStepKind;
  if (kinds.has(kind)) throw new StepRegistryError('conflict', `step kind ${kind} is already registered`);
  for (const proof of decl.proofs) {
    if (!decl.outputFields[proof.field]) {
      throw new StepRegistryError('invalid', `invalid step kind: proofs: field ${proof.field} is not an output field`);
    }
  }
  const entry: RegisteredStepKind = {
    ...decl,
    proofs: decl.proofs.map((p) => ({ id: proofIdFor(pluginId, p.id), field: p.field })),
    kind, pluginId, pluginVersion,
    run: run as RegisteredStepKind['run'],
  };
  kinds.set(kind, entry);
  changed();
  return {
    kind,
    dispose: () => {
      if (kinds.get(kind) !== entry) return;
      kinds.delete(kind);
      changed();
    },
  };
}

/** Registers a proof for `pluginId`; returns its disposer. */
export function registerPluginProof(
  pluginId: string, pluginVersion: string, declaration: unknown, check: unknown,
): { proof: PluginProofId; dispose: () => void } {
  const parsed = proofDeclarationSchema.safeParse(declaration);
  if (!parsed.success) throw new StepRegistryError('invalid', `invalid proof: ${describeZod(parsed.error)}`);
  if (typeof check !== 'function') throw new StepRegistryError('invalid', 'a proof needs a check function');
  const proof = `${pluginId}:${parsed.data.id}` as PluginProofId;
  if (proofs.has(proof)) throw new StepRegistryError('conflict', `proof ${proof} is already registered`);
  const entry: RegisteredProof = {
    ...parsed.data, proof, pluginId, pluginVersion, check: check as RegisteredProof['check'],
  };
  proofs.set(proof, entry);
  changed();
  return {
    proof,
    dispose: () => {
      if (proofs.get(proof) !== entry) return;
      proofs.delete(proof);
      changed();
    },
  };
}

export function registeredStepKind(kind: string): RegisteredStepKind | undefined {
  return kinds.get(kind);
}

export function registeredProof(id: string): RegisteredProof | undefined {
  return proofs.get(id);
}

export function listRegisteredStepKinds(): RegisteredStepKind[] {
  return [...kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

export function listRegisteredProofs(): RegisteredProof[] {
  return [...proofs.values()].sort((a, b) => a.proof.localeCompare(b.proof));
}

/** The output contract a kind's fields describe, as a definition writes it. */
export function outputContractOf(fields: Record<string, ExtensionField>): Record<string, OutputField> {
  const out: Record<string, OutputField> = {};
  for (const [key, field] of Object.entries(fields)) {
    out[key] = field.type === 'enum'
      ? { type: 'enum', values: [...field.values!], required: field.required }
      : { type: field.type as Exclude<FieldType, 'enum'>, required: field.required };
  }
  return out;
}

/**
 * Which plugin, at which version, provides each extension `def` uses now. An
 * extension no plugin provides keeps what `def` recorded before (the version
 * it was saved or frozen with), so the record never forgets a plugin that went
 * away: the runner names it in its `plugin_missing` reason.
 */
export function currentPluginRecord(def: Pick<PipelineDefinition, 'steps' | 'plugins'>): PluginRecord | undefined {
  const ids = pluginExtensionsOf(def);
  if (ids.length === 0) return undefined;
  const record: PluginRecord = {};
  for (const id of ids) {
    const entry = kinds.get(id) ?? proofs.get(id);
    if (entry) record[id] = { plugin: entry.pluginId, version: entry.pluginVersion.slice(0, 100) };
    else if (def.plugins?.[id]) record[id] = def.plugins[id]!;
    else record[id] = { plugin: pluginIdOf(id as PluginStepKind), version: '' };
  }
  return record;
}

/** `def` with its plugin record brought up to date (`currentPluginRecord`). */
export function withPluginRecord<T extends Pick<PipelineDefinition, 'steps' | 'plugins'>>(def: T): T {
  const { plugins: _previous, ...rest } = def;
  const record = currentPluginRecord(def);
  return (record ? { ...rest, plugins: record } : rest) as T;
}

/** For the tests: forget every registration. */
export function resetStepRegistryForTests(): void {
  kinds.clear();
  proofs.clear();
}
