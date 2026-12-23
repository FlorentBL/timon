/**
 * The core toolset of the `timon` MCP server, for a model with a small context window.
 *
 * The whole catalogue weighs about 150 KB of tool schemas: past a 32k window on its own. A provider whose model
 * cannot hold it asks for the core toolset (`ProviderMcpOptions.toolset: 'core'`), and the daemon starts this
 * server with `TIMON_MCP_TOOLSET=task` (the mission of a Kanban task) or `chat` (any other). The server then lists:
 *   - `tool_list` and `tool_get`, which find and open the rest;
 *   - the core of that profile, the tools nearly every such mission calls (measured on 30 days of traces);
 *   - the tools the agent's grants name one by one (`allowed_tools`, its skills' `allowed-tools`), open from the
 *     start so that a given agent always starts from the same list.
 * Every tool keeps its real name, so the per-tool permission rules apply unchanged, and the daemon still judges
 * each call. A tool the agent's red list refuses is never listed by `tool_list` and never opened by `tool_get`.
 *
 * The prompt cache holds as long as the list only grows at its end: nothing is ever removed, an opened tool goes
 * after the others, the descriptions are static, and `tool_get` takes several names (or a family) so that one
 * call opens what a step needs. The server announces each opening (`notifications/tools/list_changed`); some
 * CLIs only read the new list at the next turn, which the answer of `tool_get` says.
 *
 * The list outlives the process. The server dies with its CLI (an idle reap, a new process per turn) while the
 * conversation goes on, and its history names the tools `tool_get` opened: each opening hands the whole list to
 * the daemon (`PUT /api/missions/:id/mcp-toolset`), and the next process of the same mission replays it, in the
 * same order, before anything else. A new mission has no list and starts from the core.
 */

/** The variable the daemon sets on the `timon` server (`providerMcpPlan`): `task`, `chat`, or absent. */
export const TOOLSET_ENV = 'TIMON_MCP_TOOLSET';

/** The families a `local` profile lists from the start, comma separated; set by the daemon from the local-LLM settings. */
export const LOCAL_FAMILIES_ENV = 'TIMON_MCP_LOCAL_FAMILIES';

/** The family ids in a comma separated list, unknown ones dropped. */
export function familiesRequested(env = process.env) {
  const known = new Set(FAMILIES.map((family) => family.id));
  return String(env[LOCAL_FAMILIES_ENV] ?? '').split(',').map((item) => item.trim()).filter((item) => known.has(item));
}

/** The profile this server process serves, or null for the whole catalogue. */
export function toolsetRequested(env = process.env) {
  const value = env[TOOLSET_ENV];
  return value === 'task' || value === 'chat' || value === 'local' ? value : null;
}

/** What a Kanban task's mission calls: 94 % of them need nothing else (traces of 30 days, 1,703 missions). */
export const CORE_TASK = Object.freeze([
  'kanban_mark_as_done', 'kanban_mark_as_failed', 'kanban_get',
  'project_todo_list', 'project_todo_add', 'project_todo_update',
  'agent_list', 'agent_send_message', 'notify', 'terminal_propose',
  'chat_post_message', 'chat_show_media', 'memory_rule_add',
  'docs_search', 'docs_read', 'skill_get', 'secret_request',
]);

/** A conversation's: the task core, plus what an orchestrator plans and delegates with. */
export const CORE_CHAT = Object.freeze([
  ...CORE_TASK,
  'kanban_add', 'kanban_update', 'kanban_list', 'kanban_delete', 'kanban_retry',
  'mission_spawn', 'mission_status', 'mission_send', 'mission_wait', 'mission_steer', 'mission_kill', 'mission_search',
  'backends_list', 'series_fallback_set', 'series_fallback_list', 'series_role_set',
  'timon_http_call', 'ui_render', 'memory_rule_rm',
]);

/**
 * A bare agent's (`prompt_mode: 'bare'`), made for a small local model whose every tool schema is prefill time:
 * how to read the documentation, how to report the end of a task and how to reach a person. `tool_list` and
 * `tool_get` open anything else.
 */
export const CORE_LOCAL = Object.freeze([
  'docs_search', 'docs_read', 'kanban_mark_as_done', 'kanban_mark_as_failed', 'notify', 'agent_send_message',
]);

export const CORES = Object.freeze({ task: CORE_TASK, chat: CORE_CHAT, local: CORE_LOCAL });

/**
 * The families `tool_list <family>` and `tool_get family:<family>` name, in the order the catalogue shows them.
 * A tool belongs to the first family that claims it, by prefix or by name; the test keeps every tool in one.
 */
