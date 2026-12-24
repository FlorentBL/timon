/**
 * A Kanban pipeline as `GET /api/kanban/pipelines` answers it — mirror of
 * `orchestrator/src/pipeline-definition.ts` (the parsed definition, every
 * default applied) and of the route's `view()` (`kanban-pipeline-routes.ts`).
 * The two packages are separate: the app never imports the daemon's code.
 *
 * Kept free of React and of the product editor: `@timon/ui` exports the hook
 * whose value carries these types on every page.
 */

/** The kinds of a part's chain, each a task. `chore` is the engine kind of a
 *  step an agent type runs without touching the repository: only a step that
 *  names its agent type has it. */
export type ChainStepKind = 'code' | 'review' | 'merge' | 'doc' | 'chore';

/**
 * What a step run by an agent type does to the chain's Git work
 * (`STEP_REPOSITORY` of the daemon's `pipeline-definition.ts`): the engine
 * kind follows from it (`REPOSITORY_KIND`), never the other way.
 */
export const STEP_REPOSITORY = ['none', 'reads_worktree', 'writes_worktree', 'merges_branch'] as const;
export type StepRepository = (typeof STEP_REPOSITORY)[number];

export const REPOSITORY_KIND: Readonly<Record<StepRepository, ChainStepKind>> = {
  none: 'chore', reads_worktree: 'review', writes_worktree: 'code', merges_branch: 'merge',
};

/** The repository setting an engine kind stands for, when it has one. */
export function repositoryOfKind(kind: string): StepRepository | undefined {
  return STEP_REPOSITORY.find((r) => REPOSITORY_KIND[r] === kind);
}

/** How a step run by an agent type passes (`passWhenSchema` of the daemon). */
export type PassWhen =
  | { rule: 'contract' }
  /** An enum field of the contract takes one of the `passing` values. */
  | { rule: 'decision'; field: string; passing: string[] }
  | { rule: 'approved_by_human' };

/** How the job reaches the forge: once per job, after every other step, in
 *  this order (`GITHUB_STEP_KINDS` of the daemon's `pipeline-definition.ts`). */
export const GITHUB_STEP_KINDS = ['open_pr', 'wait_checks', 'wait_remote_review', 'wait_remote_merge'] as const;
export type GithubStepKind = (typeof GITHUB_STEP_KINDS)[number];

/** A step kind a plugin contributes, `<plugin-id>:<kind>`: a job step the daemon runs. */
export type PluginStepKind = `${string}:${string}`;

export type BuiltinStepKind = ChainStepKind | GithubStepKind;
/** A part step a person runs: no agent, an assignee, a form made from its
 *  output contract (`HUMAN_STEP_KIND` of the daemon). */
export type HumanStepKind = 'human';
export type PipelineStepKind = BuiltinStepKind | HumanStepKind | PluginStepKind;

export function isGithubStepKind(kind: string): kind is GithubStepKind {
  return (GITHUB_STEP_KINDS as readonly string[]).includes(kind);
}

/** The shape of the daemon's `PLUGIN_EXTENSION_ID_RE` (`pipeline-definition.ts`). */
const PLUGIN_EXTENSION_ID = /^[a-z0-9-]{3,40}:[a-z][a-z0-9_-]{0,39}$/;

export function isPluginStepKind(kind: string): kind is PluginStepKind {
  return PLUGIN_EXTENSION_ID.test(kind);
}

/** A plugin proof, `<plugin-id>:<proof>`. */
export function isPluginProofId(id: string): id is `${string}:${string}` {
  return PLUGIN_EXTENSION_ID.test(id);
}

/** The steps the daemon runs itself: no agent, so no role, instructions or model. */
export function isDaemonRunKind(kind: string): boolean {
  return kind === 'wait_checks' || kind === 'wait_remote_review' || kind === 'wait_remote_merge' || isPluginStepKind(kind);
}

export type PipelineFieldType =
  | 'text' | 'markdown' | 'enum' | 'list' | 'boolean' | 'number' | 'git_sha' | 'url' | 'file_list' | 'link_list';

export type PipelineOutputField =
  | { type: 'enum'; values: string[]; required: boolean }
  | { type: Exclude<PipelineFieldType, 'enum'>; required: boolean };

