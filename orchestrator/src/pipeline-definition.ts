/**
 * Schema of a declarative Kanban pipeline definition.
 *
 * A pipeline describes the steps a `code` chain goes through (code, review,
 * merge, doc…), what each step hands over to the next one (its output
 * contract) and what it must prove to leave (its proofs). The three historical
 * modes of `tasks.pipeline` are built-in definitions (`pipeline-modes.ts`)
 * that this schema accepts as they are.
 *
 * Pure on purpose (zod only, no SQLite, no I/O): the definitions are read by
 * the dispatch gates, which must stay testable without the database.
 *
 * What the schema does NOT carry: the behaviours of a step kind (a review only
 * when the branch has changes, no review or merge outside Git, a doc only when
 * the project has a librarian, an unreadable verdict blocks the review). They
 * live in the code of each kind, so a definition can neither disable nor
 * contradict them; `STEP_KIND_BEHAVIOURS` names them for display.
 */
import { z } from 'zod';
import { isValidAgentName } from './agent-name.js';

/** Every step kind the product plans to offer. Only `IMPLEMENTED_STEP_KINDS`
 *  are accepted by the schema today: the others are named so that the list
 *  stays closed and a later slice adds an implementation, not a new word. */
export const STEP_KINDS = [
  'code', 'review', 'merge', 'doc', 'chore',
  'tests', 'approval', 'open_pr', 'wait_checks', 'wait_remote_review', 'wait_remote_merge', 'notify', 'human',
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** The kinds a part's chain runs: a task each, created by the daemon (or,
 *  for a job's grouped merge, by the pilot). `chore` is the engine kind of a
 *  step an agent type runs without touching the repository (`repository:
 *  none`): only a step that names its agent type has it. */
export const CHAIN_STEP_KINDS = ['code', 'review', 'merge', 'doc', 'chore'] as const satisfies readonly StepKind[];
export type ChainStepKind = (typeof CHAIN_STEP_KINDS)[number];

/**
 * What a step run by an agent type does to the chain's Git work, a setting of
 * its template: `none` (no Git: the agent works in its own folder),
 * `reads_worktree` (it sees the chain's work and commits nothing),
 * `writes_worktree` (it commits in the chain's worktree; the first such step
 * creates it), `merges_branch` (it lands the chain's branch). The engine kind
 * and the task type follow from it (`REPOSITORY_KIND`), never the other way.
 */
export const STEP_REPOSITORY = ['none', 'reads_worktree', 'writes_worktree', 'merges_branch'] as const;
export type StepRepository = (typeof STEP_REPOSITORY)[number];

/** The engine kind, and task type, a repository setting gives a step. */
export const REPOSITORY_KIND = {
  none: 'chore',
  reads_worktree: 'review',
  writes_worktree: 'code',
  merges_branch: 'merge',
} as const satisfies Record<StepRepository, ChainStepKind>;

/** The repository setting an engine kind stands for, when it has one. */
export function repositoryOfKind(kind: string): StepRepository | undefined {
  return (Object.keys(REPOSITORY_KIND) as StepRepository[]).find((r) => REPOSITORY_KIND[r] === kind);
}

/**
 * An agent type: the id of an agent role (`config.role`, `agent-roles.ts`),
 * built-in (coder, reviewer, merger…) or one a person created. Whether the
 * role exists is the store's to judge, never here: the schema stays pure.
 */
export const agentTypeSchema = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/, 'an agent type: the id of an agent role');

/**
 * How a job reaches the forge, once per job and after every other step, in
 * this order. They describe and drive the pull request landing that already
 * exists (`pr-open.ts`, `integration-poller.ts`, `landing-repair.ts`), never a
 * second one: `open_pr` is the job's final "Pull request" task the pilot
 * creates (`--landing pr`), and the `wait_*` steps are watched by the daemon
 * (`job-github-steps.ts`), with no agent and no role. The names stay
 * forge-neutral; the landing only knows GitHub today.
 */
export const GITHUB_STEP_KINDS = ['open_pr', 'wait_checks', 'wait_remote_review', 'wait_remote_merge'] as const satisfies readonly StepKind[];
export type GithubStepKind = (typeof GITHUB_STEP_KINDS)[number];

/** The steps the daemon runs itself, with no agent: no role, no instructions, no model. */
export const DAEMON_RUN_STEP_KINDS = ['wait_checks', 'wait_remote_review', 'wait_remote_merge'] as const satisfies readonly GithubStepKind[];

/**
 * A part step a person runs (`human-step.ts`): no agent, no mission. Its task
 * waits for its assignee, who hands over what its output contract declares
 * through a form; its proofs then read that, and the step takes `pass` or
 * `fail`, or `timeout` past its deadline.
 */
export const HUMAN_STEP_KIND = 'human' as const satisfies StepKind;

export const IMPLEMENTED_STEP_KINDS = [...CHAIN_STEP_KINDS, ...GITHUB_STEP_KINDS, HUMAN_STEP_KIND] as const satisfies readonly StepKind[];
export type ImplementedStepKind = (typeof IMPLEMENTED_STEP_KINDS)[number];

export function isHumanStepKind(kind: string): kind is typeof HUMAN_STEP_KIND {
  return kind === HUMAN_STEP_KIND;
}

/** Longest deadline a person's step may set, in hours (90 days). */
export const MAX_DEADLINE_HOURS = 24 * 90;

/**
 * A step kind a plugin contributes (`kanban-step-registry.ts`), named
 * `<plugin-id>:<kind>` so two plugins never claim the same word and no plugin
 * shadows a built-in. Only daemon-run job steps today: no agent, no role, no
 * part of the line. The schema stays pure: whether the kind is registered is
 * judged by the store when a definition is saved, and by the runner when it
 * runs (`plugin-job-steps.ts`).
 */
export type PluginStepKind = `${string}:${string}`;
/** A plugin id (`manifest.ts`), a colon, then a step id. Also the shape of a plugin proof id. */
export const PLUGIN_EXTENSION_ID_RE = /^[a-z0-9-]{3,40}:[a-z][a-z0-9_-]{0,39}$/;

export function isPluginStepKind(kind: string): kind is PluginStepKind {
  return PLUGIN_EXTENSION_ID_RE.test(kind);
}

/** The plugin that contributes a namespaced kind or proof. */
export function pluginIdOf(id: PluginStepKind): string {
  return id.slice(0, id.indexOf(':'));
}

export function isChainStepKind(kind: string): kind is ChainStepKind {
  return (CHAIN_STEP_KINDS as readonly string[]).includes(kind);
}

export function isGithubStepKind(kind: string): kind is GithubStepKind {
  return (GITHUB_STEP_KINDS as readonly string[]).includes(kind);
}

export function isDaemonRunStepKind(kind: string): boolean {
  return (DAEMON_RUN_STEP_KINDS as readonly string[]).includes(kind);
}

/** Built-in behaviours of a step kind, kept in code (never in a definition).
 *  Listed here so an interface can show them read-only on a step. */
export const STEP_KIND_BEHAVIOURS = {
  code: ['ends_chain_without_changes'],
  review: ['only_with_changes', 'git_only', 'unreadable_verdict_blocks'],
  merge: ['git_only'],
  doc: ['only_with_librarian'],
  open_pr: ['lands_through_pull_request', 'daemon_pushes', 'github_only'],
  wait_checks: ['run_by_daemon'],
  wait_remote_review: ['run_by_daemon', 'leaves_on_remote_approval'],
  wait_remote_merge: ['run_by_daemon', 'holds_dependents_until_merged'],
  human: ['run_by_person', 'never_dispatched'],
  // `chore` has none: it is the kind of a step run by an agent type that
  // touches no repository, whose settings, not its kind, say what it does.
} as const satisfies Record<Exclude<ImplementedStepKind, 'chore'>, readonly string[]>;

/**
 * What a step does to the chain's Git work, as the graph rules read it
 * (`graphIssues`), never from its kind's name: `writes_worktree` (it works in
 * the worktree the chain's branch lives in, and the entry step creates it),
 * `merges_branch` (it integrates that branch into its base), `opens_pr` (it
 * opens a pull request from it), or `none`. A step template declares them
 * (`step-template-definition.ts`) and a step resolved from one carries them
 * (`capabilities`); for a step written inline they follow from the kind and
 * its proofs (`kindCapabilities`).
 */
export const STEP_CAPABILITIES = ['none', 'writes_worktree', 'merges_branch', 'opens_pr'] as const;
export type StepCapability = (typeof STEP_CAPABILITIES)[number];

