/**
 * S1 — `ctx.provider.mcp()`: Timon's MCP servers for one mission, as the daemon
 * composes them for its own providers (the official provider plugins),
 * in a neutral shape a plugin serializes for its CLI.
 *
 * The daemon composes; the plugin writes. What the plugin must not hold travels as
 * a reference (`launch-seal.ts`): the mission's token in the identity environment,
 * and every value of the user's own servers that could be a credential (the
 * variables of a stdio server, the headers of an HTTP one). A server connected
 * by OAuth is not even that: its bearer stays in the daemon, and the CLI is
 * handed the daemon's relay with a token for this agent and mission (`mcp-relay.ts`). Outside a launch there is no seal, hence nothing to swap: the plan
 * carries no identity token and none of the user's servers — a probe has no
 * mission whose servers to list, and a caller could otherwise name any server.
 */

import { apiBaseUrl } from '../api-url.js';
import { TIMON_HOME } from '../paths.js';
import { config } from '../config/load.js';
import { settingBool, settingStr } from '../settings.js';
import { nodeRuntime, type NodeRuntime } from '../host/node-runtime.js';
import { localLlmLevers } from '../local-llm.js';
import { ASK_MCP_FORMS_ONLY_ENV, ASK_MCP_SERVER, CLAUDE_PERMISSION_PROMPT_TOOL, claudeAskToolNames } from '../ask-mcp.js';
import { CHROME_DEVTOOLS_MCP_KEY, chromeDevtoolsMcpEntry } from '../browser-mcp.js';
import { getMcp, grepaiMcpEntry, resolveLaunchServers, listMcp, isDiscoveredMcp, isBridgedStdioMcp, isGoogleMcpServer } from '../mcp.js';
import { loadConfig } from '../agent-config.js';
import { accountConnectorsBlocked } from '../account-connectors.js';
import { isInjectedMcpServer } from '../injected-mcp.js';
import { mcpRelayLaunchTarget } from '../mcp-relay.js';
import { startStdioBridge } from '../mcp-stdio-bridges.js';
import { COMMAND_POLICY } from './command-policy.js';
import { backendTakesHttpMcp } from './registry.js';
import type { LaunchSeal } from './launch-seal.js';
import { PRE_APPROVED_MCP_TOOLS, configuredPreApprovedMcpTools } from './mcp-preapproved.js';
import type { McpLaunchServer } from './mcp-serialize.js';
import type { ProviderMcpOptions, ProviderMcpPlan, ProviderMcpServer } from './provider-services.js';
import type { BuildSpawnOpts } from './types.js';
import { resolve } from 'node:path';
import { mcpScriptPaths } from './mcp-paths.js';
import { anyProfilePaired } from '../chrome-extension/autonomous.js';
import { CHROME_AGENT_MCP_KEY } from '../injected-mcp.js';
import { missionRunsTask } from '../mission-tasks.js';
/** Key of the computer-use server in the MCP config (`mcp__timon-computer__*`). */
export const COMPUTER_MCP_SERVER = 'timon-computer';
const COMPUTER_MCP_PATH = process.env.TIMON_COMPUTER_MCP_PATH ?? resolve(import.meta.dirname, '..', '..', 'bin', 'computer-mcp.mjs');
const CHROME_MCP_PATH = process.env.TIMON_CHROME_MCP_PATH ?? resolve(import.meta.dirname, '..', '..', 'bin', 'chrome-mcp.mjs');
const { timon: TIMON_MCP_PATH, forms: PERMISSION_MCP_PATH } = mcpScriptPaths(resolve(import.meta.dirname, '..', '..'), { timon: process.env.TIMON_MCP_PATH, forms: process.env.TIMON_PERMISSION_MCP_PATH });

/** The name a server of the agent's has in the CLI's configuration. */
function serverKey(id: string): string {
  const server = getMcp(id);
  return (server?.name && /^[A-Za-z0-9_-]+$/.test(server.name) ? server.name : id).replace(/[^A-Za-z0-9_-]+/g, '_');
}

/**
 * The servers a person granted the agent itself, as its file lists them now:
 * a Google account's server reaches a mission only from there, never from a
 * task's, a role's or a spawn's extra servers.
 */
function ownServers(agentName: string): ReadonlySet<string> {
  try {
    return new Set(loadConfig(agentName).mcp_servers ?? []);
  } catch {
    return new Set();
  }
}

