/**
 * The compact catalogue of Timon's own MCP servers (`timon`, `timon_ask`, `timon-browser`, `chrome`).
 *
 * Some CLIs declare only a byte budget of MCP tool schemas to their model. Antigravity's `agy` 1.5.25 declares
 * about 57 KB of serialised tools (name, description, input schema) for all servers together, smallest first,
 * and declares no dispatcher for the rest when the servers come through ACP `session/new`: a tool past the
 * budget cannot be called at all. The normal catalogue weighs about 160 KB. Such a CLI's provider asks for the
 * compact one (`ProviderMcpOptions.compactCatalog`), and the daemon starts these servers with
 * `TIMON_MCP_COMPACT=1`.
 *
 * In it every tool is still listed, under its own name (the per-tool permission rules keep working), with a
 * short description and a pared-down schema: types, enums, required fields and nesting stay; descriptions of
 * parameters, bounds, patterns, defaults and `additionalProperties` go. The `timon` server, which has
 * `tool_help`, goes one step further: a parameter keeps its name and type, and what an object or a list of
 * objects holds is read with `tool_help` (`shallow`). A schema without its descriptions alone
 * already weighs about 44 KB for the four servers, so the descriptions get what is left. What a tool does does
 * not change, and the daemon still validates every argument. The full manual stays in the normal catalogue,
 * which `tool_help` reads back for one tool of the `timon` server.
 */

/** The variable the daemon sets on each of its own servers (`providerMcpPlan`). */
export const COMPACT_ENV = 'TIMON_MCP_COMPACT';

/** Whether this server process serves the compact catalogue. */
export function compactRequested(env = process.env) {
  return env[COMPACT_ENV] === '1';
}

/**
 * A schema reduced to what a model needs to build a valid call. A union (`anyOf`, `oneOf`) becomes the union of
 * its branch types: its branches only differ by an enum or a pattern, which the daemon checks.
 */
export function compactSchema(schema, { shallow = false, depth = 0 } = {}) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const branches = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(branches)) {
    const types = [...new Set(branches.flatMap((branch) => [branch?.type].flat()).filter((type) => typeof type === 'string'))];
    return types.length ? { type: types.length === 1 ? types[0] : types } : {};
  }
  const out = {};
  if ('type' in schema) out.type = schema.type;
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  // A shallow schema stops at the tool's own parameters: the fields of an object parameter, and of the
  // objects a list holds, are the manual's (`tool_help`). A list still says what it is a list of.
  const inner = { shallow, depth: depth + 1 };
  // `properties: {}` says nothing a bare `type: object` does not: a tool with no argument drops it.
  if (!(shallow && depth > 0) && schema.properties && typeof schema.properties === 'object' && Object.keys(schema.properties).length) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, compactSchema(value, inner)]));
    if (Array.isArray(schema.required) && schema.required.length) out.required = schema.required;
  }
  if (schema.items) out.items = compactSchema(schema.items, inner);
  return out;
}

/** The first sentence of a normal description: the fallback of a tool its server's table forgot. */
function firstSentence(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  return sentence.length > 100 ? `${sentence.slice(0, 99)}…` : sentence;
}

/**
 * One tool in its compact form. `entry` is its line of the server's table: the short description, or
 * `{ d, p }` with the descriptions of the few top-level parameters a model cannot guess.
 */
export function compactTool(tool, entry, { shallow = false } = {}) {
  const short = typeof entry === 'string' ? { d: entry } : entry ?? { d: firstSentence(tool.description) };
  const inputSchema = compactSchema(tool.inputSchema ?? { type: 'object', properties: {} }, { shallow });
  for (const [key, text] of Object.entries(short.p ?? {})) {
    if (inputSchema.properties?.[key]) inputSchema.properties[key] = { ...inputSchema.properties[key], description: text };
  }
  return { name: tool.name, ...(tool.title ? { title: tool.title } : {}), description: short.d, inputSchema };
}

/**
 * A server's whole list in its compact form, in the same order. `shallow` is for a server that also lists
 * `tool_help`: only there can a model read back what a shallow schema leaves out.
 */
export function compactTools(tools, table, { shallow = false } = {}) {
  return tools.map((tool) => compactTool(tool, Object.hasOwn(table, tool.name) ? table[tool.name] : undefined, { shallow }));
}