/** A declared set of capabilities: each once, `none` alone. */
export const stepCapabilitiesSchema = z.array(z.enum(STEP_CAPABILITIES)).min(1).max(STEP_CAPABILITIES.length)
  .refine((caps) => new Set(caps).size === caps.length, 'each capability once')
  .refine((caps) => !caps.includes('none') || caps.length === 1, '"none" stands alone');

type CapabilityStep = { kind: string; proof: readonly { id: string }[]; capabilities?: readonly StepCapability[] };

/**
 * The capabilities the engine gives a step of this kind with these proofs: a
 * code step writes the worktree, and also merges its branch when it proves a
 * `merged_sha` (the coder integrates its own branch, `code-self`); a merge
 * step merges the branch; the `open_pr` step opens the pull request; every
 * other step works without changing the branch.
 */
export function kindCapabilities(step: { kind: string; proof: readonly { id: string }[] }): StepCapability[] {
  if (step.kind === 'code') {
    return step.proof.some((p) => p.id === 'merged_sha') ? ['writes_worktree', 'merges_branch'] : ['writes_worktree'];
  }
  if (step.kind === 'merge') return ['merges_branch'];
  if (step.kind === 'open_pr') return ['opens_pr'];
  return ['none'];
}

/** What the graph rules read: the capabilities a step carries from its
 *  template, else the ones its kind and proofs give (`kindCapabilities`). */
export function capabilitiesOf(step: CapabilityStep): StepCapability[] {
  return step.capabilities ? [...step.capabilities] : kindCapabilities(step);
}

/** Does the step have the capability (`capabilitiesOf`)? */
export function hasCapability(step: CapabilityStep, capability: StepCapability): boolean {
  return capabilitiesOf(step).includes(capability);
}

/** Do two capability lists name the same capabilities, in any order? */
export function sameCapabilities(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/**
 * A step template reference as a pipeline step stores it: the template's id
 * and the version the step was resolved from (`<id>@<version>`). A template
 * id follows the step id rule.
 */
export const TEMPLATE_REF_RE = /^[a-z][a-z0-9_-]{0,39}@[1-9][0-9]{0,8}$/;

/** What a `wait_checks` or `wait_remote_review` step does when the forge
 *  reports a failure: `ask` a person to click a repair (the landing's own
 *  behaviour), or `repair` it automatically, bounded the same way. */
export const ON_FAIL_MODES = ['ask', 'repair'] as const;
export type OnFailMode = (typeof ON_FAIL_MODES)[number];

/** Closed vocabulary of the fields a step can hand over. */
export const FIELD_TYPES = [
  'text', 'markdown', 'enum', 'list', 'boolean', 'number', 'git_sha', 'url', 'file_list', 'link_list',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Every proof the product plans to offer; only `IMPLEMENTED_PROOFS` are
 *  accepted today. Only blocking proofs are modelled: annotations and the
 *  after-the-fact checks (merge integrity) stay in code. */
export const PROOFS = [
  'review_verdict', 'merged_sha',
  'commit_present', 'tests_green', 'approved_by_human', 'pr_merged', 'checks_green',
] as const;
export type ProofId = (typeof PROOFS)[number];

export const IMPLEMENTED_PROOFS = [
  'review_verdict', 'merged_sha', 'approved_by_human', 'checks_green', 'pr_merged',
] as const satisfies readonly ProofId[];

/** Proofs that read no contract field: what they prove is a person's decision
 *  (`approved_by_human`, taken after the step closed) or the forge's state
 *  (`checks_green`, `pr_merged`, read by the daemon). */
type FieldlessProof = 'approved_by_human' | 'checks_green' | 'pr_merged';

/** The step kind each forge proof belongs to: it names that kind's own exit. */
const FORGE_PROOF_KIND = { checks_green: 'wait_checks', pr_merged: 'wait_remote_merge' } as const;

/** The proofs that read a contract field, and the field type each reads. A
 *  proof names a contract field instead of redeclaring it, so the contract and
 *  the proof cannot drift apart. */
const PROOF_FIELD_TYPE = {
  review_verdict: 'enum',
  merged_sha: 'git_sha',
} as const satisfies Record<Exclude<(typeof IMPLEMENTED_PROOFS)[number], FieldlessProof>, FieldType>;

/** A plugin proof (`<plugin-id>:<proof>`); it reads one output field of a plugin step. */
export type PluginProofId = `${string}:${string}`;

export const MAX_STEPS = 20;
/** Config values of a plugin step, settings of a plugin proof. */
export const MAX_CONFIG_FIELDS = 20;
export const MAX_CONFIG_TEXT = 2000;
export const MAX_CONFIG_LIST = 50;
export const MAX_OUTPUT_FIELDS = 20;
export const MAX_PROOFS = 8;
export const MAX_INSTRUCTIONS_LENGTH = 8000;
export const DEFAULT_MAX_ITERATIONS = 3;
/** Hard ceiling of a step's visit budget (`maxVisits`), whatever it declares:
 *  a loop of the free graph never runs a step more often than this. */
export const MAX_VISITS = 10;

/**
 * How many times one chain may run a step, however it reaches it: its own
 * `maxVisits`, else `MAX_VISITS`, never above it. Not its `maxIterations`,
 * which counts what the step itself sends back: a code step two reviews and a
 * person send the work back to runs once more for each of them, and would
 * stop a chain none of them has a reason to stop.
 */
export function visitBudgetOf(step: { maxVisits?: number }): number {
  return Math.min(step.maxVisits ?? MAX_VISITS, MAX_VISITS);
}

const slug = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, 'lowercase letters, digits, "-" or "_", 40 characters at most');

const enumValue = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

const fieldSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('enum'),
    values: z.array(enumValue).min(1).max(20)
      .refine((values) => new Set(values).size === values.length, 'enum values must be unique'),
    required: z.boolean().default(true),
  }),
  z.strictObject({
    type: z.enum(FIELD_TYPES.filter((t): t is Exclude<FieldType, 'enum'> => t !== 'enum')),
    required: z.boolean().default(true),
  }),
]);

const builtinProofSchema = z.discriminatedUnion('id', [
  // `equals`: the value that passes. `passing`: every value that passes, when
  // more than one does (a decision on an enum field, `passWhen`); `equals` is
  // then its first. Optional, so a built-in's parsed form is unchanged.
  z.strictObject({
    id: z.literal('review_verdict'), field: slug, equals: enumValue,
    passing: z.array(enumValue).min(1).max(20)
      .refine((values) => new Set(values).size === values.length, 'each passing value once').optional(),
  }),
  z.strictObject({ id: z.literal('merged_sha'), field: slug }),
  // A person approves the step once its other proofs pass (`chain-approval.ts`).
  z.strictObject({ id: z.literal('approved_by_human') }),
  // The forge's state, read by the daemon (`job-github-steps.ts`).
  z.strictObject({ id: z.literal('checks_green') }),
  z.strictObject({ id: z.literal('pr_merged') }),
]);

const isNamespaced = (value: unknown): boolean => typeof value === 'string' && PLUGIN_EXTENSION_ID_RE.test(value);

/**
 * `a` or `b`, chosen by `useB` before either parses, so a refusal names the
 * field that is wrong in the shape that was meant (a review_verdict proof
 * missing `equals`), instead of zod's union error that hides it behind
 * "Invalid input". The issues keep their code, so an unknown key is still
 * reported by name only when the schemas know it (`kanban-pipelines.ts`).
 */
function either<A extends z.ZodType, B extends z.ZodType>(useB: (value: unknown) => boolean, a: A, b: B) {
  return z.unknown().transform((value, ctx): z.output<A> | z.output<B> => {
    const parsed = (useB(value) ? b : a).safeParse(value);
    if (parsed.success) return parsed.data as z.output<A> | z.output<B>;
    // `input` is dropped: an issue never carries what the caller sent.
    for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, input: undefined } as Parameters<typeof ctx.addIssue>[0]);
    return z.NEVER;
  });
}

/** A config value of a plugin step, or a setting of a plugin proof: scalars
 *  and lists of short texts only, never free JSON. */
const configValue = z.union([
  z.string().max(MAX_CONFIG_TEXT),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(500)).max(MAX_CONFIG_LIST),
]);
export type PluginConfigValue = z.output<typeof configValue>;

const configRecord = z.record(slug, configValue)
  .refine((o) => Object.keys(o).length <= MAX_CONFIG_FIELDS, `at most ${MAX_CONFIG_FIELDS} fields`);