export type PipelineStepProof =
  /** `passing`: every value that passes, when more than one does (a
   *  decision); `equals` is then its first. */
  | { id: 'review_verdict'; field: string; equals: string; passing?: string[] }
  | { id: 'merged_sha'; field: string }
  /** A person approves the step once its other proofs pass: no field. */
  | { id: 'approved_by_human' }
  /** The forge's state, read by the daemon: on `wait_checks` and `wait_remote_merge`. */
  | { id: 'checks_green' }
  | { id: 'pr_merged' }
  /** A plugin's proof: it reads one output field of a plugin step. */
  | { id: `${string}:${string}`; field: string; settings?: Record<string, PipelineConfigValue> };

/** A plugin step's setting, or a plugin proof's: scalars and short lists. */
export type PipelineConfigValue = string | number | boolean | string[];

export type PipelineTransitions = { pass?: string; fail?: string; timeout?: string };

/** Who a person's step waits for: the chain root's owner, or a named account (its id). */
export type PipelineStepAssignee = 'owner' | { user: string };

/** What a step does to the chain's Git work (the daemon's `STEP_CAPABILITIES`). */
export type PipelineStepCapability = 'none' | 'writes_worktree' | 'merges_branch' | 'opens_pr';

export type PipelineStepView = {
  id: string;
  kind: PipelineStepKind;
  /** The step template the step was made from (`<id>@<version>`): saving
   *  fills its kind, contract and proofs from it again, so a step that changes
   *  or removes what the template gave drops it (`detachedFromTemplate`). */
  template?: string;
  /** What a step made from a user template does to the chain's Git work, as
   *  the store derived it from the template and the step's proofs: never
   *  sent back (`definitionBody`), the store derives it again. */
  capabilities?: PipelineStepCapability[];
  /** Project role whose agent runs the step; absent on a step the daemon runs. */
  role?: string;
  /** A named agent that runs the step instead of the agent of its role (a
   *  part step of an own pipeline only); `role` stays its post. */
  agent?: string;
  /** The agent type that runs the step (an agent role id) instead of a post:
   *  the least busy agent of that type in the task's project runs it. */
  agentType?: string;
  /** A step run by an agent type: what it does to the chain's Git work; its
   *  `kind` follows from it. */
  repository?: StepRepository;
  /** A step run by an agent type: how it passes, beside the proof it compiles to. */
  passWhen?: PassWhen;
  instructions: string;
  output: Record<string, PipelineOutputField>;
  proof: PipelineStepProof[];
  on: PipelineTransitions;
  /** The step's own rounds: the chain stops the `maxIterations`-th time this
   *  step sends the work back, whatever other steps sent back. */
  maxIterations: number;
  /** How many times one chain may run this step, however it is reached
   *  (absent: the daemon's ceiling). Part steps only. */
  maxVisits?: number;
  /** A person's step: who it waits for (absent: the chain root's owner). */
  assignee?: PipelineStepAssignee;
  /** A person's step: past this many hours open, it takes its `timeout`. */
  deadlineHours?: number;
  terminal: boolean;
  /** `part`: once per code task. `job`: once per job (created by the pilot). */
  scope: 'part' | 'job';
  createdBy: 'daemon' | 'pilot';
  backend?: string;
  model?: string;
  fallbackBackend?: string;
  fallbackModel?: string;
  /** `wait_checks` and `wait_remote_review`: a failure the forge reports is
   *  left to a person (`ask`, absent) or repaired by the daemon (`repair`). */
  onFail?: 'ask' | 'repair';
  /** A plugin step's settings, read by its kind; plugin steps only. */
  config?: Record<string, PipelineConfigValue>;
};

/** Who allowed a pipeline to push and open pull requests, and when (set by
 *  the daemon; `userId` null for the operator). */
/** `steps`: the remote-writing steps the decision covers (absent: the `open_pr` steps). */
export type PipelineRemoteWrites = { userId: string | null; name: string; at: number; steps?: string[] };

/** How a pipeline's work lands (`pipelineLandingSchema` of the daemon's
 *  `pipeline-definition.ts`): `branch` says where its tasks work (`job`: one
 *  branch for the job; `target`: each task starts from the project's target
 *  and lands there), `finish` what becomes of a job branch at the end. Absent:
 *  the pipeline follows its project. */
export type PipelineLanding = { branch: 'job' | 'target'; finish?: 'merge' | 'keep' };

