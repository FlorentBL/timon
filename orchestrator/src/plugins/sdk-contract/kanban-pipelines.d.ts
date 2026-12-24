// Generated from packages/sdk/src/contract/kanban-pipelines.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * `ctx.kanban.pipelines` and `ctx.approvals` (API 37): the Kanban pipelines a
 * plugin owns, the step kinds and proofs it contributes, and the approvals
 * waiting on the caller's chains.
 *
 * A leaf of the public contract: `@timon-ai/sdk` names it without the
 * implementation. The vocabularies below are spelled out from the daemon's
 * (`pipeline-definition.ts`, `kanban-step-registry.ts`), which prove at
 * compilation that both agree (`plugins/kanban-pipelines-facade.ts`).
 */
import type { WriteOrigin } from './origin.js';
/** The closed vocabulary of the fields a step hands over, reads or is set with. */
export type PluginPipelineFieldType = 'text' | 'markdown' | 'enum' | 'list' | 'boolean' | 'number' | 'git_sha' | 'url' | 'file_list' | 'link_list';
/** A field of a step's output contract, as a definition writes it. */
export type PluginPipelineOutputField = {
    type: 'enum';
    values: string[];
    required?: boolean;
} | {
    type: Exclude<PluginPipelineFieldType, 'enum'>;
    required?: boolean;
};
/** A proof that gates a step's exit. A namespaced id (`<plugin-id>:<proof>`) is a plugin's. */
export type PluginPipelineProof = 
/** `passing`: every value that passes, when more than one does; `equals` is then its first. */
{
    id: 'review_verdict';
    field: string;
    equals: string;
    passing?: string[];
} | {
    id: 'merged_sha';
    field: string;
} | {
    id: 'approved_by_human';
} | {
    id: 'checks_green';
} | {
    id: 'pr_merged';
} | {
    id: `${string}:${string}`;
    field: string;
    settings?: Record<string, PluginPipelineConfigValue>;
};
/** A config value of a plugin step, or a setting of a plugin proof. */
export type PluginPipelineConfigValue = string | number | boolean | string[];
/** One step of a Kanban pipeline. A kind `<plugin-id>:<kind>` is a plugin's job step; `human` is a part step a person runs. */
export type PluginPipelineStepDefinition = {
    id: string;
    /** `chore`: a step run by an agent type that touches no repository; a step that names its agent type takes the kind its `repository` gives, and may leave it out on write. */
    kind: 'code' | 'review' | 'merge' | 'doc' | 'chore' | 'open_pr' | 'wait_checks' | 'wait_remote_review' | 'wait_remote_merge' | 'human' | `${string}:${string}`;
    /** The agent type (an agent role id) one of whose agents in the task's project runs a part step, instead of a role or a named agent. */
    agentType?: string;
    /** A step run by an agent type: what it does to the chain's Git work. */
    repository?: 'none' | 'reads_worktree' | 'writes_worktree' | 'merges_branch';
    /** A step run by an agent type: how it passes; stored beside the proof it compiles to. */
    passWhen?: {
        rule: 'contract';
    } | {
        rule: 'decision';
        field: string;
        passing: string[];
    } | {
        rule: 'approved_by_human';
    };
    /** The step template a part step comes from (`<id>@<version>`, or a template id on write): its kind, runner, contract and proofs fill the step when it is saved. */
    template?: string;
    /** What a step made from a template does to the chain's Git work, set by the store from the template; absent on a step written inline. */
    capabilities?: ('none' | 'writes_worktree' | 'merges_branch' | 'opens_pr')[];
    /** The project role whose agent runs the step; absent on a step the daemon runs. */
    role?: string;
    /** A named agent that runs a part step instead of the role's agent; the pipeline is then only available in that agent's project. */
    agent?: string;
    instructions?: string;
    output?: Record<string, PluginPipelineOutputField>;
    proof?: PluginPipelineProof[];
    /** Any event may lead to any part step, an earlier one included (a loop). */
    on?: {
        pass?: string;
        fail?: string;
        timeout?: string;
    };
    /** The step's own rounds (1 to 10, 3 by default): the chain stops the `maxIterations`-th time this step sends the work back to an earlier one, whatever other steps sent back. */
    maxIterations?: number;
    /** How many times one chain may run this part step, however it reaches it (1 to 10); absent reads as 10. */
    maxVisits?: number;
    terminal?: boolean;
    scope?: 'part' | 'job';
    createdBy?: 'daemon' | 'pilot';
    /** `wait_checks` and `wait_remote_review` only. */
    onFail?: 'ask' | 'repair';
    /** A plugin step's settings, checked against its kind's `configFields`. */
    config?: Record<string, PluginPipelineConfigValue>;
    /** A person's step only: who it waits for, the chain's owner by default. A plugin leaves it to the owner; a named account is a person's choice. */
    assignee?: 'owner' | {
        user: string;
    };
    /** A person's step only: hours before it takes its `timeout` transition (1 to 2160). Absent: it never expires. */
    deadlineHours?: number;
};
/**
 * A Kanban pipeline as a plugin reads it: a built-in, or one this plugin owns.
 * `version` grows with every change; `update` takes the version it was made
 * from to refuse a silent overwrite.
 */