const pluginProofSchema = z.strictObject({
  id: z.string().regex(PLUGIN_EXTENSION_ID_RE).transform((id) => id as PluginProofId),
  /** The output field of the step the proof reads. */
  field: slug,
  /** What the plugin's `check` receives beside the value. */
  settings: configRecord.optional(),
});

const proofSchema = either((value) => isNamespaced((value as { id?: unknown } | null)?.id), builtinProofSchema, pluginProofSchema);

const stepKindSchema = either(
  isNamespaced,
  z.enum(IMPLEMENTED_STEP_KINDS),
  z.string().regex(PLUGIN_EXTENSION_ID_RE).transform((kind) => kind as PluginStepKind),
);

/** A backend or model id as the catalogue spells it (`claude`, `gpt-5.5`,
 *  `vendor/model:tag`…): free text, but one token. Whether the catalogue knows
 *  it is judged by the caller, never here: the schema stays pure. */
const llmId = z.string().max(255).regex(/^[^\s\x00-\x1f\x7f]+$/, 'one token, no spaces or control characters');

/**
 * Who a person's step waits for: the chain root's owner (`owner`), or a named
 * account of the instance (its id). Whether that account exists is judged by
 * the store when the step is saved, never here: the schema stays pure.
 */
export const stepAssigneeSchema = z.union([
  z.literal('owner'),
  z.strictObject({ user: z.string().min(1).max(200) }),
]);
export type StepAssignee = z.output<typeof stepAssigneeSchema>;

/**
 * How a step run by an agent type passes, a setting of its template:
 *  - `contract`: its closing meets its output contract;
 *  - `decision`: an enum field of its contract takes one of the `passing`
 *    values (any other value fails it), the general form of a review's
 *    verdict;
 *  - `approved_by_human`: a person approves it once its contract is met.
 * Stored beside the proof it compiles to (`passWhenProof`), which the engine
 * reads as it reads any step's proofs.
 */
export const passWhenSchema = z.discriminatedUnion('rule', [
  z.strictObject({ rule: z.literal('contract') }),
  z.strictObject({
    rule: z.literal('decision'),
    field: slug,
    passing: z.array(enumValue).min(1).max(20)
      .refine((values) => new Set(values).size === values.length, 'each passing value once'),
  }),
  z.strictObject({ rule: z.literal('approved_by_human') }),
]);
export type PassWhen = z.output<typeof passWhenSchema>;

/** The proof a pass rule compiles to, or null for `contract`. */
export function passWhenProof(passWhen: PassWhen): StepProof | null {
  if (passWhen.rule === 'approved_by_human') return { id: 'approved_by_human' };
  if (passWhen.rule === 'decision') {
    return {
      id: 'review_verdict', field: passWhen.field, equals: passWhen.passing[0]!,
      ...(passWhen.passing.length > 1 ? { passing: [...passWhen.passing] } : {}),
    };
  }
  return null;
}

/** Does `value` pass a `review_verdict` proof (its `passing` values, else `equals`)? */
export function verdictPasses(proof: { equals: string; passing?: readonly string[] }, value: unknown): boolean {
  return proof.passing ? proof.passing.includes(value as string) : value === proof.equals;
}

/** The pass rule a step's proofs say, for a step stored without one. */
function passWhenOfProofs(proof: readonly unknown[]): unknown {
  const ids = proof.map((p) => (p && typeof p === 'object' ? (p as { id?: unknown }).id : undefined));
  if (ids.includes('approved_by_human')) return { rule: 'approved_by_human' };
  const verdict = proof.find((p) => p && typeof p === 'object' && (p as { id?: unknown }).id === 'review_verdict') as
    { field?: unknown; equals?: unknown; passing?: unknown } | undefined;
  if (verdict) return { rule: 'decision', field: verdict.field, passing: Array.isArray(verdict.passing) ? verdict.passing : [verdict.equals] };
  return { rule: 'contract' };
}

/**
 * Fills, on a raw step that names its agent type, what follows from its
 * settings before it is parsed: its engine kind from its repository setting
 * (or the setting from a kind it was sent with), its pass rule from its
 * proofs when it has none, and the proof its pass rule compiles to when its
 * proofs lack it. A step that names no agent type, or anything not shaped
 * like a step, is returned as it is, for the schema to judge.
 */
export function withAgentTypeDefaults(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const step = value as Record<string, unknown>;
  if (step.agentType === undefined) return value;
  const out: Record<string, unknown> = { ...step };
  const repository = typeof step.repository === 'string' && (STEP_REPOSITORY as readonly string[]).includes(step.repository)
    ? step.repository as StepRepository : undefined;
  if (repository && out.kind === undefined) out.kind = REPOSITORY_KIND[repository];
  if (out.repository === undefined && typeof step.kind === 'string') out.repository = repositoryOfKind(step.kind);
  const proof = Array.isArray(step.proof) ? step.proof : step.proof === undefined ? [] : null;
  if (proof === null) return out;
  if (out.passWhen === undefined) out.passWhen = passWhenOfProofs(proof);
  const parsed = passWhenSchema.safeParse(out.passWhen);
  const compiled = parsed.success ? passWhenProof(parsed.data) : null;
  if (compiled && !proof.some((p) => p && typeof p === 'object' && (p as { id?: unknown }).id === compiled.id)) {
    out.proof = [...proof, compiled];
  }
  return out;
}

const transitionsSchema = z.strictObject({
  pass: slug.optional(),
  fail: slug.optional(),
  timeout: slug.optional(),
});

export const pipelineStepSchema = z.strictObject({
  id: slug,
  /** A built-in kind, or a plugin's (`<plugin-id>:<kind>`, a daemon-run job step). */
  kind: stepKindSchema,
  /** The step template the step was resolved from (`<id>@<version>`): the
   *  store filled the step's kind, runner, contract and proofs from it when
   *  the definition was saved (`kanban-step-templates.ts`). Absent on a step
   *  written inline, as every step was before the step library. */
  template: z.string().regex(TEMPLATE_REF_RE, 'a step template reference: <template id>@<version>').optional(),
  /** What the step does to the chain's Git work, carried from its template
   *  (`capabilitiesOf`, which the graph rules read). Only with `template`;
   *  absent on a step written inline, whose capabilities follow from its kind
   *  and proofs. Optional, so a built-in's parsed form is unchanged. */
  capabilities: stepCapabilitiesSchema.optional(),
  /** Project role whose agent runs the step (`timon project roles`). Absent
   *  only on a step the daemon runs itself (`DAEMON_RUN_STEP_KINDS`). */
  role: slug.optional(),
  /** A named agent that runs the step instead of the agent of its project
   *  role (`role` stays the step's post: the series plan sets its models by
   *  it). Only on a part step the daemon chains, never on a built-in, and it
   *  runs only in a task of that agent's own project (`pipeline-step-runner.ts`).
   *  Optional rather than defaulted, so a built-in's parsed form is unchanged. */
  agent: z.string().refine(isValidAgentName, 'not an agent name').optional(),
  /** The agent type that runs the step (an agent role id), instead of a post
   *  or a named agent: the least busy agent of that type in the task's
   *  project runs it (`pipeline-step-runner.ts`). Its `kind` then follows
   *  from `repository`. Optional, so a built-in's parsed form is unchanged. */
  agentType: agentTypeSchema.optional(),
  /** A step that names its agent type only: what it does to the chain's Git
   *  work (`STEP_REPOSITORY`). */
  repository: z.enum(STEP_REPOSITORY).optional(),
  /** A step that names its agent type only: how it passes (`passWhenSchema`),
   *  beside the proof it compiles to. */
  passWhen: passWhenSchema.optional(),
  /** Step instructions given to the agent; always empty for built-ins. */
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).default(''),
  output: z.record(slug, fieldSchema)
    .refine((o) => Object.keys(o).length <= MAX_OUTPUT_FIELDS, `at most ${MAX_OUTPUT_FIELDS} output fields`)
    .default({}),
  proof: z.array(proofSchema).max(MAX_PROOFS).default([]),
  on: transitionsSchema.default({}),
  /** The step's own rounds: the chain stops the `maxIterations`-th time this
   *  step sends the work back to an earlier one, whatever other steps sent
   *  back. Says nothing of a step that never leads back. */
  maxIterations: z.number().int().min(1).max(10).default(DEFAULT_MAX_ITERATIONS),
  /** How many times one chain may run this step, forward visits included
   *  (`visitBudgetOf`): absent reads as `MAX_VISITS`. Optional rather than
   *  defaulted, so a built-in's parsed form is unchanged. */
  maxVisits: z.number().int().min(1).max(MAX_VISITS).optional(),
  /** Reaching this step's completion releases the chain's dependents. */
  terminal: z.boolean().default(false),
  /** `part`: once per code task. `job`: once per job, reserved — only a
   *  read-only step created by the pilot may use it today. */
  scope: z.enum(['part', 'job']).default('part'),
  createdBy: z.enum(['daemon', 'pilot']).default('daemon'),
  /** LLM of the step's task, used only when the agent running it sets none
   *  (the series plan override still wins over both). Absent on built-ins:
   *  optional rather than defaulted, so their parsed form is unchanged. */
  backend: llmId.optional(),
  model: llmId.optional(),
  /** What the step's task falls back on when its backend runs out of quota;
   *  `none` forbids the switch, as `--fallback-backend none` does on a task. */
  fallbackBackend: llmId.optional(),
  fallbackModel: llmId.optional(),
  /** `wait_checks` and `wait_remote_review` only; absent reads as `ask`.
   *  Optional rather than defaulted, so a built-in's parsed form is unchanged. */
  onFail: z.enum(ON_FAIL_MODES).optional(),
  /** A plugin step's settings, read by its `run`; checked against the kind's
   *  declared fields when the definition is saved. Plugin steps only. */
  config: configRecord.optional(),
  /** A person's step only: who it waits for. Absent reads as `owner`. */
  assignee: stepAssigneeSchema.optional(),
  /** A person's step only: past this many hours open, it takes its
   *  `timeout` transition. Absent: it never expires. */
  deadlineHours: z.number().int().min(1).max(MAX_DEADLINE_HOURS).optional(),
});