/** The agent's own servers, minus the ones Timon injects itself: an entry of the agent's named like the project's index, browser or Chrome would shadow the one Timon binds. */
function userServerIds(spawn: BuildSpawnOpts, chromeInjected: boolean): string[] {
  const { cfg } = spawn;
  let own: ReadonlySet<string> | null = null;
  return (cfg.mcp_servers ?? []).filter((id) => {
    if (id === 'grepai') return false;
    if (isGoogleMcpServer(id)) {
      own ??= ownServers(spawn.agentName);
      if (!own.has(id)) return false;
    }
    // The separate "Timon in Chrome" extension served a `chrome` server of its own: the one Timon injects replaces it.
    if (chromeInjected && serverKey(id) === CHROME_AGENT_MCP_KEY) return false;
    return cfg.browser_profile_id === undefined || serverKey(id) !== CHROME_DEVTOOLS_MCP_KEY;
  });
}

/** Every value of a user server that could be a credential, swapped for a reference. */
function withoutSecrets(server: McpLaunchServer, seal: LaunchSeal): McpLaunchServer {
  const hide = (value: string): string => seal.protect(value);
  const map = (record: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [key, hide(value)]));
  return server.type === 'stdio'
    ? { ...server, env: map(server.env) }
    : { ...server, headers: map(server.headers) };
}

/**
 * Read by Timon's own server scripts (`bin/mcp-compact.mjs`): list the compact catalogue. Set only on the servers
 * this file runs from `bin/` itself; the project's index and the agent's own servers keep theirs.
 */
export const MCP_COMPACT_CATALOG_ENV = 'TIMON_MCP_COMPACT';
const COMPACT_ROLES: ReadonlySet<ProviderMcpServer['role']> = new Set(['timon', 'forms', 'browser', 'chrome']);

function withCompactCatalog(server: ProviderMcpServer): ProviderMcpServer {
  return server.type === 'stdio' && COMPACT_ROLES.has(server.role)
    ? { ...server, env: { ...server.env, [MCP_COMPACT_CATALOG_ENV]: '1' } }
    : server;
}

/**
 * Read by Timon's `timon` server (`ProviderMcpOptions.toolset: 'core'`): list only the core tools of this kind of
 * mission, `task` for the mission of a Kanban task, `chat` for any other. Absent: the whole catalogue. The forms
 * server keeps its few tools, which every core holds.
 */
export const MCP_TOOLSET_ENV = 'TIMON_MCP_TOOLSET';

/** Read by the same server for the `local` profile: the families of tools listed from the start, comma separated. */
export const MCP_LOCAL_FAMILIES_ENV = 'TIMON_MCP_LOCAL_FAMILIES';

function withCoreToolset(server: ProviderMcpServer, profile: 'task' | 'chat' | 'local', families: readonly string[]): ProviderMcpServer {
  return server.type === 'stdio' && server.role === 'timon'
    ? {
      ...server,
      env: { ...server.env, [MCP_TOOLSET_ENV]: profile, ...(profile === 'local' && families.length > 0 ? { [MCP_LOCAL_FAMILIES_ENV]: families.join(',') } : {}) },
    }
    : server;
}

