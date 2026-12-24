// Generated from packages/sdk/src/contract/questions.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type SeriesPlanMode = 'sequential-here' | 'sequential-new-mission' | 'kanban-full' | 'kanban-code-self' | 'kanban-code-group';
/** `research` and `chore`: only for a step of a pipeline of the person's own
 *  that runs on that project role. */
export type SeriesPlanRole = 'orchestrator' | 'mission' | 'code' | 'review' | 'merge' | 'doc' | 'research' | 'chore';
export type SeriesPlanGroupRole = 'code' | 'review' | 'merge' | 'doc' | 'research' | 'chore';
/** What the UI sends back once the form is submitted. */
export type SeriesPlanAnswer = {
    mode: SeriesPlanMode;
    roles: Partial<Record<SeriesPlanRole, SeriesPlanRoleConfig>>;
    /** Settings per plan group, keyed by the group names of the form sent.
     *  Resolution: task override > group > series role > project role. */
    groups?: Record<string, SeriesPlanGroupConfig>;
    /** Free text typed below the form. It may qualify or contradict the
     *  choices: the agent must read it. */
    note?: string;
    /** The job's branch. `{ kind: 'new', name }` cuts a new branch (from the
     *  remote's target in a project that lands through pull requests, from the
     *  project's local target otherwise); `{ kind: 'existing', name }` starts the
     *  job from a branch the repository already has. A bare string is the
     *  earlier form: a new branch, read only in a project that lands through pull
     *  requests. The daemon checks it again and may number a new one (`-2`).
     *  Absent: the job lands as it did before the field existed. */
    branch?: string | SeriesPlanBranch;
    /** What happens once the job's work is in its branch: `merge` (default)
     *  merges it into the target, through the pull request in a project that
     *  lands through one; `keep` leaves it on the branch, its ideas partial
     *  until the branch lands. */
    finish?: SeriesPlanFinish;
    /** For a project that lands through pull requests: the job resolves its
     *  ideas' issues entirely, so its pull request closes them (`Fixes`) even
     *  when an idea is carried by several jobs. Absent = not said. */
    resolves_issues?: boolean;
    /** The id of a Kanban pipeline a person wrote, for the parts of a
     *  `kanban-full` job: the code task commands name it instead of `full`, and
     *  the daemon chains each part through its steps. Absent: the mode's
     *  built-in pipeline, as before the field existed. */
    pipeline?: string;
    /** Where each bloc of the plan goes, keyed by bloc name (a part's `group`,
     *  else its title). A bloc the answer leaves out keeps what the agent
     *  proposed, else the account's default destination. Present: it decides
     *  over `mode` and `pipeline`, which then only carry the saved default
     *  plan; models per bloc stay in `groups[<bloc>]`. Absent: the plan runs
     *  by `mode`, as before the field existed. */
    blocs?: Record<string, SeriesPlanBlocDestination>;
    /** What the person changed, for this series, of how each pipeline lands its
     *  work, keyed by pipeline id. An entry decides for that pipeline over
     *  `branch`, `finish` and `resolves_issues`, which then apply only to the
     *  pipelines the answer leaves out. Absent: every pipeline lands as its
     *  definition says, else as its project does. */
    landings?: Record<string, SeriesPlanPipelineLanding>;
    /** `false`: the person only answers the agent (`note`, the notes of the
     *  held blocs) and nothing leaves: no task, no branch, no round. Absent or
     *  `true`: the plan is launched, as before the field existed. */
    launch?: boolean;
};
/** One pipeline's landing as the planner's answer changes it
 *  (`SeriesPlanAnswer.landings`): its job branch, what happens to that branch
 *  at the end, and whether its pull request resolves the ideas' issues. */
export type SeriesPlanPipelineLanding = {
    branch?: SeriesPlanBranch;
    finish?: SeriesPlanFinish;
    resolves_issues?: boolean;
};
/** Where one bloc of a plan goes: the Kanban through a pipeline, coded in
 *  sequence in this mission (`here`) or in a new one, or held back to talk
 *  about again (`wait`, with the person's answer to what was missing). */
export type SeriesPlanBlocDestination = {
    kind: 'pipeline';
    pipeline: string;
} | {
    kind: 'here';
} | {
    kind: 'new-mission';
} | {
    kind: 'wait';
    note?: string;
};
/** What the agent proposes for one bloc: why it is cut so, its destination
 *  (a pipeline id, `here` or `new-mission`), whether it is ready to leave,
 *  and what is missing when it is not. */
export type SeriesPlanBlocProposal = {
    reason?: string;
    destination?: string;
    ready?: boolean;
    missing?: string;
};
/** The branch a planned job works on (`SeriesPlanAnswer.branch`). */
export type SeriesPlanBranch = {
    kind: 'new' | 'existing';
    name: string;
};
/** Where a planned job's branch ends up (`SeriesPlanAnswer.finish`). */
export type SeriesPlanFinish = 'merge' | 'keep';
/** Settings of a plan group: per role, the same fields as a global row.
 *  Absent = the role's global setting (then the project role) applies.
 *  `pipeline`: the Kanban pipeline the group's parts run through instead of
 *  the series one (`kanban-full` or `kanban-code-self` only, never
 *  `code-group`); its roles are the ones the group may set. `mission`: the
 *  model of the new mission a bloc goes to (`new-mission`), backend and model
 *  only. */