/**
 * Which plugin provided each plugin kind and proof a definition uses, and at
 * what version: set by the store when it saves the definition, and again
 * when a chain freezes its copy (`pipeline-chain.ts`), never from a body. A
 * chain whose plugin no longer provides one waits (`plugin-job-steps.ts`).
 */
export const pluginRecordSchema = z.record(
  z.string().regex(PLUGIN_EXTENSION_ID_RE),
  z.strictObject({ plugin: z.string().regex(/^[a-z0-9-]{3,40}$/), version: z.string().max(100) }),
);
export type PluginRecord = z.output<typeof pluginRecordSchema>;

/**
 * Who allowed a pipeline to write on the forge (push a branch, open a pull
 * request), and when. Set by the store from the caller of the write, never
 * from what the caller sent (`kanban-pipelines.ts`): `userId` is null for the
 * operator (the daemon token, an install without accounts).
 *
 * `steps` names the remote-writing steps that decision covers, as they were
 * when it was taken: the store records a new decision as soon as one of them
 * changes or another joins, and the plugin step runner writes only for a step
 * listed here. A record without it (one saved before plugin steps existed)
 * covers the `open_pr` steps alone.
 */
export const remoteWritesSchema = z.strictObject({
  userId: z.string().min(1).max(200).nullable(),
  name: z.string().max(200),
  at: z.number().int().min(0),
  steps: z.array(slug).max(MAX_STEPS).optional(),
});

/**
 * How a pipeline's work lands, a pipeline-level setting: `branch` says where
 * its tasks work (`job`: one branch for the job; `target`: each task starts
 * from the project's target and lands there), `finish` what happens to a job
 * branch at the end (`merge`: it lands the way the project lands; `keep`: the
 * work stays on it). Absent = the pipeline follows its project, as every
 * pipeline did before; a project may set its own (`kanban-pipeline-adjustments.ts`).
 */
export const LANDING_BRANCHES = ['job', 'target'] as const;
export const LANDING_FINISHES = ['merge', 'keep'] as const;
export const pipelineLandingSchema = z.strictObject({
  branch: z.enum(LANDING_BRANCHES),
  finish: z.enum(LANDING_FINISHES).optional(),
});
export type PipelineLanding = z.output<typeof pipelineLandingSchema>;

/** Does a step touch the chain's Git work: write or read its worktree, merge
 *  its branch, or open its pull request? A pipeline with none has nothing to land. */
export function touchesRepository(step: CapabilityStep): boolean {
  return step.kind === 'review' || !hasCapability(step, 'none');
}

/** Why `landing` does not fit the steps, each issue located under `path`. */
export function landingIssues(
  landing: PipelineLanding,
  steps: readonly CapabilityStep[],
  path: (string | number)[] = ['landing'],
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  if (!steps.some(touchesRepository)) {
    issues.push({ path, message: 'a pipeline with no step that touches the repository has nothing to land' });
  } else if (landing.branch === 'target' && steps.some((s) => s.kind === 'open_pr')) {
    issues.push({ path: [...path, 'branch'], message: 'a pipeline with an open_pr step works on a job branch: its pull request needs one' });
  }
  if (landing.branch === 'target' && landing.finish !== undefined) {
    issues.push({ path: [...path, 'finish'], message: 'only a job branch has an end: with branch target the work lands on the target' });
  }
  return issues;
}

const definitionShape = z.strictObject({
  id: slug,
  name: z.string().trim().min(1).max(120),
  version: z.number().int().min(1),
  builtin: z.boolean(),
  steps: z.array(z.preprocess(withAgentTypeDefaults, pipelineStepSchema)).min(1).max(MAX_STEPS),
  /** Present when, and only when, a step writes on the forge (`open_pr`). */
  remoteWrites: remoteWritesSchema.optional(),
  /** Present when a step names a plugin kind or proof. */
  plugins: pluginRecordSchema.optional(),
  /** How the work lands; absent = the project decides (`pipelineLandingSchema`). */
  landing: pipelineLandingSchema.optional(),
});

/**
 * A definition as a person or an agent writes it: every rule, the graph
 * rules included (`graphIssues`).
 */
export const pipelineDefinitionSchema = definitionShape.superRefine((def, ctx) => definitionIssues(def, ctx, true));

/**
 * A definition as it was stored: a chain root's frozen copy, or a saved
 * pipeline. Every rule of its steps, but not the graph rules: those are
 * authoring rules, checked when the definition is saved. A copy frozen, or a
 * pipeline saved, before a graph rule existed keeps running as it was
 * written; the engine bounds every loop of it on its own (`nextStep`).
 */
export const storedPipelineDefinitionSchema = definitionShape.superRefine((def, ctx) => definitionIssues(def, ctx, false));