export const FAMILIES = Object.freeze([
  { id: 'kanban', d: 'Kanban tasks, series, worktrees, pull requests', prefixes: ['kanban_', 'series_', 'worktree_', 'pr_'] },
  { id: 'todo', d: 'a project\'s TO DO notebook', prefixes: ['project_todo_'] },
  { id: 'agent', d: 'agents, their docs, their inbox', prefixes: ['agent_'] },
  { id: 'mission', d: 'missions, their traces, tool-free sub-agents', prefixes: ['mission_', 'trace_'], names: ['stop_scope', 'subagent_run'] },
  { id: 'project', d: 'projects and workspaces', prefixes: ['project_'], names: ['workspace_list'] },
  { id: 'memory', d: 'memory rules and search', prefixes: ['memory_'] },
  { id: 'skill', d: 'skills and their attachments', prefixes: ['skill_'] },
  { id: 'mcp', d: 'MCP servers declared to Timon', prefixes: ['mcp_server_'], names: ['mcp_account_connectors'] },
  { id: 'automation', d: 'triggers, routines, pipelines, workflows', prefixes: ['trigger_', 'routine_', 'pipeline_', 'workflow_'] },
  { id: 'ui', d: 'chat cards, pages, widgets, islands, side menu', prefixes: ['ui_', 'islands_', 'widgets_', 'nav_', 'chat_'], names: ['computer_use_propose', 'terminal_propose'] },
  { id: 'browser', d: 'browser recordings, annotations, lent Chrome tabs', prefixes: ['browser_', 'chrome_'] },
  { id: 'secret', d: 'secrets and brokered HTTP calls', prefixes: ['secret_'], names: ['timon_http_call'] },
  { id: 'system', d: 'diagnostics, backups, plugins and their catalog, backends, notifications', prefixes: ['backup_', 'plugin_', 'marketplace_'], names: ['doctor', 'health', 'backends_list', 'notify'] },
  { id: 'setup', d: 'first-run welcome and onboarding', prefixes: ['setup_', 'onboarding_'] },
  { id: 'docs', d: 'Timon\'s own documentation', prefixes: ['docs_'] },
]);

const FAMILY_IDS = FAMILIES.map((family) => family.id);

/** The family of one tool, null for a tool no family claims. */
export function familyOf(name) {
  // Names first: `project_todo_*` must not fall into `project`, nor `terminal_propose` into nothing.
  for (const family of FAMILIES) if (family.names?.includes(name)) return family.id;
  for (const family of FAMILIES) if (family.prefixes.some((prefix) => name.startsWith(prefix))) return family.id;
  return null;
}

/** Where a tool is shown: a tool added without a family still shows, under `system`, until the test asks for one. */
function shownIn(name) {
  return familyOf(name) ?? 'system';
}

export const TOOL_LIST = {
  name: 'tool_list',
  title: 'List Timon tools',
  description: 'Lists Timon\'s own tools by family, one line each, including those not loaded yet: open one with '
    + 'tool_get. Only Timon\'s tools: your CLI\'s own tools (shell, files, web) are not listed here. '
    + `Without keyword: the whole catalogue. Keyword: a family (${FAMILY_IDS.join(', ')}) or any word of a name or line.`,
  inputSchema: { type: 'object', properties: { keyword: { type: 'string', description: 'A family or a word.' } } },
};

export const TOOL_GET = {
  name: 'tool_get',
  title: 'Open Timon tools',
  description: 'Opens Timon tools and returns their full help (description and input schema): then call each one by '
    + 'its name. Pass every tool the step needs at once, or a whole family as `family:<name>`. Also reads the full '
    + 'help of a tool already open.',
  inputSchema: {
    type: 'object',
    properties: {
      names: { type: 'array', items: { type: 'string' }, description: 'Tool names from tool_list, or `family:<name>`.' },
    },
    required: ['names'],
  },
};

/** What `tool_get` says once it opened something: a CLI that reads the new list late is told how to go on. */
export const OPENED_NOTE = 'If your tool list does not show them yet, your CLI loads them at your next turn: end this '
  + 'turn with a short progress note and call them then (or, if you need one now and have a shell, run the `timon` CLI).';