export type KanbanPipelineView = {
  id: string;
  name: string;
  version: number;
  builtin: boolean;
  steps: PipelineStepView[];
  /** How its work lands; absent = the project decides. */
  landing?: PipelineLanding;
  /** Present when a step writes on the forge (`open_pr`). */
  remoteWrites?: PipelineRemoteWrites;
  /** Which plugin, at which version, provides each plugin kind and proof (set by the daemon). */
  plugins?: Record<string, { plugin: string; version: string }>;
  owner_user_id: string | null;
  created_at: number | null;
  updated_at: number | null;
  /** Why it cannot run in the project the list was asked about
   *  (`?project=`); absent when it can, or when none was asked. */
  unavailable?: PipelineUnavailable;
  /** The projects whose stored default pipeline it is (set by the daemon). */
  default_for?: string[];
  /** Who would run each step in the project the list was asked about
   *  (`?project=`), in the shape of the planner card's crew. */
  crew?: Array<{
    step: string; kind: string; agents: string[]; agentType?: string;
    person?: { name: string | null; avatar_url: string | null; you: boolean };
  }>;
  /** Only on a draft opened from an agent's proposal of a change: the
   *  creation date of the stored pipeline it was proposed against, sent with
   *  its save so that one deleted and created again under its id is refused. */
  expectedCreatedAt?: number;
};

/** Why a pipeline cannot run in a project: the first step an agent runs that
 *  resolves to no agent there (`pipeline-step-runner.ts` of the daemon). */
export type PipelineUnavailable =
  | { step: string; kind: string; reason: 'no_agent' }
  /** The step's agent type has no agent in the project. */
  | { step: string; kind: string; reason: 'no_agent_type'; agentType: string }
  | { step: string; kind: string; reason: 'agent_elsewhere'; agent: string }
  | { step: string; kind: string; reason: 'agent_other_repo'; agent: string }
  /** The agent the step falls to (its post's, or the task's own) works outside
   *  the project's repository: never named. */
  | { step: string; kind: string; reason: 'runner_other_repo' }
  /** The step template the step comes from no longer resolves for the
   *  pipeline's owner, wherever it would run. */
  | { step: string; kind: string; reason: 'template_unresolved' };

/**
 * Built-in behaviours of a step kind, kept in the daemon's code and never in
 * a definition — mirror of `STEP_KIND_BEHAVIOURS` (`pipeline-definition.ts`),
 * which `pipeline-editor-model.test.ts` reads back so the two cannot drift.
 * The editor shows them as read-only lines.
 */
export const STEP_KIND_BEHAVIOURS: Readonly<Partial<Record<BuiltinStepKind | HumanStepKind, readonly string[]>>> = {
  code: ['ends_chain_without_changes'],
  review: ['only_with_changes', 'git_only', 'unreadable_verdict_blocks'],
  merge: ['git_only'],
  doc: ['only_with_librarian'],
  open_pr: ['lands_through_pull_request', 'daemon_pushes', 'github_only'],
  wait_checks: ['run_by_daemon'],
  wait_remote_review: ['run_by_daemon', 'leaves_on_remote_approval'],
  wait_remote_merge: ['run_by_daemon', 'holds_dependents_until_merged'],
  human: ['run_by_person', 'never_dispatched'],
};

/** The order of the built-ins in the list, as the daemon answers them. */
export const BUILTIN_PIPELINE_IDS = ['full', 'code-self', 'code-group'] as const;

/** A field a plugin declares: a step kind's config or output, a proof's setting. */
export type PluginFieldView = {
  type: PipelineFieldType;
  label?: string;
  values?: string[];
  required: boolean;
};

/** A step kind a plugin provides now, as `GET /api/kanban/pipeline-extensions` answers it. */
export type PluginStepKindView = {
  kind: PluginStepKind;
  plugin_id: string;
  plugin_version: string;
  label: string;
  description: string | null;
  scope: 'job';
  config_fields: Record<string, PluginFieldView>;
  output_fields: Record<string, PluginFieldView>;
  /** The proofs a new step of the kind starts with. */
  proofs: Array<{ id: string; field: string }>;
  writes_remote: boolean;
};

/** A proof a plugin provides now. */
export type PluginProofView = {
  proof: `${string}:${string}`;
  plugin_id: string;
  plugin_version: string;
  label: string;
  description: string | null;
  field_type: PipelineFieldType;
  settings_fields: Record<string, PluginFieldView>;
};

/** What the plugins provide now; empty while unread or unreadable. */
export type PipelineExtensions = { kinds: PluginStepKindView[]; proofs: PluginProofView[] };