function definitionIssues(def: z.output<typeof definitionShape>, ctx: z.RefinementCtx, graph: boolean): void {
  // Position of each step id (first occurrence), to check the transitions' order.
  const indexOf = new Map<string, number>();
  def.steps.forEach((step, i) => {
    if (indexOf.has(step.id)) ctx.addIssue({ code: 'custom', path: ['steps', i, 'id'], message: 'duplicate step id: an earlier step already has it' });
    else indexOf.set(step.id, i);
  });

  let terminals = 0;
  // A message never repeats a value that was refused (an unknown target, a
  // wrong verdict value, a missing field): the path already says where it is,
  // and a credential pasted into the wrong field must not travel back in an
  // error. Only ids the schema has accepted as existing are quoted.
  def.steps.forEach((step, i) => {
    const at = (...rest: (string | number)[]) => ['steps', i, ...rest];
    // Any event may lead to any part step, an earlier one included: a loop is
    // bounded by its step's own rounds and by the visit budgets (`nextStep`).
    for (const [event, target] of Object.entries(step.on)) {
      if (target === undefined) continue;
      const targetIndex = indexOf.get(target);
      if (targetIndex === undefined) ctx.addIssue({ code: 'custom', path: at('on', event), message: 'transition to an unknown step' });
      else if (target === step.id) ctx.addIssue({ code: 'custom', path: at('on', event), message: 'a step cannot transition to itself' });
      // A job step is created by the pilot, outside the part's chain: no
      // transition of a part may lead there, and it leads nowhere itself.
      else if (step.scope === 'job') {
        ctx.addIssue({ code: 'custom', path: at('on', event), message: 'a job step has no transitions: the pilot creates it outside the chain' });
      } else if (def.steps[targetIndex]!.scope === 'job') {
        ctx.addIssue({ code: 'custom', path: at('on', event), message: `a transition cannot lead to the job step "${target}"` });
      }
    }
    if (step.maxVisits !== undefined && step.scope !== 'part') {
      ctx.addIssue({ code: 'custom', path: at('maxVisits'), message: 'only a part step has a visit budget: a job step runs once' });
    }
    step.proof.forEach((proof, p) => {
      if (isNamespaced(proof.id)) {
        // The field it reads must exist; its type is the plugin's to declare,
        // which the store checks against the registered proof.
        if (!isPluginStepKind(step.kind)) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a plugin proof sits on a plugin step' });
        } else if (!('field' in proof) || !step.output[proof.field]) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'field'), message: 'proof on a field missing from the output' });
        }
        return;
      }
      if (isPluginStepKind(step.kind)) {
        ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a plugin step carries only plugin proofs' });
        return;
      }
      if (proof.id === 'checks_green' || proof.id === 'pr_merged') {
        // The exit of one forge step, named on that step only, once.
        if (step.kind !== FORGE_PROOF_KIND[proof.id]) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: `proof ${proof.id} belongs to a ${FORGE_PROOF_KIND[proof.id]} step` });
        } else if (step.proof.findIndex((other) => other.id === proof.id) !== p) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: `a step names proof ${proof.id} once` });
        }
        return;
      }
      if (proof.id === 'approved_by_human') {
        // The chain waits for a person after this step: a built-in never does
        // (its behaviour stays exactly what it always was), a step outside
        // the part's chain has no chain to hold, and one approval is enough.
        // The one job step that may wait for a person is `open_pr`: nothing
        // is pushed before they approve (`publication-approval.ts`).
        const publication = step.kind === 'open_pr';
        if (def.builtin) ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a built-in pipeline never waits for an approval' });
        else if (step.scope !== 'part' && !publication) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'only a part step or the open_pr step can wait for an approval' });
        } else if (step.proof.findIndex((other) => other.id === 'approved_by_human') !== p) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a step waits for one approval at most' });
        }
        // Changes a person requests take the step's `fail` transition, to
        // whichever part step the definition names.
        return;
      }
      if (!('field' in proof)) return;
      const field = step.output[proof.field];
      if (!field) {
        ctx.addIssue({ code: 'custom', path: at('proof', p, 'field'), message: 'proof on a field missing from the output' });
        return;
      }
      if (proof.id !== 'review_verdict' && proof.id !== 'merged_sha') return;
      if (field.type !== PROOF_FIELD_TYPE[proof.id]) {
        ctx.addIssue({ code: 'custom', path: at('proof', p, 'field'), message: `proof ${proof.id} needs a ${PROOF_FIELD_TYPE[proof.id]} field` });
      } else if (proof.id === 'review_verdict' && field.type === 'enum' && !field.values.includes(proof.equals)) {
        ctx.addIssue({ code: 'custom', path: at('proof', p, 'equals'), message: 'not a value of the enum output field this proof names' });
      } else if (proof.id === 'review_verdict' && field.type === 'enum' && proof.passing) {
        if (!proof.passing.includes(proof.equals)) {
          ctx.addIssue({ code: 'custom', path: at('proof', p, 'equals'), message: 'the value that passes is one of the passing values' });
        }
        proof.passing.forEach((value, v) => {
          if (!field.values.includes(value)) ctx.addIssue({ code: 'custom', path: at('proof', p, 'passing', v), message: 'not a value of the enum output field this proof names' });
        });
      }
    });
    if (step.agentType !== undefined) agentTypeStepIssues(step, i, def.builtin, ctx);
    else {
      if (step.repository !== undefined) ctx.addIssue({ code: 'custom', path: at('repository'), message: 'only a step run by an agent type has a repository setting' });
      if (step.passWhen !== undefined) ctx.addIssue({ code: 'custom', path: at('passWhen'), message: 'only a step run by an agent type has a pass rule: another step passes on its proofs' });
      if (step.kind === 'chore') ctx.addIssue({ code: 'custom', path: at('kind'), message: 'a step that touches no repository names the agent type that runs it' });
    }
    if (isPluginStepKind(step.kind)) pluginStepIssues(step, i, ctx);
    else if (step.config !== undefined) ctx.addIssue({ code: 'custom', path: at('config'), message: 'only a plugin step has config' });
    if (isHumanStepKind(step.kind)) humanStepIssues(step, i, def.builtin, graph, ctx);
    else {
      if (step.assignee !== undefined) ctx.addIssue({ code: 'custom', path: at('assignee'), message: 'only a person\'s step has an assignee: an agent\'s step has a runner' });
      if (step.deadlineHours !== undefined) ctx.addIssue({ code: 'custom', path: at('deadlineHours'), message: 'only a person\'s step has a deadline' });
    }
    githubStepIssues(step, i, ctx);
    if (!isGithubStepKind(step.kind) && !isPluginStepKind(step.kind)) {
      if (step.scope === 'job' && step.createdBy !== 'pilot') {
        ctx.addIssue({ code: 'custom', path: at('scope'), message: 'a job step is reserved to a step created by the pilot' });
      }
      if (step.createdBy === 'pilot' && step.scope !== 'job') {
        ctx.addIssue({ code: 'custom', path: at('createdBy'), message: 'only a job step may be created by the pilot' });
      }
    }
    if (step.agent !== undefined) {
      // Never a built-in's: its steps keep running on the project roles.
      if (def.builtin) ctx.addIssue({ code: 'custom', path: at('agent'), message: 'a built-in pipeline names no agent: its steps run on the project roles' });
      else if (!isChainStepKind(step.kind) || step.scope !== 'part' || step.createdBy !== 'daemon') {
        ctx.addIssue({ code: 'custom', path: at('agent'), message: 'only a part step the daemon chains (code, review, merge, doc) runs on a named agent' });
      }
    }
    // A template describes a step an agent or a person runs in the part's
    // chain: the GitHub and plugin steps keep their own kinds.
    if (step.template !== undefined && !isChainStepKind(step.kind) && !isHumanStepKind(step.kind)) {
      ctx.addIssue({ code: 'custom', path: at('template'), message: 'only a code, review, merge, doc or person\'s step comes from a step template' });
    }
    if (step.capabilities !== undefined) {
      if (step.template === undefined) {
        ctx.addIssue({ code: 'custom', path: at('capabilities'), message: 'only a step made from a step template carries capabilities: an inline step\'s follow from its kind and proofs' });
      } else if (!sameCapabilities(step.capabilities, kindCapabilities(step))) {
        // An agent's step does what its kind does: the graph never reads a
        // capability the engine would not give it.
        ctx.addIssue({ code: 'custom', path: at('capabilities'), message: `a ${step.kind} step with these proofs has the capabilities ${kindCapabilities(step).join(', ')}` });
      }
    }
    if (step.fallbackBackend === 'none' && step.fallbackModel !== undefined) {
      ctx.addIssue({ code: 'custom', path: at('fallbackModel'), message: 'no fallback model when the fallback backend is "none"' });
    }
    if (step.terminal && step.scope === 'part') terminals++;
  });
  if (terminals !== 1) ctx.addIssue({ code: 'custom', path: ['steps'], message: 'exactly one part step must be terminal' });
  entryIssues(def.steps, ctx);
  if (graph) graphIssues(def.steps, indexOf, ctx);
  githubOrderIssues(def.steps, ctx);
  pluginOrderIssues(def.steps, ctx);
  if (def.builtin && def.steps.some((s) => isGithubStepKind(s.kind))) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'a built-in pipeline has no GitHub step' });
  }
  if (def.builtin && def.steps.some((s) => isPluginStepKind(s.kind))) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'a built-in pipeline has no plugin step' });
  }
  // Who allowed the remote writes of an `open_pr` step, or of a plugin step
  // whose kind writes remotely (the store knows which: `kanban-pipelines.ts`).
  if (def.remoteWrites && !def.steps.some((s) => s.kind === 'open_pr' || isPluginStepKind(s.kind))) {
    ctx.addIssue({ code: 'custom', path: ['remoteWrites'], message: 'only a pipeline that writes on a remote records who allowed it' });
  }
  if (def.landing) for (const issue of landingIssues(def.landing, def.steps)) ctx.addIssue({ code: 'custom', ...issue });
  if (def.plugins) {
    const used = new Set(pluginExtensionsOf(def));
    for (const id of Object.keys(def.plugins)) {
      // The key is an accepted id (the record's own schema checked it).
      if (!used.has(id)) ctx.addIssue({ code: 'custom', path: ['plugins'], message: `${id} is not used by any step` });
      else if (def.plugins[id]!.plugin !== pluginIdOf(id as PluginStepKind)) {
        ctx.addIssue({ code: 'custom', path: ['plugins'], message: `${id} is recorded for another plugin` });
      }
    }
  }
}

type StepOutput = z.output<typeof pipelineStepSchema>;

