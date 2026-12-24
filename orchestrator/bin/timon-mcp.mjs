#!/usr/bin/env node
/**
 * TIMON MCP server (official).
 *
 * Spawned by Claude Code as a stdio MCP server, alongside `timon_ask`.
 * Exposes a small set of TIMON-specific tools (Kanban + missions) with
 * explicit names to avoid any confusion with Claude Code harness's internal
 * tools (notably `TaskCreate`, which is the agent's local todo-list, NOT the
 * TIMON Kanban).
 *
 * Tools exposed:
 *   - kanban_add     : creates a TIMON task (visible in the Kanban UI)
 *   - kanban_update  : edits an existing task
 *   - kanban_mark_as_done   : THE closing gesture of a task (resolved from the
 *                      current mission — no id to copy), comment mandatory
 *   - kanban_mark_as_failed : closes a task as BLOCKED with a mandatory reason
 *   - kanban_list    : lists tasks (filterable by status)
 *   - kanban_delete  : deletes a task
 *   - project_todo_* : a project's idea notebook (list/add/update/delete).
 *                      NOTHING is executed from there: no agent is spawned, no
 *                      task is dispatched. `project_todo_promote` turns a ripe
 *                      idea into a PENDING Kanban task, and keeps the link.
 *                      The `todo_later_*` names are DEPRECATED aliases, kept
 *                      only so missions started before the rename keep working.
 *   - trigger_*      : native triggers (create/list/test/remove): schedule,
 *                      signed webhook or internal event → TO DO idea, task or
 *                      notification. The daemon freezes what a trigger may do
 *                      to what the calling token holds.
 *   - memory_rule_add : durably memorizes a rule (writes to memory_rules,
 *                      the table injected at recall — not a dead .md file)
 *   - memory_rule_list : lists memory rules for a scope
 *   - mission_search : full-text search over mission history
 *                      (initial prompt + assistant/user turns)
 *   - timon_http_call : performs an HTTP call under a BROKERED secret identity.
 *                      The daemon checks the grant, checks the host against the
 *                      identity's allowlist, injects the credential and returns
 *                      status + body. The value never reaches the agent.
 *   - secret_create  : deposits a NEW secret (`POST /api/secrets/provision`),
 *                      daemon-generated (the agent never sees it) or supplied.
 *                      Daemon-only until a human grants it; never readable back.
 *   - secret_list    : the secrets this mission receives, and its project's that it does
 *                      not (`GET /api/secrets/effective`); names only, never a value.
 *   - secret_request : asks the USER for a secret through a masked card
 *                      (`POST /api/secrets/requests`); the value goes from their
 *                      browser to the vault, the agent only learns { name, status }.
 *   - mission_spawn  : launches an agent in an isolated mission (equivalent
 *                      of the CLI `timon spawn`). The sub-agent's stream
 *                      stays in its own mission → no duplication into
 *                      the parent's context.
 *   - agent_create   : creates (or updates) an agent — `POST /api/agents`,
 *                      the same route as `timon agent create`, for packaged
 *                      installs where the CLI is not on the PATH.
 *   - project_create : registers a project — `POST /api/projects`. Its cwd
 *                      must already exist on the host; its workspace must be
 *                      an existing one (or explicitly created).
 *   - project_update : edits a project's metadata — `PUT /api/projects/:slug/meta`.
 *   - workspace_list : lists the workspaces — `GET /api/workspaces`.
 *   - docs_search / docs_read : the Timon user documentation of the INSTALLED
 *                      version, read locally (bin/docs-local.mjs) — no daemon
 *                      call, no network.
 *
 *
 * The tools that mirror the CLI (agents, skills, MCP servers, missions, Kanban extras,
 * projects, memory, notify, browser, system) live in `mcp-tools-*.mjs`, one module per
 * domain, and are merged into this server at load (`EXTRA_MODULES`).
 *
 * All calls go through the orchestrator's REST endpoints on
 * TIMON_ORCH_URL (default http://localhost:3000).
 * Token (4.2b): TIMON_API_TOKEN, otherwise ~/.timon/daemon-token (under TIMON_HOME),
 * the latter only when TIMON_ORCH_URL is this home's own local listener.
 */
import readline from 'node:readline';
import { TOOLS, runTool, stdioContext, TextResult } from './timon-mcp-catalog.mjs';
import { compactRequested, compactTool, compactTools, TIMON_COMPACT, TOOL_HELP, toolHelp } from './mcp-compact.mjs';
import { createToolset, familiesRequested, toolsetRequested } from './mcp-toolset.mjs';

