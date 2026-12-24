/**
 * MCP tools mirroring the CLI commands around the Kanban: `task get`,
 * `task attach`, `task pipeline`, `series … clear`, `worktree`, `pr open`, `pipeline`, `routine`.
 */

const enc = encodeURIComponent;
const series_id = { type: 'string', description: 'Series id; defaults to THIS mission\'s series.' };
const group = { type: 'string', minLength: 1, maxLength: 60, description: 'Group of volets of the series plan; omitted = the series-wide rule.' };
const TASK_TYPES = ['code', 'review', 'merge', 'research', 'doc', 'chore'];
const id = (what) => ({ type: 'string', description: `${what} id.` });
/**
 * Copied onto every task the routine opens: a task starts with zero MCP server
 * by default, so an agent outside any project role needs them to reach its tools.
 */
const ROUTINE_EXTRAS = {
  extra_mcp_servers: {
    type: ['array', 'null'], items: { type: 'string' },
    description: 'MCP server ids given to every task this routine opens (see mcp_server_list); [] or null clears. From a mission, no stdio server the agent does not already hold.',
  },
  extra_skills: {
    type: ['array', 'null'], items: { type: 'string' },
    description: 'Skill ids injected into every task this routine opens; [] or null clears. From a mission, no skill whose `allowed-tools` the agent does not already hold.',
  },
  extra_allowed_tools: {
    type: ['array', 'null'], items: { type: 'string' },
    description: 'Tool patterns pre-allowed for every task this routine opens; [] or null clears. From a mission, only tools the agent already holds.',
  },
};
const ROUTINE_EXTRA_KEYS = Object.keys(ROUTINE_EXTRAS);
const ROUTINE_STRICT = {
  strict_agent: {
    type: 'boolean',
    description: 'true → every task this routine opens runs on `agent_name` or not at all: never handed to the role\'s holder ' +
      '(roles.json pin included), no agent created for it. An orchestrator of the project is accepted; an agent that holds ' +
      'another role, or of another project, is refused when the routine is saved. Default false (the usual rerouting).',
  },
};

const KANBAN_PIPELINE_STEPS =
  'A pipeline is a graph of steps from one entry step: each step leads to another on `pass`, `fail` or `timeout`, ' +
  'backwards too, a loop being bounded by each step\'s visit budget (maxVisits, 1-10); every step is reachable from the entry ' +
  'and reaches a `terminal` step.';
const KANBAN_PIPELINE_STEPS_SCHEMA = {
  type: 'array',
  description: 'The steps, in order. Each: { id, agentType (the agent role that runs it, e.g. coder, reviewer, merger, or a custom ' +
    'role; the least busy agent of that role in the project runs it) or kind: human for a person\'s step, repository? ' +
    '(none|reads_worktree|writes_worktree|merges_branch), passWhen?, instructions?, output?, proof?, on?: { pass?, fail?, timeout? }, ' +
    'maxIterations? (1-10, this step\'s own rounds), terminal?, backend?, model?, fallbackBackend?, fallbackModel? }. ' +
    'After every other step, once each and in this order, the job steps open_pr (role merge, scope job, createdBy pilot), ' +
    'then wait_checks, wait_remote_review, wait_remote_merge (scope job, no role, onFail?: ask|repair on the first two); ' +
    'a pipeline with open_pr lands its job through a pull request; proof [{ id: "approved_by_human" }] on open_pr makes a person approve before anything is pushed. ' +
    'A part step may name a step template instead of writing its fields: template: "<id>@<version>" or a ' +
    'template id (its latest version, then pinned; kanban_step_list); it may still set its own instructions and models, ' +
    'and add output fields and proofs. ' +
    'Start from kanban_pipeline_get on a built-in to see a complete example.',
  items: { type: 'object' },
};