/**
 * What a step run by an agent type must be on its own: a part step the daemon
 * chains, never a built-in's, with no post or named agent (its agent type
 * picks who runs it), its engine kind the one its repository setting gives,
 * and its proofs the ones its pass rule compiles to. A step that lands the
 * branch proves the merge commit: the merge guard refuses a merge without it.
 */
function agentTypeStepIssues(step: StepOutput, i: number, builtin: boolean, ctx: IssueSink): void {
  const at = (...rest: (string | number)[]) => ['steps', i, ...rest];
  const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (builtin) add(at('agentType'), 'a built-in pipeline runs its steps on the project roles: it names no agent type');
  if (step.scope !== 'part' || step.createdBy !== 'daemon') add(at('agentType'), 'only a part step the daemon chains runs on an agent type');
  if (step.role !== undefined) add(at('role'), 'a step run by an agent type has no post: its agent type picks who runs it');
  if (step.agent !== undefined) add(at('agent'), 'a step run by an agent type names no agent: the least busy agent of its type runs it');
  if (step.repository === undefined) {
    add(at('repository'), 'a step run by an agent type says what it does to the repository: none, reads_worktree, writes_worktree or merges_branch');
  } else if (REPOSITORY_KIND[step.repository] !== step.kind) {
    add(at('kind'), `a step whose repository setting is ${step.repository} is a ${REPOSITORY_KIND[step.repository]} step`);
  }
  if (step.repository === 'merges_branch' && !step.proof.some((p) => p.id === 'merged_sha')) {
    add(at('proof'), 'a step that lands the branch needs a merged_sha proof: the merge guard refuses a merge closed without its sha');
  }
  const verdicts = step.proof.filter((p) => p.id === 'review_verdict');
  const approval = step.proof.some((p) => p.id === 'approved_by_human');
  const passWhen = step.passWhen;
  if (!passWhen) {
    add(at('passWhen'), 'a step run by an agent type says how it passes: contract, decision or approved_by_human');
    return;
  }
  if (passWhen.rule === 'decision') {
    const field = step.output[passWhen.field];
    if (!field || field.type !== 'enum') add(at('passWhen', 'field'), 'a decision reads an enum field of the step\'s output');
    else {
      passWhen.passing.forEach((value, v) => {
        if (!field.values.includes(value)) add(at('passWhen', 'passing', v), 'not a value of the enum field the decision reads');
      });
    }
    const same = verdicts.length === 1 && verdicts[0]!.id === 'review_verdict' && verdicts[0]!.field === passWhen.field
      && (verdicts[0]!.passing ?? [verdicts[0]!.equals]).join(' ') === passWhen.passing.join(' ');
    if (!same) add(at('proof'), 'the step\'s review_verdict proof is its decision: the same field and passing values, once');
    if (approval) add(at('proof'), 'a step that passes on a decision waits for no approval');
    return;
  }
  if (verdicts.length > 0) add(at('proof'), `a step that passes on ${passWhen.rule === 'contract' ? 'its contract' : 'a person\'s approval'} has no review_verdict proof: its pass rule would be a decision`);
  if (passWhen.rule === 'approved_by_human' && !approval) add(at('proof'), 'a step that passes on a person\'s approval carries the approved_by_human proof');
  if (passWhen.rule === 'contract' && approval) add(at('proof'), 'a step that passes on its contract waits for no approval: its pass rule would be approved_by_human');
}

/** The plugin kinds and proofs a definition uses, each once, in step order. */
export function pluginExtensionsOf(def: { steps: readonly { kind: string; proof: readonly { id: string }[] }[] }): string[] {
  const ids = new Set<string>();
  for (const step of def.steps) {
    if (isPluginStepKind(step.kind)) ids.add(step.kind);
    for (const proof of step.proof) if (isNamespaced(proof.id)) ids.add(proof.id);
  }
  return [...ids];
}

/**
 * What a plugin step must be on its own: a job step the daemon runs, with no
 * agent (no role, instructions or model), no transition, never terminal.
 */
function pluginStepIssues(step: StepOutput, i: number, ctx: IssueSink): void {
  const at = (...rest: (string | number)[]) => ['steps', i, ...rest];
  if (step.scope !== 'job') ctx.addIssue({ code: 'custom', path: at('scope'), message: 'a plugin step runs once per job: its scope is job' });
  if (step.createdBy !== 'daemon') ctx.addIssue({ code: 'custom', path: at('createdBy'), message: 'the daemon runs a plugin step: createdBy is daemon' });
  if (step.terminal) ctx.addIssue({ code: 'custom', path: at('terminal'), message: 'a job step is never terminal: the terminal step is a part step' });
  if (step.role !== undefined) ctx.addIssue({ code: 'custom', path: at('role'), message: 'the daemon runs a plugin step: it has no role' });
  if (step.instructions !== '') ctx.addIssue({ code: 'custom', path: at('instructions'), message: 'a plugin step takes no instructions' });
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (step[key] !== undefined) ctx.addIssue({ code: 'custom', path: at(key), message: 'a plugin step takes no model' });
  }
  if (step.onFail !== undefined) ctx.addIssue({ code: 'custom', path: at('onFail'), message: 'only a wait_checks or wait_remote_review step has onFail' });
}

/**
 * What a person's step must be on its own: a part step the daemon chains
 * (it creates the step's task, which never reaches an agent), with no runner
 * and no model; it proves only what its contract hands over (a
 * `review_verdict` on a field the person chose), never an approval (it is
 * one) nor a merge (a person merges nothing through it). A deadline and the
 * `timeout` transition go together: one without the other would either
 * expire into nothing or name an event that never comes.
 *
 * Written (`authoring`), it proves one `review_verdict` at most: its form has
 * one verdict field, and a second proof the form never shows would decide the
 * step on a field the person did not know was a verdict. A stored or frozen
 * definition reads as it was written: its first proof decides, as always.
 */
function humanStepIssues(step: StepOutput, i: number, builtin: boolean, authoring: boolean, ctx: IssueSink): void {
  const at = (...rest: (string | number)[]) => ['steps', i, ...rest];
  if (builtin) ctx.addIssue({ code: 'custom', path: at('kind'), message: 'a built-in pipeline has no person\'s step' });
  if (step.scope !== 'part' || step.createdBy !== 'daemon') {
    ctx.addIssue({ code: 'custom', path: at('scope'), message: 'a person\'s step is a part step the daemon chains' });
  }
  if (step.role !== undefined) ctx.addIssue({ code: 'custom', path: at('role'), message: 'a person\'s step has no role: it has an assignee' });
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (step[key] !== undefined) ctx.addIssue({ code: 'custom', path: at(key), message: 'a person\'s step takes no model' });
  }
  if (step.onFail !== undefined) ctx.addIssue({ code: 'custom', path: at('onFail'), message: 'only a wait_checks or wait_remote_review step has onFail' });
  step.proof.forEach((proof, p) => {
    if (proof.id === 'approved_by_human') {
      ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a person\'s step is already their decision: it never waits for another approval' });
    } else if (proof.id !== 'review_verdict' && !isNamespaced(proof.id)) {
      ctx.addIssue({ code: 'custom', path: at('proof', p, 'id'), message: 'a person\'s step proves only a review_verdict on what they hand over' });
    }
  });
  if (authoring) {
    step.proof.forEach((proof, p) => {
      if (proof.id !== 'review_verdict' || step.proof.findIndex((q) => q.id === 'review_verdict') === p) return;
      ctx.addIssue({
        code: 'custom', path: at('proof', p, 'id'),
        message: `the person's step "${step.id}" already proves a review_verdict: its form has one verdict field`,
      });
    });
  }
  if (step.deadlineHours !== undefined && step.on.timeout === undefined) {
    ctx.addIssue({ code: 'custom', path: at('on', 'timeout'), message: 'a deadline needs a timeout transition: the step it leads to once the deadline passes' });
  }
  if (step.on.timeout !== undefined && step.deadlineHours === undefined) {
    ctx.addIssue({ code: 'custom', path: at('deadlineHours'), message: 'a timeout transition needs a deadline: without one the step never expires' });
  }
}

/**
 * A pipeline ends its job either on the forge (the GitHub steps) or on plugin
 * steps, not both: the GitHub steps follow the pull request landing, which
 * knows nothing of a plugin step, so one ordering of the two could not be
 * kept. Where a job step is written among the part steps does not matter:
 * it runs once per job, outside the part's graph.
 */