/** A short line per tool: its entry in the compact table, else the first sentence of its description. */
function shortLine(tool, table) {
  const entry = Object.hasOwn(table, tool.name) ? table[tool.name] : undefined;
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry.d === 'string') return entry.d;
  const flat = String(tool.description ?? '').replace(/\s+/g, ' ').trim();
  const end = flat.search(/[.!?](\s|$)/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

/** The names a `tool_get` argument asks for, families expanded, each once, in the order asked. */
function requestedNames(args) {
  const raw = Array.isArray(args?.names) ? args.names : [];
  // `name`: the one argument of the former `tool_help`, still read for a model that remembers it.
  const asked = [...raw, ...(typeof args?.name === 'string' ? [args.name] : [])]
    .filter((value) => typeof value === 'string').map((value) => value.trim()).filter(Boolean);
  if (!asked.length) throw new Error('Pass `names`: one or more tool names from tool_list, or `family:<name>`.');
  return asked;
}

/**
 * One server process's toolset.
 *
 * `readAccess()` resolves `{ granted, denied }` for this mission (`GET /api/missions/:id/tool-rules`) and is read
 * again at each `tool_list` and `tool_get`, so an edit of the agent's rules holds from its next call; it throws
 * when the rules cannot be read, and then nothing opens. `table` holds the short line of each tool
 * (`TIMON_COMPACT`). `listedForm` maps a full definition to the one listed: the compact one when the compact
 * catalogue is asked for too.
 *
 * `readSaved()` resolves the list a previous process of this mission left (`GET /api/missions/:id/mcp-toolset`),
 * null when there is none; `save(names)` hands the list over after each opening. Both may throw: a list that
 * cannot be read starts from the core, a list that cannot be saved still opens the tools in this process.
 */
export function createToolset({
  tools, profile, table, readAccess, listedForm = (tool) => tool,
  readSaved = async () => null, save = async () => {}, families = [],
}) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const core = new Set(CORES[profile] ?? CORE_TASK);
  // Families the operator opened from the start for a local agent (`TIMON_LOCAL_LLM_FAMILIES`): a 128 GB machine
  // affords more of the catalogue than a 32 GB one. The core and the families together are what a new mission lists.
  const opened = new Set(families);
  if (opened.size > 0) for (const tool of tools) if (opened.has(familyOf(tool.name) ?? '')) core.add(tool.name);
  /** The names listed, in the order listed: set at the first `tools/list`, then only appended to. */
  let open = null;
  let starting = null;
  /** Saves run one after the other, so that a slow one never lands over a longer list. */
  let saving = Promise.resolve();

  async function start() {
    const [access, saved] = await Promise.all([
      readAccess().catch((err) => {
        process.stderr.write(`[timon-mcp] toolset: the agent's tool rules could not be read, core only: ${err?.message ?? err}\n`);
        return { granted: [], denied: [] };
      }),
      readSaved().catch((err) => {
        process.stderr.write(`[timon-mcp] toolset: the mission's opened tools could not be read, starting from the core: ${err?.message ?? err}\n`);
        return null;
      }),
    ]);
    const denied = new Set(access.denied);
    const granted = new Set(access.granted);
    // Catalogue order, never the order of the rules: two missions of one agent start from the same list.
    const initial = tools.map((tool) => tool.name).filter((name) => !denied.has(name) && (core.has(name) || granted.has(name)));
    if (!Array.isArray(saved)) {
      open = initial;
      return;
    }
    // The previous process's list, in its order: what the conversation was shown. A tool refused since, or gone
    // from the catalogue, drops out; the start set the rules give now follows at the end, so nothing it holds is lost.
    const replayed = [...new Set(saved)].filter((name) => typeof name === 'string' && byName.has(name) && !denied.has(name));
    const kept = new Set(replayed);
    open = [...replayed, ...initial.filter((name) => !kept.has(name))];
  }

  function persist() {
    const names = [...open];
    saving = saving.then(() => save(names)).catch((err) => {
      process.stderr.write(`[timon-mcp] toolset: the opened tools could not be saved, a later process may not list them: ${err?.message ?? err}\n`);
    });
    return saving;
  }

  async function ensureStarted() {
    starting ??= start();
    await starting;
  }

  function definitions() {
    return [TOOL_LIST, TOOL_GET, ...open.map((name) => listedForm(byName.get(name)))];
  }

  async function allowedNow() {
    let access;
    try {
      access = await readAccess();
    } catch (err) {
      throw new Error(`Timon could not read this agent's tool rules, so no tool can be opened: ${err?.message ?? err}`);
    }
    const denied = new Set(access.denied);
    return (name) => !denied.has(name);
  }

  async function list(args) {
    await ensureStarted();
    const allowed = await allowedNow();
    const keyword = typeof args?.keyword === 'string' ? args.keyword.trim().toLowerCase() : '';
    const shown = tools.filter((tool) => allowed(tool.name));
    const isOpen = new Set(open);
    const line = (tool) => `- ${tool.name}${isOpen.has(tool.name) ? ' (open)' : ''}: ${shortLine(tool, table)}`;
    if (!keyword) {
      const sections = FAMILIES.map((family) => {
        const members = shown.filter((tool) => shownIn(tool.name) === family.id);
        return members.length ? `${family.id}: ${family.d}\n${members.map(line).join('\n')}` : null;
      }).filter(Boolean);
      return 'Timon\'s own tools by family ((open) = callable now; open the others with tool_get).\n\n'
        + sections.join('\n\n');
    }
    const family = FAMILIES.find((candidate) => candidate.id === keyword);
    const matches = family
      ? shown.filter((tool) => shownIn(tool.name) === family.id)
      : shown.filter((tool) => `${tool.name} ${shortLine(tool, table)}`.toLowerCase().includes(keyword));
    if (!matches.length) {
      return `No Timon tool matches "${args.keyword}". Families: ${FAMILY_IDS.join(', ')}. tool_list without keyword lists them all.`;
    }
    return `${family ? `${family.id}: ${family.d}` : `Timon tools matching "${args.keyword}"`}\n${matches.map(line).join('\n')}`;
  }

  /** Returns `{ text, changed }`: `changed` when the list grew, so the server announces it before answering. */
  async function get(args) {
    await ensureStarted();
    const asked = requestedNames(args);
    const allowed = await allowedNow();
    const wanted = [];
    const unknown = [];
    const refused = [];
    for (const entry of asked) {
      if (entry.toLowerCase().startsWith('family:')) {
        const id = entry.slice('family:'.length).trim().toLowerCase();
        if (!FAMILY_IDS.includes(id)) { unknown.push(entry); continue; }
        // A family opens what the agent may use of it; a refused member is left out, not reported one by one.
        for (const tool of tools) if (shownIn(tool.name) === id && allowed(tool.name)) wanted.push(tool.name);
        continue;
      }
      if (entry === TOOL_LIST.name || entry === TOOL_GET.name) { wanted.push(entry); continue; }
      if (!byName.has(entry)) unknown.push(entry);
      else if (!allowed(entry)) refused.push(entry);
      else wanted.push(entry);
    }
    const names = [...new Set(wanted)];
    if (!names.length) {
      const parts = [];
      if (refused.length) parts.push(`Not allowed for this agent: ${refused.join(', ')}.`);
      if (unknown.length) parts.push(`Unknown: ${unknown.join(', ')}. Find the exact names with tool_list.`);
      throw new Error(parts.join(' '));
    }
    const listed = new Set(open);
    const opened = names.filter((name) => byName.has(name) && !listed.has(name));
    open.push(...opened);
    // Saved before answering: the CLI may reap this process right after, and the next one must list them too.
    if (opened.length) await persist();
    const help = names.map((name) => {
      const tool = name === TOOL_LIST.name ? TOOL_LIST : name === TOOL_GET.name ? TOOL_GET : byName.get(name);
      return `## ${tool.name}\n${tool.description}\nInput schema: ${JSON.stringify(tool.inputSchema)}`;
    });
    const notes = [];
    if (opened.length) notes.push(`Opened: ${opened.join(', ')}. ${OPENED_NOTE}`);
    const already = names.filter((name) => !opened.includes(name));
    if (already.length) notes.push(`Already open: ${already.join(', ')}.`);
    if (refused.length) notes.push(`Not allowed for this agent, not opened: ${refused.join(', ')}.`);
    if (unknown.length) notes.push(`Unknown: ${unknown.join(', ')}. Find the exact names with tool_list.`);
    return { text: `${notes.join('\n')}\n\n${help.join('\n\n')}`, changed: opened.length > 0 };
  }

  return {
    /** The tools this server lists now. */
    async listed() {
      await ensureStarted();
      return definitions();
    },
    /**
     * Answers a call of the toolset's own tools, or returns undefined for a catalogue tool. `tool_help`, which
     * `tool_get` replaces, is still read for a model that remembers it: it never was in this list.
     */
    async call(name, args) {
      if (name === TOOL_LIST.name) return { text: await list(args), changed: false };
      if (name === TOOL_GET.name || name === 'tool_help') return await get(args);
      return undefined;
    },
    list,
    get,
    /** The names listed beyond the two toolset tools, in order. */
    async openNames() {
      await ensureStarted();
      return [...open];
    },
  };
}
