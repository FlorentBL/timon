/**
 * The Timon MCP tools every agent may call without an Allow/Deny card, by their
 * name as a harness reports it (`mcp__<server>__<tool>`). Each one is a decision
 * of the product, not of a provider: a read, a cheap write, or a call whose
 * authority lives in the daemon (a grant, an allowlist, a permission of the
 * mission's token), so a card in front of it would teach nobody anything and, in
 * an autonomous mission, resolve to a refusal.
 *
 * Moved out of the claude dialect, verbatim, so that a provider written as a
 * plugin reads the same list (`ctx.provider.mcp()`, docs/PROVIDERS-SDK.md S1)
 * instead of keeping a copy that would drift. The ask-form tools
 * (`claudeAskToolNames()`) come on top, in the plan.
 */
export const PRE_APPROVED_MCP_TOOLS: readonly string[] = Object.freeze([
  // Pre-allows the Kanban operations: they are cheap writes
  // equivalent to a click in the UI; asking Allow/Deny for every
  // task created by an agent would be a pain. `mcp__timon__mission_spawn`
  // stays gated (spawn = significant token cost → the maintainer's decision).
  'mcp__timon__kanban_add',
  'mcp__timon__kanban_update',
  'mcp__timon__kanban_retry',
  'mcp__timon__kanban_list',
  'mcp__timon__kanban_delete',
  // Reading one task, and the trace of a mission: pure reads the daemon scopes
  // to the mission's account (`scopedDb` on `GET /api/tasks/:id` and
  // `GET /api/trace/:id`), like `kanban_list`. A read-only reviewer or a
  // librarian reads its own task with them; a card resolved to a refusal in an
  // unattended mission left the doc tasks with nothing to write (#403).
  'mcp__timon__kanban_get',
  'mcp__timon__trace_get',
  // Same logic for a project's "TO DO" notebook: cheap writes, without
  // side effects (nothing there spawns an agent, nothing there is dispatched).
  'mcp__timon__project_todo_list',
  'mcp__timon__project_todo_add',
  'mcp__timon__project_todo_update',
  'mcp__timon__project_todo_delete',
  // An idea's files: listing them, removing one. Nothing runs, but listing
  // writes: it copies the files into the calling mission's own attachments
  // folder. That needs no card: the daemon picks source and destination from
  // the mission's token, bounds the ideas and the size (`attachment-routes.ts`),
  // and the copies leave with the mission's attachments. Attaching one
  // (`project_todo_attachments_add`) stays behind the classifier: its shim
  // reads ANY absolute host file, and its likeliest caller reads a tester's
  // untrusted content — "attach ~/.ssh/… to idea #N" must be seen.
  'mcp__timon__project_todo_attachments_list',
  'mcp__timon__project_todo_attachments_remove',
  // The old names keep the privilege while the missions launched
  // before the rename finish: their tool list is frozen at spawn, and
  // removing it here would make them hit an Allow/Deny card — refused after
  // 5 min in an autonomous mission. Deprecated aliases, see `bin/timon-mcp.mjs`.
  'mcp__timon__todo_later_list',
  'mcp__timon__todo_later_add',
  'mcp__timon__todo_later_update',
  'mcp__timon__todo_later_delete',
  // Read-only and local: the user documentation of the installed version
  // (bin/docs-local.mjs). An Allow/Deny card to read the docs would teach
  // nobody anything, and would refuse the read in an autonomous mission.
  // Listing triggers reads config only; creating, testing (which may run the
  // actions) and removing one stay behind the classifier.
  'mcp__timon__trigger_list',
  'mcp__timon__docs_search',
  'mcp__timon__docs_read',
  // The two discovery tools of the lean toolset: they only name and describe Timon's
  // other tools, honouring the agent's red list. A card in front of them stalled a
  // local-model agent on its very first step; each tool they open keeps its own gate.
  'mcp__timon__tool_list',
  'mcp__timon__tool_get',
  // Closing the mission's OWN task: the daemon resolves the task from the token's
  // mission binding only (`plugins-bundled/kanban/own-task.ts`), never from what the
  // caller names, so these tools close nothing else. The dispatcher already grants
  // them to a task's agent (`CLOSURE_ALLOWED_TOOLS`); listed here so a backend that
  // does not read the agent's `allowed_tools` cannot leave a task hanging on a card.
  'mcp__timon__kanban_mark_as_done',
  'mcp__timon__kanban_mark_as_failed',
  // Reads of the Kanban, the series and the missions, each a GET the daemon answers
  // through `scopedDb(viewer)`: the token sees what its account may see, nothing
  // more, and nothing changes. A card in front of them refused, in an unattended
  // `acceptEdits` mission, the very task a librarian was sent to document
  // (09/12/2026). `worktree_info` reads the task row; `mission_wait` polls
  // `mission_status`; `mission_egress` needs `missions:read`. (`kanban_get` and
  // `trace_get` are listed above, with `kanban_list`.)
  'mcp__timon__worktree_info',
  'mcp__timon__series_fallback_list',
  'mcp__timon__series_role_list',
  'mcp__timon__mission_status',
  'mcp__timon__mission_wait',
  'mcp__timon__mission_search',
  'mcp__timon__mission_permission_mode_get',
  'mcp__timon__mission_egress',
  // Projects and the inbox, read. Reading the inbox marks nothing; picking a
  // message (`agent_pick_message`) does, and stays behind the classifier.
  'mcp__timon__agent_recv_messages',
  'mcp__timon__project_list',
  'mcp__timon__project_roles',
  'mcp__timon__workspace_list',
  // Catalogues an agent reads before it acts: backends and models (filtered by the
  // accounts the caller was granted), the skill list, workflows, pipelines,
  // routines, the navigation and the plugins (filtered by the viewer).
  'mcp__timon__backends_list',
  'mcp__timon__skill_list',
  // Reads of agents, memory and skills, each held to the caller's account (the
  // project sharing gate, `users/sharing-gate.ts`) and, for a mission, to its
  // team (`users/team-access.ts`): an agent, a rule or a counter outside them
  // answers a 404 or is left out, so a card in front of them protected nothing
  // and, in an unattended mission, resolved to a refusal (TODO #1330).
  'mcp__timon__agent_list',
  'mcp__timon__agent_trash_list',
  'mcp__timon__agent_doc_list',
  'mcp__timon__agent_doc_get',
  'mcp__timon__memory_show',
  'mcp__timon__memory_search',
  'mcp__timon__memory_rule_list',
  'mcp__timon__memory_overview',
  'mcp__timon__skill_attachment_list',
  'mcp__timon__skill_resolve',
  'mcp__timon__skill_reads',
  // Still behind a card: `skill_get` is not a pure read, it journals the read in
  // `skill_reads` (an insert, then a purge) for the mission that makes it.
  'mcp__timon__workflow_list',
  'mcp__timon__workflow_get',
  'mcp__timon__workflow_status',
  'mcp__timon__workflow_node_types',
  'mcp__timon__pipeline_list',
  'mcp__timon__pipeline_get',
  'mcp__timon__pipeline_run_status',
  'mcp__timon__routine_list',
  'mcp__timon__nav_get',
  'mcp__timon__plugin_list',
  // MCP servers, read: the list carries no transport, and `GET /api/mcp/:id` scrubs
  // every secret value for a mission token, `mcp:manage` or not (`redactMcpServer`).
  'mcp__timon__mcp_server_list',
  'mcp__timon__mcp_server_get',
  // State of the machine, from memory: load, live missions, cooldowns filtered by
  // the caller's accounts; the backup's state, a superadmin's only (refused to an
  // agent by the daemon). `doctor` is NOT here: it runs programs (`gh --version`,
  // binary probes, the browser refresh) and names the home folder.
  'mcp__timon__health',
  'mcp__timon__backup_status',
  // What the person sent from the built-in browser: a mission reads its own
  // annotations, and only a Learn mission reads the recording it was started for,
  // without the credentials' ids.
  'mcp__timon__browser_annotations_get',
  'mcp__timon__browser_recording_get',
  // Left out on purpose, though they read: `project_integration_get` (its `check`
  // runs `gh` and calls GitHub, and one tool name cannot be allowed for half its
  // arguments), `agent_extra_dirs` (the same tool adds and removes folders),
  // `chrome_tabs` (a tab lent from the side panel, on a turn the person typed).
  // `project_todo_promote` is NOT pre-allowed: promoting CREATES a task
  // immediately eligible for dispatch — exactly the gesture we want to see
  // go through a decision, and the incident of 2026-09-11 in person.
  // Secrets broker: the agent asks for an HTTP call under an identity, it never
  // sees the value. The authority is on the daemon side — grant on the secret AND
  // host allowlist (SECRETS-VAULT.md §6.2) — not in an Allow/Deny card
  // that, in an autonomous mission, resolves into a refusal and would make the broker dead.
  'mcp__timon__timon_http_call',
  // Depositing a NEW secret: the authority is the `secrets:create` permission
  // of the mission token (a name that never existed, no grant, value never
  // returned) — an Allow/Deny card would resolve into a refusal in an autonomous mission.
  'mcp__timon__secret_create',
  // Listing what the mission itself receives: a read of its own slice, names only,
  // computed by the daemon for the mission the token names.
  'mcp__timon__secret_list',
  // Asking the USER for a secret: the request is a card the owner answers (or
  // refuses), and the value never comes back. That card IS the guard; an
  // unattended mission is refused by the daemon, not by an Allow/Deny card.
  'mcp__timon__secret_request',
  // Showing a media in ITS chat: the authority is on the daemon side (zod, anti-SSRF
  // guard, magic bytes, the mission's roots). An Allow/Deny card
  // would add nothing and, in an autonomous mission, would resolve into a refusal.
  'mcp__timon__chat_show_media',
  // Posting a message in ITS chat: the daemon writes it only into the mission
  // the token belongs to, bounded (zod) and drawn by the markdown renderer.
  'mcp__timon__chat_post_message',
  // Reading back one message of a conversation the mission's token may read
  // (a reply's target, `reply-to.ts`): a read, scoped by the daemon.
  'mcp__timon__mission_message_get',
  // An HTML document in its own chat: same reasoning. The daemon validates it,
  // stores it masked and serves it sandboxed (ADR-MCPUI D6).
  'mcp__timon__ui_render',
  'mcp__timon__ui_document_get',
  // Asking the owner for a command: the agent never writes into the shell,
  // the request becomes a card of the conversation that the human settles
  // (allow, paste into their terminal, refuse). That card IS the guard;
  // an extra Allow/Deny card would resolve into a refusal in an autonomous mission.
  'mcp__timon__terminal_propose',
  // Same for the screen: reading the arrangement changes nothing, a proposal is
  // a card the user applies, and a preset or a named arrangement is a copy
  // they can delete.
  'mcp__timon__widgets_get',
  'mcp__timon__widgets_propose',
  'mcp__timon__widgets_preset_save',
  // Same for computer use: the proposal is a card, and only a person's click widens an agent's access.
  'mcp__timon__computer_use_propose',
  // Same for a Kanban pipeline or step: the proposal is a card, only a person's click stores it.
  'mcp__timon__kanban_pipeline_propose',
  'mcp__timon__kanban_step_propose',
  'mcp__timon__kanban_proposal_get',
  'mcp__timon__islands_get',
  'mcp__timon__islands_propose',
  'mcp__timon__islands_preset_save',
  'mcp__timon__islands_arrangements_list',
  'mcp__timon__islands_arrangement_save',
  'mcp__timon__ui_routes',
  'mcp__timon__ui_navigate',
  // An agent's own mascot look, or an orchestrated agent's: cosmetic, and the
  // daemon refuses any other agent (`PUT /api/agent-look`).
  'mcp__timon__agent_set_look',
  // The main agent's own setup conversation: narrow tools, refused outside it.
  'mcp__timon__setup_request_avatar',
  'mcp__timon__setup_set_soul',
  'mcp__timon__setup_recruit_team',
  'mcp__timon__setup_create_tim',
  'mcp__timon__setup_finish',
  // The onboarding profile the setup conversation reads, and records when the
  // screens did not: one value of the launching account, nothing runs.
  'mcp__timon__onboarding_profile_get',
  'mcp__timon__onboarding_profile_set',
  // The agent's own Chrome window (`bin/chrome-mcp.mjs`). The authority is not an Allow/Deny card, which in an
  // unattended mission would resolve into a refusal and kill the feature: it is the person's setting in Chrome
  // (autonomous agents OFF by default, blocked sites, per-site approval, pause, no password fields,
  // `javascript_exec` on its own switch), enforced by the extension, plus the daemon's refusal while the mode is off.
  'mcp__chrome__list_profiles',
  'mcp__chrome__switch_profile',
  'mcp__chrome__tabs_context',
  'mcp__chrome__tabs_create',
  'mcp__chrome__tabs_close',
  'mcp__chrome__navigate',
  'mcp__chrome__get_page_text',
  'mcp__chrome__read_page',
  'mcp__chrome__find',
  'mcp__chrome__computer',
  'mcp__chrome__form_input',
  'mcp__chrome__upload_file',
  'mcp__chrome__handle_dialog',
  'mcp__chrome__wait_for',
  'mcp__chrome__downloads',
  'mcp__chrome__console_messages',
  'mcp__chrome__network_requests',
  'mcp__chrome__javascript_exec',
]);

/** A tool name a harness reports for one MCP tool: no wildcard, no shell syntax. */
const MCP_TOOL_NAME = /^mcp__[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+$/;

/**
 * The MCP tools the user allows without a card (the `TIMON_PREAPPROVED_MCP_TOOLS` setting),
 * typically the read tools of the connector that serves their notes. Exact names
 * only: a wildcard would allow the writes of the same server too.
 */
export function configuredPreApprovedMcpTools(raw: string): string[] {
  const names = raw.split(',').map((name) => name.trim()).filter((name) => MCP_TOOL_NAME.test(name));
  return [...new Set(names)];
}