export const tools = [
  {
    name: 'kanban_get',
    title: 'Read a Kanban task',
    description: 'Reads one task with all its fields, its attached files included (id, name, size, type; CLI `timon task get`). ' +
      'A running task whose mission waits on an Allow / Deny card or a question carries `pending_permission` (tool, since, time left). ' +
      'A ready PENDING task the dispatcher holds (machine load, mission or parallel cap, disk) carries `dispatch_wait` (code, reason, since).',
    inputSchema: { type: 'object', properties: { id: id('Task') }, required: ['id'] },
  },
  {
    name: 'kanban_attach_series',
    title: 'Attach a task chain to a series',
    description:
      'Attaches a task and its whole chain (the root it comes from, its reviews, merge, doc and repair iterations) ' +
      'to a series and its current pilot (CLI `timon task attach`). For a chain created outside a mission ' +
      '(a `curl`, the board): without a series its returns reach no pilot and its reviews ignore the series roles. ' +
      'A task created with `kanban_add` or `timon task create` from inside a mission already belongs to its series.',
    inputSchema: {
      type: 'object',
      properties: {
        id: id('Task (any task of the chain)'),
        series_id: { type: 'string', description: 'Series id, or the id of the mission piloting it; defaults to THIS mission (`current`).' },
      },
      required: ['id'],
    },
  },
  {
    name: 'kanban_retry',
    title: 'Retry a blocked task now',
    description:
      'Puts a BLOCKED task back to PENDING at once (CLI `timon task retry`), clearing a usage-limit wait, so it runs now ' +
      'instead of when the quota reopens. Optionally on another agent, or on another backend AND model (pass both, ' +
      'from backends_list). Its chain (iteration, review root, series, worktree) is kept. Refused (409) on a task that is not BLOCKED.',
    inputSchema: {
      type: 'object',
      properties: {
        id: id('Task'),
        agent_name: { type: 'string', description: 'Run it on this agent instead.' },
        backend_override: { type: 'string', description: 'Backend id from backends_list; needs model_override.' },
        model_override: { type: 'string', description: 'Model of that backend; needs backend_override.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'series_fallback_clear',
    title: 'Clear a series fallback',
    description: 'Removes the fallback rule of one scope for a series (CLI `timon series fallback clear`).',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string', description: 'orchestrator, code, review, merge, doc, chore or *.' }, group, series_id },
      required: ['scope'],
    },
  },
  {
    name: 'series_role_clear',
    title: 'Clear a series role choice',
    description: 'Removes the role choice of one scope for a series, so project roles apply again (CLI `timon series role clear`).',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string', description: 'code, review, merge, research, doc or chore.' }, group, series_id },
      required: ['scope'],
    },
  },
  {
    name: 'worktree_info',
    title: 'Read a task worktree',
    description: 'Shows the worktree, branch, base branch and merged sha of a code task (CLI `timon worktree info`).',
    inputSchema: { type: 'object', properties: { task_id: id('Task') }, required: ['task_id'] },
  },
  {
    name: 'worktree_create',
    title: 'Create a task worktree',
    description: 'Force-creates the git worktree of a task (the dispatcher already does it for `code` tasks). CLI `timon worktree create`.',
    inputSchema: {
      type: 'object',
      properties: { task_id: id('Task'), base: { type: 'string', description: 'Base branch of the worktree.' } },
      required: ['task_id'],
    },
  },
  {
    name: 'worktree_dispose',
    title: 'Dispose of a task worktree',
    description:
      'Unmounts a task\'s worktree and deletes its local branch (CLI `timon worktree dispose`). ' +
      'Only for a DONE task whose worktree is clean and whose HEAD is merged: anything else is refused and kept.',
    inputSchema: {
      type: 'object',
      properties: { task_id: id('Task'), force: { type: 'boolean', description: 'Ignored, kept for older callers: a removal is never forced.' } },
      required: ['task_id'],
    },
  },
  {
    name: 'pr_open',
    title: 'Open a job\'s pull request',
    description:
      'Opens the pull request of a Kanban job whose project lands through pull requests (CLI `timon pr open`). ' +
      'The daemon checks first, and pushes nothing if one check fails: gh signs in as the project\'s account, the remote ' +
      'pushes to the expected URL, every commit has the repository\'s identity, no task id or TODO number in a commit ' +
      'message, the title or the body, no ignored file (docs/) in the diff, the repository\'s public tree check passes, ' +
      'and a branch already pushed only moves forward (never forced). Then it pushes the integration branch and opens ' +
      'the pull request. A sec/ branch (embargo) is always refused. Title and body in English, without attribution. ' +
      'Needs projects:manage.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'A task of the job, or its series id.' },
        title: { type: 'string', description: 'Title of the pull request.' },
        body: { type: 'string', description: 'Description of the pull request (markdown).' },
      },
      required: ['id', 'title'],
    },
  },
  {
    name: 'pr_land',
    title: 'Land a job kept on its branch',
    description:
      'Lands a Kanban job whose plan kept its work on its branch (CLI `timon pr land`). In a project that merges ' +
      'locally, the daemon merges the branch into the local target: a fast-forward, else a merge commit written by git ' +
      'without a working tree; a conflict is refused with its files, never resolved; when the target is checked out, ' +
      'its working directory must be clean. In a project that lands through pull requests, it opens the job\'s pull ' +
      'request with the checks of `pr_open` (a title is then required); when its previous pull request was closed ' +
      'without a merge, it opens a new one. On a job whose pull request is already open and whose branch holds commits it ' +
      'lacks, it pushes the branch forward to that pull request instead (never forced, same checks, no title needed). ' +
      'The job\'s ideas close and its doc task is ' +
      'created once the branch is in the target. Refused while a task of the job still waits or runs. A second call ' +
      'answers that the job already landed. Needs projects:manage.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The job\'s id (Jobs widget, `/api/kanban/landings`), or its series id when it has one job.' },
        title: { type: 'string', description: 'Pull request projects: title of the pull request.' },
        body: { type: 'string', description: 'Pull request projects: description (markdown).' },
      },
      required: ['id'],
    },
  },
  {
    name: 'pr_reconcile',
    title: 'Reconcile a job\'s pull request',
    description:
      'Reconciles a Kanban job in `pr` integration mode with a pull request opened or merged directly on the forge ' +
      '(CLI `timon pr reconcile`). The daemon never accepts a caller-supplied URL: it checks the project\'s configured ' +
      'account and remote URL, queries the forge for a pull request matching the job\'s integration branch, target ' +
      'branch, repository, creation window and commit lineage, then moves an open match to `open` (so the poller tracks ' +
      'it and the `landing: pr` merge task can close as DONE) or a merged match to `merged` (closing linked ideas and ' +
      'queuing documentation). Refused fail-closed with 409 when nothing matches. Needs projects:manage.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'A task of the job, its series id, or its job id (`/api/kanban/landings`).' },
      },
      required: ['id'],
    },
  },
  {
    name: 'pr_branch',
    title: 'Prepare a sequential job\'s branch',
    description:
      'For a job coded in a mission (`kanban_plan` modes sequential-here / sequential-new-mission) whose project lands ' +
      'through pull requests (CLI `timon pr branch`): the daemon cuts the job\'s integration branch from the remote\'s ' +
      'target (never from the local one, never checked out), records it for the series, and returns a worktree of your ' +
      'own, detached on its tip. Code and commit only there, then move the branch by reference. Run the command ' +
      '`kanban_plan` gave, with its branch name. Needs kanban:write.',
    inputSchema: {
      type: 'object',
      properties: {
        branch: { type: 'string', description: 'The integration branch the plan named (`feat/<topic>`).' },
        series_id: { type: 'string', description: 'Series id, or the id of the mission piloting it; defaults to THIS mission (`current`).' },
      },
      required: ['branch'],
    },
  },
  { name: 'pipeline_list', title: 'List pipelines', description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). Lists the multi-agent pipeline templates (CLI `timon pipeline list`).', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'pipeline_get',
    title: 'Read a pipeline',
    description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). Reads one pipeline template (CLI `timon pipeline get`).',
    inputSchema: { type: 'object', properties: { id: id('Pipeline') }, required: ['id'] },
  },
  {
    name: 'pipeline_create',
    title: 'Create a pipeline',
    description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). Creates a pipeline template (CLI `timon pipeline create`). `definition` is `{ steps: [...] }`.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        definition: { type: 'object', description: 'The pipeline definition: { steps: [...] }.' },
      },
      required: ['name', 'definition'],
    },
  },
  {
    name: 'pipeline_run',
    title: 'Run a pipeline',
    description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). Runs a pipeline; it produces Kanban tasks (CLI `timon pipeline run`). Follow it with pipeline_run_status.',
    inputSchema: {
      type: 'object',
      properties: { id: id('Pipeline'), input: { type: 'object', description: 'Input of the run.' } },
      required: ['id'],
    },
  },
  {
    name: 'pipeline_run_status',
    title: 'Read a pipeline run',
    description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). State of a pipeline run (CLI `timon pipeline run-status`).',
    inputSchema: { type: 'object', properties: { run_id: id('Run') }, required: ['run_id'] },
  },
  {
    name: 'pipeline_delete',
    title: 'Delete a pipeline',
    description: 'Deprecated: use kanban_pipeline_* / timon task pipeline (Kanban pipelines replace these templates). Deletes a pipeline template (CLI `timon pipeline delete`).',
    inputSchema: { type: 'object', properties: { id: id('Pipeline') }, required: ['id'] },
  },
  {
    name: 'kanban_pipeline_list',
    title: 'List Kanban pipelines',
    description: 'Lists the Kanban pipelines: what follows a task on its own (review, merge, doc). The built-ins ' +
      '(full, code-self, code-group) come first, read-only, then the pipelines of your account (CLI `timon task pipeline list`). ' +
      'Not the workflow templates of pipeline_list. Needs kanban:read.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kanban_pipeline_get',
    title: 'Read a Kanban pipeline',
    description: 'Reads one Kanban pipeline with its steps (CLI `timon task pipeline get`). With `project`: also that project\'s adjustment ' +
      'of the steps (`adjustment`, with `issues` when the pipeline no longer fits it) and the definition its chains start from there ' +
      '(`effective`, null while the adjustment does not fit). Read-only: a person adjusts a pipeline in the project\'s settings. Needs kanban:read.',
    inputSchema: {
      type: 'object',
      properties: {
        id: id('Kanban pipeline'),
        project: { type: 'string', description: 'A project slug: read the pipeline as that project adjusted it.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'kanban_step_list',
    title: 'List step templates',
    description: 'Lists the step library: reusable step templates a Kanban pipeline step can name (template: "<id>@<version>"). ' +
      'The built-ins (code, review, merge, doc) come first, read-only, then the latest version of each template of your account ' +
      '(CLI `timon task step list`). Needs kanban:read.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kanban_step_get',
    title: 'Read a step template',
    description: 'Reads one step template, its latest version or the one given (CLI `timon task step get`). Needs kanban:read.',
    inputSchema: {
      type: 'object',
      properties: { id: id('Step template'), version: { type: 'integer', minimum: 1, description: 'A version to read instead of the latest.' } },
      required: ['id'],
    },
  },
  {
    name: 'kanban_pipeline_propose',
    title: 'Propose a Kanban pipeline',
    description: 'Proposes a new Kanban pipeline, or a change of one of the account\'s pipelines from a given version, to the user ' +
      '(CLI `timon task pipeline propose`). An agent never writes a pipeline: this checks the definition as a save would ' +
      '(a refusal names the faulty step and field) and shows a card in THIS conversation with the steps, their arrows and ' +
      'visit budgets, runners, models and remote writes; nothing is stored until the user clicks Create (or Apply). ' +
      'The card expires after 7 days. Their decision comes back to you as a message, and kanban_proposal_get reads it; ' +
      `never propose the same thing twice. ${KANBAN_PIPELINE_STEPS} Only inside a mission.`,
    inputSchema: {
      type: 'object',
      properties: {
        pipeline_id: { type: 'string', description: 'The pipeline to change (kanban_pipeline_list); omitted = a new pipeline.' },
        version: { type: 'integer', minimum: 1, description: 'With pipeline_id: the version your change starts from (kanban_pipeline_get). A newer stored one makes the user\'s click fail.' },
        id: { type: 'string', description: 'A new pipeline\'s id (lowercase letters, digits, "-" or "_"); derived from the name when omitted.' },
        name: { type: 'string', description: 'Name shown to people. Required for a new pipeline.' },
        steps: {
          ...KANBAN_PIPELINE_STEPS_SCHEMA,
          type: ['array', 'object'],
          description: `${KANBAN_PIPELINE_STEPS_SCHEMA.description} To also set how the work lands, send { steps?, landing } instead: ` +
            'landing { branch: job|target, finish?: merge|keep } (job: one branch for the job, merged or kept at the end; ' +
            'target: each task lands on the project\'s target); null removes it, omitted the project decides.',
        },
        rationale: { type: 'string', description: 'Why, in a sentence or two, shown on the card (500 characters at most).' },
      },
      required: ['rationale'],
      additionalProperties: false,
    },
  },
  {
    name: 'kanban_step_propose',
    title: 'Propose a step template',
    description: 'Proposes a new step template, or a change of one of the account\'s templates from a given version, to the user ' +
      '(CLI `timon task step propose`). An agent never writes a template: this checks it as a save would (a refusal names ' +
      'the faulty field) and shows a card in THIS conversation; nothing is stored until the user clicks Create (or Apply). ' +
      'The card expires after 7 days; the decision comes back as a message, and kanban_proposal_get reads it. Only inside a mission.',
    inputSchema: {
      type: 'object',
      properties: {
        template_id: { type: 'string', description: 'The template to change (kanban_step_list); omitted = a new template.' },
        version: { type: 'integer', minimum: 1, description: 'With template_id: the version your change starts from (kanban_step_get).' },
        template: {
          type: 'object',
          description: 'The template\'s fields, as kanban_step_get returns them: name (required for a new one), optional id, icon, ' +
            'description, executor (agent or human), agentType, repository, passWhen, instructions, models, output, proof. ' +
            'For a change, only the fields that change. The daemon checks them as a save would.',
        },
        reset: { type: 'array', items: { type: 'string' }, description: 'With template_id: fields put back to their default.' },
        rationale: { type: 'string', description: 'Why, in a sentence or two, shown on the card (500 characters at most).' },
      },
      required: ['rationale'],
      additionalProperties: false,
    },
  },
  {
    name: 'kanban_proposal_get',
    title: 'Read a Kanban proposal',
    description: 'Reads the outcome of a Kanban pipeline or step proposal of this mission (CLI `timon task proposal get`): ' +
      'pending, accepted (with the id and version stored), dismissed or expired.',
    inputSchema: { type: 'object', properties: { id: id('Proposal') }, required: ['id'] },
  },
  { name: 'routine_list', title: 'List routines', description: 'Lists the routines: a cron expression that creates a Kanban task on each tick (CLI `timon routine list`).', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'routine_create',
    title: 'Create a routine',
    description: 'Creates a routine (CLI `timon routine create`): each due tick creates a Kanban task for `agent_name`. ' +
      'Created by you, it is SAVED SWITCHED OFF (`needs_activation`): it runs only once the user switches it on in the Triggers page — tell them. ' +
      'You cannot switch a routine on, and changing what an enabled one does switches it off. Exception: in a mission running in ' +
      'bypassPermissions, it is saved as asked (on by default, `created_unattended`), you may switch it on with `routine_update`, ' +
      'and changing it leaves it on — tell the user what you set up.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        agent_name: { type: 'string' },
        cron: { type: 'string', description: 'Cron expression.' },
        prompt: { type: 'string', description: 'Brief of the task created at each tick.' },
        task_type: { type: 'string', enum: TASK_TYPES },
        project: { type: 'string', description: 'Project slug.' },
        enabled: { type: 'boolean', description: 'Default true; ignored from an agent (saved switched off), except in a mission running in bypassPermissions, where it is saved as asked.' },
        ...ROUTINE_STRICT,
        ...ROUTINE_EXTRAS,
      },
      required: ['name', 'agent_name', 'cron', 'prompt'],
    },
  },
  {
    name: 'routine_update',
    title: 'Edit a routine',
    description: 'Edits a routine (CLI `timon routine update`); pass only what changes. `project: null` detaches it. ' +
      'From you, switching a routine on is refused and changing what an enabled one does switches it off (`needs_activation`), ' +
      'except in a mission running in bypassPermissions: you may switch it on, and changing it leaves it on.',
    inputSchema: {
      type: 'object',
      properties: {
        id: id('Routine'),
        name: { type: 'string' },
        agent_name: { type: 'string' },
        cron: { type: 'string' },
        prompt: { type: 'string' },
        task_type: { type: 'string', enum: TASK_TYPES },
        project: { type: ['string', 'null'] },
        enabled: { type: 'boolean' },
        ...ROUTINE_STRICT,
        ...ROUTINE_EXTRAS,
      },
      required: ['id'],
    },
  },
  {
    name: 'routine_delete',
    title: 'Delete a routine',
    description: 'Deletes a routine (CLI `timon routine delete`).',
    inputSchema: { type: 'object', properties: { id: id('Routine') }, required: ['id'] },
  },
];