/** Only in the compact catalogue of the `timon` server: the normal definition of one of its tools. */
export const TOOL_HELP = {
  name: 'tool_help',
  title: 'Read a tool\'s full help',
  description: 'Read schema/examples before filling an object or list',
  inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
};

/** The answer of `tool_help`, read in the normal catalogue `tools`. */
export function toolHelp(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}. The tools are those listed by this server.`);
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
}

/**
 * The `timon` server's short descriptions. A tool added to the catalogue gets its line here; the budget test
 * (`mcp-compact-catalog.test.ts`) fails on a missing line or on a catalogue past the budget.
 */
export const TIMON_COMPACT = {
  agent_list: 'Exact names/roles',
  kanban_add: 'Add a Kanban task. Omit backend/model',
  kanban_update: 'Patch task',
  kanban_mark_as_done: {
    d: 'Done (own task, no id)',
    p: { comment: 'What was done, for the orchestrator.', summary: '1-2 sentences for user' },
  },
  kanban_mark_as_failed: { d: 'Block own task', p: { reason: 'Exact reason' } },
  kanban_list: 'Task summaries',
  kanban_pipeline_list: 'Kanban pipelines',
  kanban_pipeline_get: 'Definition',
  kanban_step_list: 'Step templates',
  kanban_step_get: 'Read template',
  kanban_pipeline_propose: 'Propose to user',
  kanban_step_propose: 'Propose to user',
  kanban_proposal_get: 'Proposal outcome',
  kanban_delete: 'Delete task',
  series_fallback_set: 'Set fallback backend',
  series_role_set: 'Backend/model by type',
  series_role_list: 'Role choices',
  series_fallback_list: 'Fallback plan',
  agent_send_message: 'Message by agent_list name',
  agent_recv_messages: 'Read inbox',
  agent_pick_message: 'Mark picked',
  project_todo_list: 'TO DO ideas',
  project_todo_add: 'Park TO DO idea, no run',
  project_todo_update: 'Edit TO DO idea',
  project_todo_promote: 'TO DO to task',
  project_todo_attachments_list: 'TO DO files',
  project_todo_attachments_add: 'Attach TO DO file',
  project_todo_attachments_remove: 'Detach TO DO file',
  project_todo_delete: 'Delete TO DO idea',
  trigger_create: 'Cron/webhook/event',
  trigger_list: 'Triggers',
  trigger_test: 'Dry run',
  trigger_remove: 'Delete trigger',
  memory_rule_add: 'One-sentence rule',
  memory_rule_list: 'Memory rules',
  docs_search: 'Local Timon docs',
  docs_read: 'Timon doc page',
  mission_search: 'Past missions',
  trace_get: 'Read trace',
  workflow_list: 'Workflows',
  workflow_status: 'Run status',
  workflow_run: 'Execute',
  workflow_get: 'Definition',
  workflow_node_types: 'Node types',
  workflow_propose: 'Propose workflow',
  workflow_node_done: 'Finish node',
  mission_message_get: 'Full text',
  chat_show_media: 'Show image/video',
  chat_post_message: 'Post Markdown',
  terminal_propose: 'Ask user to run ONE command you cannot',
  mission_spawn: 'Delegate',
  subagent_run: 'CLI subscription, no tools. Untrusted output',
  agent_create: 'Create/replace',
  agent_set_avatar: 'Set picture',
  project_create: 'Register project',
  project_update: 'Edit project',
  project_demo_create: 'Create demo',
  workspace_list: 'Workspaces',
  timon_http_call: 'HTTP with vault secret. Files: see tool_help',
  secret_create: 'Store secret',
  secret_list: 'Secret names only',
  secret_request: 'Ask via masked card',
  agent_update: 'Patch agent',
  agent_set_look: 'Style mascot',
  agent_delete: 'Delete agent',
  agent_trash_list: 'Deleted agents',
  agent_trash_restore: 'Restore agent',
  agent_rename: 'Rename agent',
  agent_set_scope: 'Memory scope',
  agent_doc_list: 'Identity docs',
  agent_doc_get: 'Read identity doc',
  agent_doc_put: 'Write identity doc',
  agent_doc_rm: 'Delete identity doc',
  agent_extra_dirs: 'Extra folders',
  backends_list: 'Backends/models',
  skill_list: 'Skills',
  skill_get: 'Read skill',
  skill_attachment_list: 'Attachments',
  skill_attach: 'Attach skill',
  skill_detach: 'Detach skill',
  skill_resolve: 'Agent skills',
  skill_reads: 'Reads by agent',
  skill_put: 'Write skill',
  skill_rm: 'Delete skill',
  mcp_server_list: 'MCP servers',
  mcp_server_get: 'Read server',
  mcp_server_put: 'Declare server',
  mcp_server_rm: 'Delete server',
  mcp_account_connectors: 'Account connectors',
  mission_send: 'Follow up',
  mission_steer: 'Redirect live turn',
  mission_status: 'Read mission',
  mission_wait: 'Await turn',
  mission_kill: 'Stop mission',
  stop_scope: 'Stop agent/project',
  mission_permission_mode_get: 'Read mode',
  mission_permission_mode_set: 'Set mode',
  mission_summarize: 'Summarise',
  mission_fork: 'Continue on another agent',
  mission_egress: 'Outbound connections',
  mission_reindex: 'Rebuild index',
  trace_backfill: 'Backfill spans',
  kanban_get: 'Read task',
  kanban_attach_series: 'Link to series',
  kanban_retry: 'Retry blocked task now',
  series_fallback_clear: 'Clear fallback',
  series_role_clear: 'Clear role',
  worktree_info: 'Task worktree',
  worktree_create: 'New worktree',
  worktree_dispose: 'Remove worktree',
  pr_open: 'Open job PR',
  pr_land: 'Land held branch',
  pr_reconcile: 'Sync PR from forge',
  pr_branch: 'Job branch/worktree',
  pipeline_list: 'Pipelines',
  pipeline_get: 'Definition',
  pipeline_create: 'New pipeline',
  pipeline_run: 'Execute',
  pipeline_run_status: 'Run status',
  pipeline_delete: 'Delete pipeline',
  routine_list: 'Routines',
  routine_create: 'Add routine',
  routine_update: 'Edit routine',
  routine_delete: 'Delete routine',
  project_list: 'Projects',
  project_roles: 'Project roles',
  project_set_role: 'Assign role',
  project_integration_get: 'Landing policy',
  project_integration_set: 'Set landing policy',
  memory_rule_rm: 'Delete rule',
  memory_search: 'Find memories',
  memory_overview: 'Counters',
  memory_show: 'Read files',
  notify: 'Report/alert user',
  agent_reply: 'Inbox reply',
  browser_recording_get: 'Recording',
  browser_annotations_get: 'Annotations',
  browser_annotations_resolve: 'Close annotation',
  plugin_list: 'Plugins',
  plugin_set_enabled: 'Enable/disable',
  marketplace_search: 'Search plugin catalog',
  marketplace_get: 'Read catalog plugin',
  doctor: 'Diagnostics',
  health: 'Resources',
  backup_status: 'Backup state',
  backup_enable: 'Enable backups',
  widgets_get: 'View widgets',
  widgets_propose: 'Propose layout',
  widgets_preset_save: 'Save preset',
  computer_use_propose: 'Request control',
  islands_get: 'View islands',
  islands_propose: 'Propose layout',
  islands_preset_save: 'Save preset',
  islands_arrangements_list: 'Named layouts',
  islands_arrangement_save: 'Save layout',
  ui_routes: 'App pages',
  ui_navigate: 'Guide user to page',
  nav_get: 'Side menu',
  nav_propose: 'Suggest side menu',
  onboarding_profile_get: 'Read profile',
  onboarding_profile_set: 'Save profile',
  setup_request_avatar: 'Ask for picture',
  setup_set_soul: 'Write SOUL.md',
  setup_recruit_team: 'Add coder/reviewer',
  setup_create_tim: 'Create TIM',
  setup_finish: 'End welcome',
  ui_render: 'HTML chat card',
  ui_document_get: 'ui_render state',
  chrome_tabs: 'Lent this turn only. Else use chrome',
  chrome_tab_act: 'Use lent tab',
};