export type PluginKanbanPipeline = {
    id: string;
    name: string;
    version: number;
    builtin: boolean;
    /** Owned by this plugin: `update`, `duplicate` into and `delete` reach it. */
    mine: boolean;
    steps: PluginPipelineStepDefinition[];
    /**
     * Who allowed the pipeline to write on a remote, when a step does, and the
     * remote-writing steps that decision covers. Always a person (or the
     * operator): a plugin never allows a remote write.
     */
    remoteWrites?: {
        userId: string | null;
        name: string;
        at: number;
        steps?: string[];
    };
    /** Which plugin, at which version, provides each plugin kind and proof it names. */
    plugins?: Record<string, {
        plugin: string;
        version: string;
    }>;
    createdAt: number | null;
    updatedAt: number | null;
};
/** What `create` takes: the id is derived from the name when absent. */
export type PluginKanbanPipelineInput = {
    id?: string;
    name: string;
    steps: PluginPipelineStepDefinition[];
};
/** What `update` takes: `version`, when sent, is the version the change was made from. */
export type PluginKanbanPipelinePatch = {
    name?: string;
    steps?: PluginPipelineStepDefinition[];
    version?: number;
};
/** One refused field: its path (`steps.2.proof.0.field`), the step's id when known. Never the value. */
export type PluginKanbanPipelineIssue = {
    path: Array<string | number>;
    message: string;
    step?: string;
};
/**
 * `invalid` (the definition is refused, `issues` names each field by path),
 * `not_found` (unknown, or not this plugin's to see), `forbidden` (a built-in,
 * or a pipeline another owner has), `conflict` (the id is taken, or the
 * pipeline changed since the version sent), `denied` (a step chooses an LLM,
 * which is a person's choice).
 */
export type PluginKanbanPipelineErrorCode = 'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'denied';
/** A field a plugin step kind reads (config), hands over (output), or a proof's setting. */
export type PluginStepField = {
    type: PluginPipelineFieldType;
    /** What the editor shows; the field's name when absent. */
    label?: string;
    /** The values of an `enum` field, and only of one. */
    values?: string[];
    /** Default `true`. */
    required?: boolean;
};
/** The job a plugin step runs for: ids and titles only. */
export type PluginStepJob = {
    /** Stable id of the job: its group, or its single code root. */
    id: string;
    project: string | null;
    pipeline: {
        id: string;
        version: number;
    };
    /** The job's code roots, oldest first. */
    parts: Array<{
        taskId: string;
        title: string;
    }>;
    /** What the earlier plugin steps of this job handed over, by step id. */
    outputs: Record<string, Record<string, unknown>>;
};
/** What a step's `run` receives beside the job. */
export type PluginStepRunContext = {
    stepId: string;
    /** The step's settings, as the pipeline sets them. */
    config: Record<string, PluginPipelineConfigValue>;
    /** Aborted when the step's time is up: stop and return. */
    signal: AbortSignal;
};
/** How a step ended. `output` must meet the kind's `outputFields`. */
export type PluginStepResult = {
    outcome: 'pass' | 'fail';
    output?: Record<string, unknown>;
};
/**
 * A step kind a plugin contributes (`kanban-pipelines:extend`): a job step the
 * daemon runs once the job's parts are complete, named `<plugin-id>:<id>`.
 * `run` is bounded by `timeoutMs` (default 60 s, at most 10 min); a throw, a
 * timeout or an output off `outputFields` is a `fail`.
 */
export type PluginStepKindDefinition = {
    /** Local to the plugin: lowercase letters, digits, `-`, `_`. */
    id: string;
    label: string;
    description?: string;
    /** Only `job` today. */
    scope: 'job';
    configFields?: Record<string, PluginStepField>;
    outputFields?: Record<string, PluginStepField>;
    /** The proofs a new step of this kind starts with in the editor; a local id is this plugin's. */
    proofs?: Array<{
        id: string;
        field: string;
    }>;
    /**
     * The kind writes on a remote system. Only a person allows that, step by
     * step, by saving the pipeline in the editor: a plugin's own write of a
     * pipeline that adds or changes such a step is refused (`denied`), and a
     * step no person allowed fails instead of running.
     */
    writesRemote?: boolean;
    timeoutMs?: number;
    run(ctx: PluginStepRunContext, job: PluginStepJob): PluginStepResult | Promise<PluginStepResult>;
};
/**
 * A proof a plugin contributes (`kanban-pipelines:extend`), named
 * `<plugin-id>:<id>`: it reads one output field of a plugin step, of
 * `fieldType`. `check` should be pure and quick: bounded by `timeoutMs`
 * (default 2 s, at most 10 s); a throw or a timeout means it does not hold.
 */