export const handlers = {
  async kanban_get(args, { call }) {
    return (await call('GET', `/api/tasks/${enc(args.id)}`)).task;
  },
  async kanban_attach_series(args, { call }) {
    return await call('POST', `/api/tasks/${enc(args.id)}/attach-series`, { series: args.series_id ?? 'current' });
  },
  async kanban_retry(args, { call }) {
    const { id: taskId, ...body } = args;
    return (await call('POST', `/api/tasks/${enc(taskId)}/retry`, body)).task;
  },
  async series_fallback_clear(args, { call }) {
    const query = args.group ? `?group=${enc(args.group)}` : '';
    return await call('DELETE', `/api/series/${enc(args.series_id ?? 'current')}/fallbacks/${enc(args.scope)}${query}`);
  },
  async series_role_clear(args, { call }) {
    const query = args.group ? `?group=${enc(args.group)}` : '';
    return await call('DELETE', `/api/series/${enc(args.series_id ?? 'current')}/roles/${enc(args.scope)}${query}`);
  },
  async worktree_info(args, { call }) {
    const t = (await call('GET', `/api/tasks/${enc(args.task_id)}`)).task;
    if (!t) throw new Error('task not found');
    return {
      task_id: t.id, worktree_path: t.worktree_path, branch_name: t.branch_name,
      base_branch: t.base_branch, merged_commit_sha: t.merged_commit_sha,
    };
  },
  async worktree_create(args, { call }) {
    const r = await call('POST', `/api/tasks/${enc(args.task_id)}/worktree`, args.base ? { base: args.base } : {});
    return r.worktree;
  },
  async pr_open(args, { call }) {
    const payload = { title: args.title, body: args.body ?? '' };
    // The id names a task of the job or its series: the series is asked only
    // when the task route says no task has it (never after any other refusal,
    // which would run the checks and the push a second time).
    try {
      return await call('POST', `/api/tasks/${enc(args.id)}/pull-request`, payload);
    } catch (err) {
      if (!/ → 404 .*\[pr_target_not_found\]/.test(String(err?.message))) throw err;
      return await call('POST', `/api/series/${enc(args.id)}/pull-request`, payload);
    }
  },
  async pr_land(args, { call }) {
    const payload = {};
    if (args.title !== undefined) payload.title = args.title;
    if (args.body !== undefined) payload.body = args.body;
    return await call('POST', `/api/kanban/landings/${enc(args.id)}/land`, payload);
  },
  async pr_reconcile(args, { call }) {
    try {
      return await call('POST', `/api/tasks/${enc(args.id)}/pull-request/reconcile`, {});
    } catch (err) {
      if (!/ → 404 .*\[pr_target_not_found\]/.test(String(err?.message))) throw err;
    }
    try {
      return await call('POST', `/api/series/${enc(args.id)}/pull-request/reconcile`, {});
    } catch (err) {
      if (!/ → 404 .*\[pr_target_not_found\]/.test(String(err?.message))) throw err;
    }
    return await call('POST', `/api/kanban/landings/${enc(args.id)}/reconcile`, {});
  },
  async pr_branch(args, { call }) {
    return await call('POST', `/api/series/${enc(args.series_id ?? 'current')}/integration-branch`, { branch: args.branch });
  },
  async worktree_dispose(args, { call }) {
    const r = await call('DELETE', `/api/tasks/${enc(args.task_id)}/worktree${args.force ? '?force=1' : ''}`);
    return { task_id: args.task_id, disposed: Boolean(r.disposed) };
  },
  async pipeline_list(_args, { call }) {
    return (await call('GET', '/api/pipelines')).pipelines ?? [];
  },
  async pipeline_get(args, { call }) {
    return (await call('GET', `/api/pipelines/${enc(args.id)}`)).pipeline;
  },
  async pipeline_create(args, { call }) {
    const body = { name: args.name, definition: args.definition };
    if (args.description !== undefined) body.description = args.description;
    return (await call('POST', '/api/pipelines', body)).pipeline;
  },
  async pipeline_run(args, { call }) {
    return await call('POST', `/api/pipelines/${enc(args.id)}/run`, { input: args.input ?? {} });
  },
  async pipeline_run_status(args, { call }) {
    return await call('GET', `/api/pipelines/runs/${enc(args.run_id)}`);
  },
  async pipeline_delete(args, { call }) {
    await call('DELETE', `/api/pipelines/${enc(args.id)}`);
    return { id: args.id, deleted: true };
  },
  async kanban_pipeline_list(_args, { call }) {
    return (await call('GET', '/api/kanban/pipelines')).pipelines ?? [];
  },
  async kanban_pipeline_get(args, { call }) {
    if (args.project) {
      const j = await call('GET', `/api/kanban/pipelines/${enc(args.id)}?project=${enc(args.project)}`);
      return { ...j.pipeline, adjustment: j.adjustment ?? null, effective: j.effective ?? null };
    }
    return (await call('GET', `/api/kanban/pipelines/${enc(args.id)}`)).pipeline;
  },
  async kanban_step_list(_args, { call }) {
    return (await call('GET', '/api/kanban/steps')).templates ?? [];
  },
  async kanban_step_get(args, { call }) {
    const query = args.version !== undefined ? `?version=${enc(args.version)}` : '';
    return (await call('GET', `/api/kanban/steps/${enc(args.id)}${query}`)).template;
  },
  async kanban_pipeline_propose(args, { call, env }) {
    if (!env.missionId) throw new Error('kanban_pipeline_propose only works inside a mission (TIMON_MISSION_ID is not set)');
    const body = {};
    for (const key of ['pipeline_id', 'version', 'id', 'name', 'steps', 'rationale']) if (args[key] !== undefined) body[key] = args[key];
    // `steps` may also be { steps, landing }: the landing rides on it rather
    // than on a parameter of its own, which the catalogue has no room for.
    const s = body.steps;
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      if (s.steps !== undefined) body.steps = s.steps;
      else delete body.steps;
      if (s.landing !== undefined) body.landing = s.landing;
    }
    const r = await call('POST', '/api/kanban/pipeline-proposals', body);
    return { id: r.id, status: r.status, expires_at: r.expires_at, message: r.message };
  },
  async kanban_step_propose(args, { call, env }) {
    if (!env.missionId) throw new Error('kanban_step_propose only works inside a mission (TIMON_MISSION_ID is not set)');
    // The template's fields go through as given: the daemon checks them as a save would.
    const fields = args.template && typeof args.template === 'object' && !Array.isArray(args.template) ? args.template : {};
    const body = { ...fields };
    for (const key of ['template_id', 'version', 'reset', 'rationale']) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    const r = await call('POST', '/api/kanban/step-proposals', body);
    return { id: r.id, status: r.status, expires_at: r.expires_at, message: r.message };
  },
  async kanban_proposal_get(args, { call }) {
    return (await call('GET', `/api/kanban/proposals/${enc(args.id)}`)).proposal;
  },
  async routine_list(_args, { call }) {
    return (await call('GET', '/api/routines')).routines ?? [];
  },
  async routine_create(args, { call }) {
    const body = {
      name: args.name, agent_name: args.agent_name, prompt: args.prompt, cron_expr: args.cron,
      enabled: args.enabled !== false,
    };
    if (args.task_type !== undefined) body.task_type = args.task_type;
    if (args.project !== undefined) body.project = args.project;
    if (args.strict_agent !== undefined) body.strict_agent = args.strict_agent;
    for (const key of ROUTINE_EXTRA_KEYS) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    const created = await call('POST', '/api/routines', body);
    // The agent must read that its routine waits for the user, or that it runs
    // without anyone having switched it on (bypassPermissions).
    if (created.needs_activation) return { ...created.routine, needs_activation: true, message: created.message };
    if (created.created_unattended) return { ...created.routine, created_unattended: true, message: created.message };
    return created.routine;
  },
  async routine_update(args, { call }) {
    const fields = {};
    for (const [from, to] of [['name', 'name'], ['agent_name', 'agent_name'], ['cron', 'cron_expr'], ['prompt', 'prompt'],
      ['task_type', 'task_type'], ['project', 'project'], ['enabled', 'enabled'], ['strict_agent', 'strict_agent'],
      ...ROUTINE_EXTRA_KEYS.map((key) => [key, key])]) {
      if (args[from] !== undefined) fields[to] = args[from];
    }
    const updated = await call('PUT', `/api/routines/${enc(args.id)}`, fields);
    return updated.needs_activation ? { ...updated.routine, needs_activation: true, message: updated.message } : updated.routine;
  },
  async routine_delete(args, { call }) {
    await call('DELETE', `/api/routines/${enc(args.id)}`);
    return { id: args.id, deleted: true };
  },
};