function pluginOrderIssues(steps: readonly StepOutput[], ctx: IssueSink): void {
  if (!steps.some((s) => isGithubStepKind(s.kind))) return;
  const first = steps.findIndex((s) => isPluginStepKind(s.kind));
  if (first >= 0) ctx.addIssue({ code: 'custom', path: ['steps', first, 'kind'], message: 'a pipeline with GitHub steps has no plugin step' });
}
type IssueSink = { addIssue: (issue: { code: 'custom'; path: (string | number)[]; message: string }) => void };

/** The events a step's transitions are named after. */
export type StepEvent = 'pass' | 'fail' | 'timeout';

/**
 * The events a part step can actually leave on today, so the graph is judged
 * on the paths a chain can take: `pass` always; `fail` only for a review (its
 * verdict), a step a person approves (their request for changes), or a
 * person's step proving a verdict on what they hand over; `timeout` only for
 * a person's step with a deadline. A transition on any other event is
 * accepted but leads nowhere: the graph rules do not count it.
 */
export function executableEvents(step: Pick<PipelineStep, 'kind' | 'proof'> & { deadlineHours?: number; agentType?: string }): readonly StepEvent[] {
  // A step run by an agent type fails only on its decision or a person's
  // refusal, whatever its kind: a step that reads the worktree may pass on
  // its contract alone.
  if (step.agentType !== undefined) return decidesOutcome(step) || requiresApproval(step) ? ['pass', 'fail'] : ['pass'];
  if (isHumanStepKind(step.kind)) {
    return [
      'pass',
      ...(step.proof.some((p) => p.id === 'review_verdict') ? ['fail' as const] : []),
      ...(step.deadlineHours !== undefined ? ['timeout' as const] : []),
    ];
  }
  return step.kind === 'review' || requiresApproval(step) ? ['pass', 'fail'] : ['pass'];
}

/** The steps a part step's executable transitions lead to (`executableEvents`). */
export function executableTargets(step: Pick<PipelineStep, 'kind' | 'proof' | 'on'> & { deadlineHours?: number }): string[] {
  return executableEvents(step).map((event) => step.on[event]).filter((t): t is string => t !== undefined);
}

/**
 * The part steps from which the chain can still reach its terminal step over
 * executable transitions, the terminal step included. Empty without a
 * terminal part step. `passOnly`: over `pass` transitions alone, the way the
 * chain goes when nothing is sent back.
 */
export function stepsLeadingToTerminal(def: { steps: readonly PipelineStep[] }, passOnly = false): Set<string> {
  const part = def.steps.filter((s) => s.scope === 'part');
  const leads = new Set(part.filter((s) => s.terminal).map((s) => s.id));
  const targets = (s: PipelineStep): string[] => (passOnly ? (s.on.pass === undefined ? [] : [s.on.pass]) : executableTargets(s));
  for (let grew = leads.size > 0; grew;) {
    grew = false;
    for (const s of part) {
      if (leads.has(s.id) || !targets(s).some((t) => t !== s.id && leads.has(t))) continue;
      leads.add(s.id);
      grew = true;
    }
  }
  return leads;
}

/**
 * A definition stored before the free graph (slice 10a) documented its chain
 * without any transition to its doc step: the doc followed whatever task
 * ended the chain. That rule is gone; a doc step now runs where a transition
 * leads to it. Such a definition is read with the transition it implied: the
 * terminal step's `pass` leads to its doc step. Only a part doc step no
 * transition reaches is wired, and only when the terminal step has no `pass`
 * of its own, so a definition written for the free graph is never changed
 * (there, an unreached step is refused when it is saved). Works on the raw
 * value, before it is parsed; anything it does not recognise is returned as
 * it is, for the schema to judge.
 */
export function withLegacyDocTransition(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { steps?: unknown }).steps)) return raw;
  type RawStep = { id?: unknown; kind?: unknown; scope?: unknown; createdBy?: unknown; terminal?: unknown; on?: Record<string, unknown> };
  const steps = (raw as { steps: unknown[] }).steps;
  if (!steps.every((s) => s && typeof s === 'object')) return raw;
  const rawSteps = steps as RawStep[];
  const isPart = (s: RawStep) => (s.scope === undefined || s.scope === 'part') && (s.createdBy === undefined || s.createdBy === 'daemon');
  const targets = new Set<unknown>();
  for (const s of rawSteps) {
    if (s.on && typeof s.on === 'object') for (const t of Object.values(s.on)) targets.add(t);
  }
  const docs = rawSteps.filter((s) => s.kind === 'doc' && isPart(s) && typeof s.id === 'string' && !targets.has(s.id));
  const terminals = rawSteps.filter((s) => s.terminal === true && (s.scope === undefined || s.scope === 'part'));
  if (docs.length !== 1 || terminals.length !== 1) return raw;
  const doc = docs[0]!;
  const terminal = terminals[0]!;
  if (terminal === doc || (terminal.on !== undefined && (typeof terminal.on !== 'object' || terminal.on.pass !== undefined))) return raw;
  const index = rawSteps.indexOf(terminal);
  const upgraded = rawSteps.map((s, i) => (i === index ? { ...s, on: { ...(s.on ?? {}), pass: doc.id } } : s));
  return { ...(raw as object), steps: upgraded };
}

/** The entry step, the first, is a part step the daemon chains: the root
 *  task the plan creates stands for it. A rule of the engine, kept for a
 *  stored definition too. */
function entryIssues(steps: readonly StepOutput[], ctx: IssueSink): void {
  const entry = steps[0];
  if (!entry || entry.scope !== 'part' || entry.createdBy !== 'daemon') {
    ctx.addIssue({ code: 'custom', path: ['steps', 0, 'scope'], message: 'the first step is the entry step: a part step the daemon chains, which the root task stands for' });
  }
}

/**
 * The part's graph, read from its executable transitions (`executableEvents`)
 * rather than from the order its steps are written in:
 *  - every part step can be reached from the entry step;
 *  - from every part step the chain can still reach its terminal step, or the
 *    step runs once the terminal step released the dependents (a doc);
 *  - a step that merges the branch works on what a step that writes the
 *    worktree produced: every path from the entry step to it passes through
 *    such a step (the entry step is one, so a definition whose entry is right
 *    meets this rule; it still names the step when the entry is wrong);
 *  - a job step that opens a pull request needs a part step that writes the
 *    worktree, the branch it opens the request from.
 * The rules read the steps' capabilities (`capabilitiesOf`), never the name of
 * their kind. Each message names the step; a transition target is only quoted
 * once the schema accepted it as a step id.
 */
function graphIssues(steps: readonly StepOutput[], indexOf: ReadonlyMap<string, number>, ctx: IssueSink): void {
  const entry = steps[0];
  if (!entry || entry.scope !== 'part' || entry.createdBy !== 'daemon') return;
  // The entry step is chosen freely: the root task the plan creates follows
  // it (`rootTaskTypeOf`). A doc documents a step before it, so it is never
  // the entry; a step that reads or lands the branch is judged below, with
  // every other step that needs a branch.
  if (entry.kind === 'doc') {
    ctx.addIssue({ code: 'custom', path: ['steps', 0, 'kind'], message: 'a doc step documents the step before it: it cannot be the entry step' });
  }
  const part = steps.map((s, i) => ({ s, i })).filter(({ s }) => s.scope === 'part');
  const successors = (i: number): number[] => executableTargets(steps[i]!)
    .map((target) => indexOf.get(target))
    .filter((t): t is number => t !== undefined && t !== i && steps[t]!.scope === 'part');
  const walk = (from: number[], through: (i: number) => boolean = () => true): Set<number> => {
    const seen = new Set<number>(from);
    const queue = [...from];
    while (queue.length > 0) {
      const i = queue.shift()!;
      if (!through(i)) continue;
      for (const next of successors(i)) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
    return seen;
  };
  const reachable = walk([0]);
  const terminals = part.filter(({ s }) => s.terminal).map(({ i }) => i);
  // The steps from which a terminal step can be reached: walked backwards
  // from the terminal steps, over the transitions that lead to them.
  const leadsToTerminal = stepsLeadingToTerminal({ steps });
  // A step that cannot reach the terminal step is only allowed as the
  // documentation written once the terminal step released the dependents:
  // a doc step reached from it, which may lead only to more such doc steps
  // (every successor of a step that cannot reach the terminal cannot either).
  const afterTerminal = walk(terminals);
  for (const { s, i } of part) {
    if (!reachable.has(i)) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'id'], message: 'no transition leads to this step from the entry step' });
      continue;
    }
    if (terminals.length > 0 && !leadsToTerminal.has(s.id) && !(s.kind === 'doc' && afterTerminal.has(i))) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'on'], message: 'the terminal step cannot be reached from this step: the chain would never release its dependents' });
    }
  }
  // Reached from the entry step without passing through a step that writes
  // the worktree: no branch exists there yet.
  const beforeWorktree = walk([0], (i) => !hasCapability(steps[i]!, 'writes_worktree'));
  for (const { s, i } of part) {
    // A step that writes the worktree creates it, and merges its own branch
    // (`code-self`).
    if (!beforeWorktree.has(i) || hasCapability(s, 'writes_worktree')) continue;
    if (hasCapability(s, 'merges_branch')) {
      ctx.addIssue({
        code: 'custom', path: ['steps', i, 'kind'],
        message: 'a merge step integrates the branch a code step produces: a code step must come before it on every path from the entry step',
      });
    } else if (s.kind === 'review') {
      ctx.addIssue({
        code: 'custom', path: ['steps', i, 'kind'],
        message: 'a step that reads the worktree reads what a step that writes it produced: such a step must come before it on every path from the entry step',
      });
    }
  }
  // A step that opens a pull request runs once per job, outside the part's
  // graph, after every part landed: it opens it from the branch the part
  // steps wrote, so some part step must write the worktree.
  if (part.some(({ s }) => hasCapability(s, 'writes_worktree'))) return;
  steps.forEach((s, i) => {
    if (s.scope !== 'job' || !hasCapability(s, 'opens_pr')) return;
    ctx.addIssue({
      code: 'custom', path: ['steps', i, 'kind'],
      message: 'a step that opens a pull request needs the branch a code step produces: the pipeline has no part step that writes the worktree',
    });
  });
}