export type PluginProofDefinition = {
    id: string;
    label: string;
    description?: string;
    fieldType: PluginPipelineFieldType;
    settingsFields?: Record<string, PluginStepField>;
    timeoutMs?: number;
    check(value: unknown, settings: Record<string, PluginPipelineConfigValue>): boolean | Promise<boolean>;
};
/** `ctx.kanban.pipelines`. */
export type PluginKanbanPipelines = {
    /** `kanban-pipelines:read`: the built-ins, then this plugin's own. */
    list(): Promise<PluginKanbanPipeline[]>;
    /** `kanban-pipelines:read`. `undefined` when unknown or another owner's. */
    get(id: string): Promise<PluginKanbanPipeline | undefined>;
    /** `kanban-pipelines:write`. Owned by this plugin. */
    create(input: PluginKanbanPipelineInput): Promise<PluginKanbanPipeline>;
    /** `kanban-pipelines:write`. One this plugin owns. */
    update(id: string, patch: PluginKanbanPipelinePatch): Promise<PluginKanbanPipeline>;
    /** `kanban-pipelines:write`. From a built-in or one this plugin owns; the copy is this plugin's. */
    duplicate(id: string, input?: {
        id?: string;
        name?: string;
    }): Promise<PluginKanbanPipeline>;
    /** `kanban-pipelines:write`. `false` for one this plugin cannot see. */
    delete(id: string): Promise<boolean>;
    /** `kanban-pipelines:extend`. Returns the disposer; the kind also goes when the plugin unloads. */
    registerStepKind(kind: PluginStepKindDefinition): () => void;
    /** `kanban-pipelines:extend`. Returns the disposer; the proof also goes when the plugin unloads. */
    registerProof(proof: PluginProofDefinition): () => void;
};
/** An approval waiting on a chain: ids and the step only, never what the step handed over. */
export type PluginApproval = {
    id: string;
    /** `step`: a closed step's chain waits; `publish`: nothing of the job is pushed before the decision. */
    kind: 'step' | 'publish';
    taskId: string;
    rootTaskId: string;
    stepId: string;
    iteration: number;
    requestedAt: number;
    /** The step's mission, `null` for a task closed outside one. */
    missionId: string | null;
    project: string | null;
};
/**
 * `ctx.approvals` (`approvals:read`). Deciding stays a person's gesture: a
 * plugin's browser half may call the session routes of the app
 * (`/api/kanban/approvals/:id/approve|request-changes`) for the person signed
 * in; the host half has no `resolve`.
 */
export type PluginApprovals = {
    /** The pending approvals the caller sees: in a request, the chains of tasks
     *  that account sees; in a job, the chains this plugin owns or, with
     *  `kanban:read:project`, those of the projects the operator granted it. */
    list(): Promise<PluginApproval[]>;
};
export type PluginKanbanPipelineEventKind = 'kanban_pipeline_created' | 'kanban_pipeline_updated' | 'kanban_pipeline_deleted';
export type PluginApprovalEventKind = 'approval_pending' | 'approval_resolved';
/** A Kanban pipeline this plugin owns changed; `pipeline` is after the write (before it for a delete). */
export type PluginKanbanPipelineEvent = Readonly<{
    kind: PluginKanbanPipelineEventKind;
    pipelineId: string;
    pipeline: Readonly<PluginKanbanPipeline>;
    /** Who wrote: a person (`user`), an agent, this or another plugin, the daemon (`system`). */
    origin: WriteOrigin;
}>;
/** An approval was asked (by the daemon) or decided (by a person). */
export type PluginApprovalEvent = Readonly<{
    kind: PluginApprovalEventKind;
    approvalId: string;
    approvalKind: 'step' | 'publish';
    taskId: string;
    rootTaskId: string;
    stepId: string;
    missionId: string | null;
    /** `approval_resolved` only. */
    status?: 'approved' | 'changes_requested';
    /** `system` for a request, the `user` who decided for a decision. */
    origin: WriteOrigin;
}>;
export type PluginKanbanPipelineEventMap = {
    kanban_pipeline_created: PluginKanbanPipelineEvent;
    kanban_pipeline_updated: PluginKanbanPipelineEvent;
    kanban_pipeline_deleted: PluginKanbanPipelineEvent;
    approval_pending: PluginApprovalEvent;
    approval_resolved: PluginApprovalEvent;
};