export type SeriesPlanGroupConfig = Partial<Record<SeriesPlanGroupRole, SeriesPlanRoleConfig>> & {
    pipeline?: string;
    mission?: SeriesPlanRoleConfig;
};
/** Setting of one row. Every field is optional: absent = inherit
 *  (project role for the model, Timon's global fallback for the fallback).
 *  Present = valid for THIS series only. */
export type SeriesPlanRoleConfig = {
    backend?: string;
    model?: string;
    fallbackBackend?: string;
    fallbackModel?: string;
};
/** Who carries an option out when it is an action: the agent that asks, or the user. */
export type PluginQuestionOptionActor = 'agent' | 'user';
export type PluginQuestionOption = Readonly<{
    label: string;
    description: string | null;
    /** `null` when the option is not an action, or the agent did not say. */
    actor: PluginQuestionOptionActor | null;
}>;
export type PluginQuestionItem = Readonly<{
    /** The text of the question. It is also the key of its answer. */
    question: string;
    header: string | null;
    /** Empty for a free-text question. Every question also takes free text (cf. `PluginQuestionAnswerValue`). */
    options: readonly PluginQuestionOption[];
    multiSelect: boolean;
    placeholder: string | null;
}>;
/** The Kanban planner an agent opens with `kanban_plan`. `group` is the part's
 *  group name when the agent proposed one (model settings per group), else `null`. */
export type PluginQuestionPlan = Readonly<{
    title: string;
    volets: ReadonlyArray<Readonly<{
        title: string;
        description: string | null;
        group: string | null;
    }>>;
    /** What the agent proposed per bloc (a part's `group`, else its title), its
     *  destination filled with the account's default where it proposed none.
     *  Absent on a card opened before the field existed. */
    blocs?: Readonly<Record<string, Readonly<SeriesPlanBlocProposal>>>;
}>;
export type PluginQuestion = Readonly<{
    id: string;
    missionId: string;
    agent: string;
    kind: 'question' | 'series_plan';
    /** The form's questions; empty for a `series_plan`. */
    questions: readonly PluginQuestionItem[];
    /** The planner's context; `null` for a plain `question`. */
    plan: PluginQuestionPlan | null;
    createdAt: number;
    /** When an unattended mission refuses the card by itself; `null` = it waits. */
    expiresAt: number | null;
}>;
/**
 * The answer to one question: a label (or any text), the labels of a
 * multi-select, or the pick and the free text typed beside it — `{ text }`
 * alone when nothing is ticked, `choices` on a multi-select.
 */
export type PluginQuestionAnswerValue = string | readonly string[] | Readonly<{
    choice?: string;
    choices?: readonly string[];
    text: string;
}>;
/** What a plugin answers. `answers` is keyed by the text of each question. */
export type PluginQuestionAnswer = Readonly<{
    answers: Readonly<Record<string, PluginQuestionAnswerValue>>;
    /** @deprecated The form has no global note any more: put the text in the answer of its question. Still relayed to the agent. */
    note?: string;
}> | Readonly<{
    plan: SeriesPlanAnswer;
}> | Readonly<{
    cancel: true;
}>;
export type PluginQuestionResolution = Readonly<{
    id: string;
    status: 'answered' | 'cancelled';
}>;
export type PluginQuestionListFilter = {
    kinds?: ReadonlyArray<'question' | 'series_plan'>;
    /** Project slug of the agent that asks. */
    project?: string;
    limit?: number;
};
export type PluginQuestionErrorCode = 'invalid' | 'not_found';
export type PluginQuestionEventKind = 'question_pending' | 'question_resolved';
/** Who: `agent` (name), `user` (account id when known), `plugin` (plugin id), `system`, `unknown`. */
export type PluginQuestionActor = Readonly<{
    kind: string;
    id: string | null;
}>;
export type PluginQuestionPendingEvent = Readonly<{
    kind: 'question_pending';
    questionId: string;
    question: PluginQuestion;
    /** Who caused the event: the agent that asked. */
    origin: PluginQuestionActor;
}>;
export type PluginQuestionResolvedEvent = Readonly<{
    kind: 'question_resolved';
    questionId: string;
    /** `answered`, `cancelled` (denied or closed) or `expired` (no answer in time, mission over, nobody waits any more). */
    status: 'answered' | 'cancelled' | 'expired';
    question: PluginQuestion;
    /** Who caused the event: the user or plugin that answered, or `system` for an expiry. */
    origin: PluginQuestionActor;
    /** The action behind the decision (`ui_form_submit`, `plugin`, `auto_timeout`, `mission_end`…). */
    decisionOrigin: string;
}>;
export type PluginQuestionEvent = PluginQuestionPendingEvent | PluginQuestionResolvedEvent;
export type PluginQuestionEventMap = {
    question_pending: PluginQuestionPendingEvent;
    question_resolved: PluginQuestionResolvedEvent;
};
export type PluginQuestionEventHandler = (ev: PluginQuestionEvent) => void | Promise<void>;