// A CLI with a small budget of tool schemas gets every tool in short (`mcp-compact.mjs`), plus `tool_help`.
const COMPACT = compactRequested();
// A model with a small context window gets the core of its profile, and opens the rest with `tool_get`
// (`mcp-toolset.mjs`, which replaces `tool_help`). Combined with the compact catalogue, the core is listed short.
const PROFILE = toolsetRequested();
const TOOLSET = PROFILE ? createToolset({
  tools: TOOLS,
  profile: PROFILE,
  table: TIMON_COMPACT,
  readAccess: readToolAccess,
  readSaved: readSavedToolset,
  save: saveToolset,
  families: PROFILE === 'local' ? familiesRequested() : [],
  ...(COMPACT ? { listedForm: (tool) => compactTool(tool, TIMON_COMPACT[tool.name]) } : {}),
}) : null;
// Shallow only here: `tool_help` reads back what it leaves out. The profile's core above is not shallow, `tool_get` opens a tool whole.
const LISTED = COMPACT ? [...compactTools(TOOLS, TIMON_COMPACT, { shallow: true }), TOOL_HELP] : TOOLS;

/** A daemon that does not answer must not hold the first `tools/list` nor a `tool_get`: the core is listed instead. */
const TOOL_RULES_TIMEOUT_MS = 5_000;

/** One call to this mission's own daemon route, given up after `TOOL_RULES_TIMEOUT_MS`. */
async function missionCall(method, route, body) {
  const missionId = process.env.TIMON_MISSION_ID;
  if (!missionId) throw new Error('no mission: TIMON_MISSION_ID is not set');
  const { call } = stdioContext();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('the daemon did not answer in time')), TOOL_RULES_TIMEOUT_MS);
  });
  try {
    return await Promise.race([call(method, `/api/missions/${encodeURIComponent(missionId)}/${route}`, body), late]);
  } finally {
    clearTimeout(timer);
  }
}

const stringsOf = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string') : []);

/** Which tools this mission may use, as the daemon judges its calls (`GET /api/missions/:id/tool-rules`). */
async function readToolAccess() {
  const answer = await missionCall('GET', 'tool-rules');
  return { granted: stringsOf(answer?.granted), denied: stringsOf(answer?.denied) };
}

/** The list a previous process of this mission left (`GET /api/missions/:id/mcp-toolset`), null for none. */
async function readSavedToolset() {
  const answer = await missionCall('GET', 'mcp-toolset');
  return Array.isArray(answer?.names) ? stringsOf(answer.names) : null;
}

/** Hands the list over, so that the next process of this mission replays it (`PUT /api/missions/:id/mcp-toolset`). */
async function saveToolset(names) {
  await missionCall('PUT', 'mcp-toolset', { names });
}

const rl = readline.createInterface({ input: process.stdin });
const subagents = new Map();

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

rl.on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const id = msg.id;

  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2025-06-18',
        // The toolset's list grows as `tool_get` opens tools; the whole catalogue never changes.
        capabilities: { tools: TOOLSET ? { listChanged: true } : {} },
        serverInfo: { name: 'timon', version: '1.0.0' },
      },
    });
  }

  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'notifications/cancelled') {
    subagents.get(msg.params?.requestId)?.abort();
    return;
  }

  if (msg.method === 'tools/list') {
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLSET ? await TOOLSET.listed() : LISTED } });
  }

  if (msg.method === 'tools/call') {
    const name = msg.params?.name;
    const args = msg.params?.arguments || {};
    const controller = name === 'subagent_run' ? new AbortController() : undefined;
    if (controller) subagents.set(id, controller);
    try {
      const own = TOOLSET ? await TOOLSET.call(name, args) : undefined;
      if (own) {
        // Announced before the answer: a CLI that reloads the list on the notice can call the tool in this turn.
        if (own.changed) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: own.text }] } });
      }
      const result = COMPACT && name === TOOL_HELP.name ? toolHelp(TOOLS, args.name) : await runTool(name, args, stdioContext(controller?.signal));
      if (controller?.signal.aborted) return;
      return send({
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: result instanceof TextResult ? result.text : JSON.stringify(result) }] },
      });
    } catch (err) {
      if (controller?.signal.aborted) return;
      return send({
        jsonrpc: '2.0', id,
        result: {
          isError: true,
          content: [{ type: 'text', text: String(err?.message || err) }],
        },
      });
    } finally {
      if (controller) subagents.delete(id);
    }
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
  }
});

process.stdin.resume();