/** What one step must be on its own regarding the GitHub steps: a chain step
 *  names its role and has no `onFail`; a GitHub step runs once per job, as
 *  declared, with only the settings its runner reads. */
function githubStepIssues(step: StepOutput, i: number, ctx: IssueSink): void {
  const at = (...rest: (string | number)[]) => ['steps', i, ...rest];
  if (isPluginStepKind(step.kind) || isHumanStepKind(step.kind)) return;
  if (!isGithubStepKind(step.kind)) {
    if (step.role === undefined && step.agentType === undefined) {
      ctx.addIssue({ code: 'custom', path: at('role'), message: 'the step needs the project role whose agent runs it' });
    }
    if (step.onFail !== undefined) ctx.addIssue({ code: 'custom', path: at('onFail'), message: 'only a wait_checks or wait_remote_review step has onFail' });
    return;
  }
  if (step.scope !== 'job') ctx.addIssue({ code: 'custom', path: at('scope'), message: `a ${step.kind} step runs once per job: its scope is job` });
  const creator = step.kind === 'open_pr' ? 'pilot' : 'daemon';
  if (step.createdBy !== creator) {
    ctx.addIssue({
      code: 'custom', path: at('createdBy'),
      message: step.kind === 'open_pr'
        ? 'the open_pr step is the pull request task the pilot creates: createdBy is pilot'
        : `the daemon runs a ${step.kind} step: createdBy is daemon`,
    });
  }
  if (step.terminal) ctx.addIssue({ code: 'custom', path: at('terminal'), message: 'a job step is never terminal: the terminal step is a part step' });
  if (isDaemonRunStepKind(step.kind)) {
    if (step.role !== undefined) ctx.addIssue({ code: 'custom', path: at('role'), message: `the daemon runs a ${step.kind} step: it has no role` });
  } else if (step.role !== 'merge') {
    // The pull request task is a `merge` task (`--landing pr`): the agent of
    // the project's merge role runs it.
    ctx.addIssue({ code: 'custom', path: at('role'), message: 'the open_pr step runs on the merge role, as the pull request task does' });
  }
  // Nothing would read them: the pilot creates the pull request task from the
  // plan's commands, and the daemon runs the wait steps without an agent.
  if (step.instructions !== '') ctx.addIssue({ code: 'custom', path: at('instructions'), message: `a ${step.kind} step takes no instructions` });
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (step[key] !== undefined) ctx.addIssue({ code: 'custom', path: at(key), message: `a ${step.kind} step takes no model` });
  }
  if (Object.keys(step.output).length > 0) ctx.addIssue({ code: 'custom', path: at('output'), message: `a ${step.kind} step hands nothing over` });
  if (step.onFail !== undefined && step.kind !== 'wait_checks' && step.kind !== 'wait_remote_review') {
    ctx.addIssue({ code: 'custom', path: at('onFail'), message: 'only a wait_checks or wait_remote_review step has onFail' });
  }
}

/**
 * The GitHub steps run once each, in the order of `GITHUB_STEP_KINDS` among
 * themselves, and a `wait_*` step needs the `open_pr` before it that opens
 * what it waits on. They are job steps, outside the part's graph: where they
 * are written among the part steps does not matter.
 */
function githubOrderIssues(steps: readonly StepOutput[], ctx: IssueSink): void {
  let lastRank = -1;
  // What a wait step waits on is the pull request a step opened.
  const hasOpen = steps.some((s) => hasCapability(s, 'opens_pr'));
  steps.forEach((step, i) => {
    const rank = (GITHUB_STEP_KINDS as readonly string[]).indexOf(step.kind);
    if (rank < 0) return;
    if (rank === lastRank) ctx.addIssue({ code: 'custom', path: ['steps', i, 'kind'], message: `a pipeline has one ${step.kind} step` });
    else if (rank < lastRank) {
      ctx.addIssue({ code: 'custom', path: ['steps', i, 'kind'], message: `the GitHub steps run in the order ${GITHUB_STEP_KINDS.join(', ')}` });
    }
    lastRank = Math.max(lastRank, rank);
    if (rank > 0 && !hasOpen) ctx.addIssue({ code: 'custom', path: ['steps', i, 'kind'], message: `a ${step.kind} step needs an open_pr step before it` });
  });
}

/** A definition as stored and read: every default applied. */
export type PipelineDefinition = z.output<typeof pipelineDefinitionSchema>;
export type PipelineStep = z.output<typeof pipelineStepSchema>;
export type OutputField = z.output<typeof fieldSchema>;
export type StepProof = z.output<typeof proofSchema>;
export type PluginStepProof = z.output<typeof pluginProofSchema>;

export function isPluginProof(proof: StepProof): proof is PluginStepProof {
  return isNamespaced(proof.id);
}

/**
 * The type of the root task a plan creates for a pipeline: it follows the
 * entry step. A step that writes the worktree is a code task, as every root
 * was; a step that touches no repository, or a person's step, is a chore
 * (a person's entry waits for them, `human-step.ts`).
 */
export function rootTaskTypeOf(def: { steps: readonly { kind: string }[] }): 'code' | 'chore' {
  const entry = def.steps[0];
  return entry && (entry.kind === 'chore' || isHumanStepKind(entry.kind)) ? 'chore' : 'code';
}

/** The GitHub steps of a definition, by kind (each absent when it has none). */
export function githubSteps(def: Pick<PipelineDefinition, 'steps'>): Partial<Record<GithubStepKind, PipelineStep>> {
  const out: Partial<Record<GithubStepKind, PipelineStep>> = {};
  for (const step of def.steps) if (isGithubStepKind(step.kind)) out[step.kind] ??= step;
  return out;
}

/** Does the pipeline land its job through a pull request (`open_pr`)? */
export function opensPullRequest(def: { steps: readonly { kind: string }[] }): boolean {
  return def.steps.some((s) => s.kind === 'open_pr');
}

/** The remote-writing step ids a person allowed (`remoteWritesSchema.steps`). */
export function coveredRemoteSteps(def: Pick<PipelineDefinition, 'steps' | 'remoteWrites'>): string[] {
  if (!def.remoteWrites) return [];
  return def.remoteWrites.steps ?? def.steps.filter((s) => s.kind === 'open_pr').map((s) => s.id);
}

/**
 * Does the step's closing decide whether it passes, through a verdict read
 * from its contract? A review always does (its verdict); a step run by an
 * agent type does when its pass rule is a decision (its `review_verdict`
 * proof); any other agent step passes once DONE.
 */
export function decidesOutcome(step: Pick<PipelineStep, 'kind' | 'proof'> & { agentType?: string }): boolean {
  if (step.agentType !== undefined) return step.proof.some((p) => p.id === 'review_verdict');
  return step.kind === 'review';
}

/** Does the step wait for a person's approval once its other proofs pass? */
export function requiresApproval(step: Pick<PipelineStep, 'proof'>): boolean {
  return step.proof.some((p) => p.id === 'approved_by_human');
}