export async function providerMcpPlan(input: {
  spawn: BuildSpawnOpts;
  /** The launch in progress, if the caller is the plugin of its backend. */
  seal: LaunchSeal | undefined;
  options?: ProviderMcpOptions;
  /** Tests only: the Node that runs Timon's own servers. */
  node?: NodeRuntime;
}): Promise<ProviderMcpPlan> {
  const { spawn, seal } = input;
  const { cfg } = spawn;
  const daemonUrl = apiBaseUrl();
  const permissionPrompt = input.options?.permissionPrompt === true;
  const tokenRef = seal?.tokenRef();
  const identityEnv: Record<string, string> = {
    TIMON_ORCH_URL: daemonUrl,
    TIMON_MISSION_ID: spawn.missionId,
    TIMON_AGENT: spawn.agentName,
    ...(tokenRef ? { TIMON_API_TOKEN: tokenRef } : {}),
  };

  const servers: ProviderMcpServer[] = [];
  // A bare agent (`prompt_mode: 'bare'`) is a small local model's: the browsers' tool schemas alone are thousands
  // of tokens of prefill, and the agents that need a browser run on a full prompt. `ProviderAgentConfig`, the SDK's
  // published contract, does not carry the field, hence the local type.
  const bareAgent = (cfg as { prompt_mode?: unknown }).prompt_mode === 'bare';
  const local = bareAgent ? localLlmLevers() : null;
  // Timon's own servers, unless the backend declares `timonMcp: false`.
  if (spawn.timonMcp !== false) {
    // The Node the daemon itself runs on when packaged (Electron's binary as Node): a CLI
    // installed without Node — claude's native installer — cannot start `node <script>`,
    // and the permission tool is then reported missing (TODO #486). `node` from sources.
    const node = input.node ?? nodeRuntime(config());
    // `TIMON_HOME` explicitly: a CLI that filters its MCP servers' environment
    // (codex) would otherwise leave the shim guessing where the daemon keeps
    // the files it points a local agent at (`project_todo_attachments_list`).
    servers.push({
      role: 'timon', type: 'stdio', name: 'timon', command: node.command, args: [TIMON_MCP_PATH],
      env: { ...identityEnv, TIMON_HOME, ...node.env },
    });
    // The forms (`question`, `kanban_plan`, 8 KB of schemas) are a bare agent's to open or do without, except when
    // the CLI routes its permission prompts through this server.
    if (!local || local.forms || permissionPrompt) servers.push({
      role: 'forms', type: 'stdio', name: ASK_MCP_SERVER, command: node.command, args: [PERMISSION_MCP_PATH],
      // `request` is listed only for a CLI that routes permission prompts to it:
      // otherwise nothing calls it, and it is kept out of the model's tool list.
      env: { ...identityEnv, ...node.env, ...(permissionPrompt ? {} : { [ASK_MCP_FORMS_ONLY_ENV]: '1' }) },
    });
  }
  // The project's index serves file contents: a mission that must read no file (the conversion of a
  // browser recording, TODO #471) is not handed it.
  const grepai = spawn.readOnlyTools ? null : grepaiMcpEntry(cfg.cwd);
  if (grepai) servers.push({ role: 'grepai', type: 'stdio', name: 'grepai', command: grepai.command, args: grepai.args, env: {} });
  // The agent's own Chrome window (`bin/chrome-mcp.mjs`): in every mission, wherever it started, once a Chrome profile is
  // paired with this daemon. Switched on or off in Chrome itself; a mission that must read no file gets no browser either.
  const chromeInjected = spawn.timonMcp !== false && !spawn.readOnlyTools && (!local || local.browser) && anyProfilePaired();
  if (chromeInjected) {
    const node = input.node ?? nodeRuntime(config());
    servers.push({ role: 'chrome', type: 'stdio', name: CHROME_AGENT_MCP_KEY, command: node.command, args: [CHROME_MCP_PATH], env: { ...identityEnv, ...node.env } });
  }
  const browser = local && !local.browser ? null : chromeDevtoolsMcpEntry(cfg);
  if (browser) {
    servers.push({
      role: 'browser', type: 'stdio', name: CHROME_DEVTOOLS_MCP_KEY, command: browser.command, args: browser.args,
      env: { ...(browser.env ?? {}), ...identityEnv },
    });
  }
  // Screen, mouse and keyboard: only for an agent a person turned computer use on for,
  // and never for a mission that must stay read-only. The daemon checks the flag again per call.
  // `computer_use` is read through a local type: `ProviderAgentConfig` is the SDK's published contract and does not carry it.
  if ((cfg as { computer_use?: boolean }).computer_use === true && !spawn.readOnlyTools && spawn.timonMcp !== false) {
    const node = input.node ?? nodeRuntime(config());
    servers.push({
      role: 'computer', type: 'stdio', name: COMPUTER_MCP_SERVER, command: node.command, args: [COMPUTER_MCP_PATH],
      env: { ...identityEnv, ...node.env },
    });
  }
  const ids = seal ? userServerIds(spawn, chromeInjected) : [];
  if (seal && ids.length) {
    // An OAuth server becomes the daemon's relay, bound to this agent and this mission:
    // the CLI's configuration holds a relay token, never the bearer.
    const relay = (server: { id: string; url: string }) =>
      mcpRelayLaunchTarget(server, { agent: spawn.agentName, missionId: spawn.missionId });
    // A stdio server with variables is run by the daemon and reached through the same relay:
    // its variables stay in the daemon. One that cannot start is left out, never written in clear.
    // Only for an agent that can be handed an HTTP server: an ACP agent says so only once it runs
    // (`mcpCapabilities.http`), so it keeps starting the server itself, as when the setting is off,
    // unless its provider affirms it takes HTTP servers (`AcpAgentSpec.mcpHttp: 'always'`).
    const bridgeOn = settingBool('TIMON_MCP_STDIO_BRIDGE');
    const takesHttp = backendTakesHttpMcp(seal.backend);
    const bridge = bridgeOn && takesHttp
      ? async (server: { id: string; target: string }) => {
        const target = relay({ id: server.id, url: server.target });
        if (!target) {
          console.warn(`[timon] mcp ${server.id} left out of the launch: the MCP relay is unavailable (secrets vault off)`);
          return null;
        }
        return await startStdioBridge(spawn.missionId, spawn.agentName, server, cfg.cwd ?? null) ? target : null;
      }
      : undefined;
    if (!bridgeOn) console.warn('[timon] mcp: TIMON_MCP_STDIO_BRIDGE is off, the variables of stdio servers are written into the agent\'s configuration');
    else if (!takesHttp && ids.some(isBridgedStdioMcp)) {
      console.warn(`[timon] mcp: backend ${seal.backend} takes no HTTP MCP server, the variables of its stdio servers are written into the agent's configuration`);
    }
    for (const server of await resolveLaunchServers(ids, relay, bridge)) {
      servers.push({ ...withoutSecrets(server, seal), role: 'user' });
    }
  }

  let planned: ProviderMcpServer[] = input.options?.compactCatalog === true ? servers.map(withCompactCatalog) : servers;
  if (input.options?.toolset === 'core') {
    // A bare agent is a local model's: the smallest list, the rest opened by `tool_get`.
    const profile = bareAgent ? 'local' : missionRunsTask(spawn.missionId) ? 'task' : 'chat';
    planned = planned.map((server) => withCoreToolset(server, profile, local?.families ?? []));
  }

  return Object.freeze({
    servers: Object.freeze(planned),
    identityEnv: Object.freeze(identityEnv),
    daemonUrl,
    scripts: Object.freeze({ timon: TIMON_MCP_PATH, forms: PERMISSION_MCP_PATH }),
    permissionTool: permissionPrompt && spawn.timonMcp !== false ? CLAUDE_PERMISSION_PROMPT_TOOL : null,
    preApprovedTools: Object.freeze([...claudeAskToolNames(), ...PRE_APPROVED_MCP_TOOLS, ...configuredPreApprovedMcpTools(settingStr('TIMON_PREAPPROVED_MCP_TOOLS'))]),
    excludedServers: Object.freeze(seal ? listMcp().flatMap((summary) => {
      const sealedFamily = summary.source === 'claude_ai' && (cfg.no_account_connectors === true || accountConnectorsBlocked());
      if (!isDiscoveredMcp(summary) || !(sealedFamily || cfg.excluded_mcp_servers?.includes(summary.id))) return [];
      const full = getMcp(summary.id);
      const name = full?.transport.type === 'external' ? full.transport.claude_key : summary.name || summary.id;
      return isInjectedMcpServer(name) ? [] : [name];
    }) : []),
    // The global switch holds with or without a seal: a probe must not load them either.
    allAccountConnectorsExcluded: accountConnectorsBlocked()
      || (seal ? cfg.no_account_connectors === true || allAccountConnectorsExcluded(cfg.excluded_mcp_servers ?? []) : false),
    commandPolicy: COMMAND_POLICY,
  });
}

/**
 * Whether the agent excludes every claude.ai connector Timon has discovered (and there is at least
 * one). Only then can a provider switch the whole family off: that is all-or-nothing in Claude Code,
 * so a partial exclusion keeps the connectors loaded. A connector Timon has not discovered yet is
 * unknown here; the all-or-nothing switch would also hide it. `no_account_connectors` skips this
 * rule: it seals the family whatever Timon has discovered, a later connector included.
 */
function allAccountConnectorsExcluded(excluded: readonly string[]): boolean {
  const connectors = listMcp().filter((summary) => {
    if (summary.source !== 'claude_ai') return false;
    const full = getMcp(summary.id);
    const name = full?.transport.type === 'external' ? full.transport.claude_key : summary.name || summary.id;
    return !isInjectedMcpServer(name);
  });
  return connectors.length > 0 && connectors.every((summary) => excluded.includes(summary.id));
}
