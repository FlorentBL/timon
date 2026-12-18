/**
 * An ACP agent as DATA (`docs/PROVIDERS-SDK.md` § 7.1, § 10.2): the table `AGENTS`
 * of the old `acp` dialect was closed — three rows in the core — and each new agent
 * meant a branch in the protocol code. Here an agent is a row a plugin writes
 * (`official-providers/provider-acp/lib/agents.js` carries opencode, Hermes and Pi):
 * the command that puts the binary in ACP mode, whether the agent arbitrates its
 * own tool uses, and the few things only it knows. The protocol — transport,
 * session driver, event mapper, permissions through the card and the classifier —
 * is the daemon's, supplied through `ctx.provider.runtime.acp`.
 *
 *   const runtime = ctx.provider.runtime;
 *   ctx.provider.registerProvider(runtime.acp.defineProvider(ctx.provider, {
 *     id: 'cursor', args: ['acp'], binary: { names: ['cursor-agent', 'agent'] },
 *   }));
 *
 * What an agent's own quirks need beyond a row is a hook in ITS plugin, never a
 * branch here (Orca's rule: "the lifecycle and the identity of the lines stay
 * shared"). The Timon MCP servers of the session come from `services.mcp`
 * (S1), so the identity travels as a reference the daemon swaps on the pipe.
 *
 * Leaf: the driver is given pipes, never a process.
 */

import type { NativeProviderDefinition } from '../engine/definition.js';
import { serializeAcpMcpServers } from '../mcp-serialize.js';
import { markStdioOnlyMcpCodec } from './stdio-only-mcp.js';
import type { ProviderDeclarations, ProviderBinaryDeclaration } from '../provider-declarations.js';
import type { ProviderMcpOptions, ProviderMcpPlan } from '../provider-services.js';
import type { BuildSpawnOpts } from '../types.js';
import type { ModelsStrategy, ProcessDriverCodec } from '../engine/definition.js';
import { AcpSessionDriver, type AcpSessionModeState } from './driver.js';
import { acpPermissionModeOf, forgetAcpSessionModes, recordAcpSessionModes } from './live-session-modes.js';
import { discoverAcpModels } from './models.js';
import type { AcpConversation } from './conversation-transport.js';
import { extractAcpSessionId } from './events.js';
import type { AcpSignIn } from './auth.js';
import { acpExtensionMethodProblem, type AcpExtensionHandler } from './extensions.js';
import { PERMISSION_MODES, resolveSupportedPermissionMode, type PermissionMode } from '../permission-models.js';

/** What a plugin writes for an ACP agent. */
export type AcpAgentSpec = {
  /** The id of the provider (and of the dialect): `cursor`, `opencode`. */
  readonly id: string;
  /** Arguments that put the binary in ACP mode: `['acp']` for a CLI whose subcommand speaks the protocol, `[]` for a binary that speaks it as launched. */
  readonly args: readonly string[];
  /** The binary (C1), as for any provider. */
  readonly binary: ProviderBinaryDeclaration;
  /**
   * The agent arbitrates its own tool uses and never sends `session/request_permission`
   * (opencode refuses a write outside its working directory without asking). Declared,
   * not guarded: Timon adds no check of its own. Default false — the safe side, since a
   * request that never comes costs nothing and a guard assumed away would.
   */
  readonly permissionsByAgent?: boolean;
  /** What to tell a user whose agent answers `auth_required`: the command its own CLI offers to sign in (a browser flow or a terminal wizard Timon cannot run for them). Nothing the agent wrote is echoed. */
  readonly signIn?: AcpSignIn;
  /**
   * The id of the auth method to try, once, when `session/new` answers `auth_required` and the agent announced
   * that id (`authMethods` of `initialize`): Cursor's `cursor_login` reuses the sign-in `cursor-agent login` stored.
   * Absent = never call `authenticate`. A refusal falls back to `signIn`'s sentence.
   */
  readonly authenticateWith?: string;
  /** Everything else the provider declares (credential folders, passthrough variables, accounts, one-shot…). Spans are always the stream-json ones. */
  readonly declares?: Omit<ProviderDeclarations, 'binary' | 'spans'>;
  /** The models the agent lists without a session of its own (its own strategy). Exclusive with `modelProbe`. */
  readonly models?: ModelsStrategy;
  /**
   * Ask the agent itself for its models (`session/new`; needs `services.binary`): which models
   * opencode or Hermes offer depends on the account and on what the user configured, so a list
   * written in the product is right for nobody. The probe leaves an EMPTY session in the agent's
   * own history — hence a 12 h cache and a start in Timon's home, not in a project.
   */
  readonly modelProbe?: 'session-new';
  /**
   * Environment for the agent's process, on top of the profile's. `spawn` is this launch: whether it
   * is a one-shot, whether its fence refuses Unix sockets (`unixSocketsDenied`), and so on.
   */
  env?(spawn: BuildSpawnOpts): Record<string, string>;
  /**
   * Arguments added after `args` for this launch, from what `spawn` says of it (its permission mode in
   * `spawn.cfg.permission_mode`, whether it is a one-shot…): a flag the agent only takes at start, such as
   * one that lifts its own sandbox under `bypassPermissions`. Never given to the model probe. A session's
   * permission mode is fixed at launch, so the flag holds for the whole process.
   */
  launchArgs?(spawn: BuildSpawnOpts): readonly string[];
  /**
   * Environment that confines the agent in a daemon one-shot (`BuildSpawnOpts.oneShot`: summary,
   * title, memory pass), on top of `env`. It is the only lever on an agent that decides its tool
   * uses alone (`permissionsByAgent`): the one-shot refuses every permission request, and such an
   * agent sends none, so a prompt injection in the summarised transcript would otherwise run its
   * tools. Never applied to a mission.
   */
  readonly oneShotEnv?: Readonly<Record<string, string>>;
  /**
   * Which of the agent's own session modes each Timon permission mode selects, by the ids the agent
   * announces in `session/new` (`modes.availableModes`, or a `mode` config option): `{ plan: 'plan',
   * default: 'default', acceptEdits: 'accept-edits' }`. The session switches to the mapped mode when
   * the agent announced it, through `session/set_mode` (or the config option). A permission mode left
   * out, a mode the agent did not announce, or no table at all: the session keeps the mode the agent
   * opened it in, and every request it does send still reaches the card and the classifier.
   *
   * A list of ids is an order of preference: the first one the session announces is selected
   * (`{ plan: ['plan', 'ask'] }`), for an agent whose versions name the same mode differently, or a
   * table that must hold any agent in whichever restrictive mode it has.
   */
  readonly sessionModes?: Readonly<Partial<Record<PermissionMode, string | readonly string[]>>>;
  /**
   * The agent's own blocking requests this provider answers, by method (`cursor/ask_question`): each handler
   * translates the request into a card the daemon lends (`cards.ask`, `cards.approvePlan`) and the answer into
   * the reply the agent expects. A method not listed keeps "method not found". The protocol's own methods
   * (`session/*`, `fs/*`, `terminal/*`, `initialize`, `authenticate`) are refused here.
   */
  readonly extensionRequests?: Readonly<Record<string, AcpExtensionHandler>>;
  /**
   * API 20 — when the agent is declared the session's HTTP MCP servers (ACP's `McpServerHttp`). `'announced'`, the
   * default: only once it announced `agentCapabilities.mcpCapabilities.http` at `initialize`, since an entry an agent
   * refuses fails the whole `session/new`; the daemon then never runs a stdio server behind its relay for this
   * provider, as it cannot know beforehand what the agent will announce. `'always'`: the provider affirms its agent
   * takes them whatever it announces (Hermes and agy announce nothing, yet connect), so they are always declared and
   * the daemon may hand it a stdio server with variables through its relay, the variables kept in the daemon.
   */
  readonly mcpHttp?: 'announced' | 'always';
  /**
   * Which catalogue Timon's own MCP servers list to the agent. `'full'`, the default: every tool with its whole
   * manual. `'compact'`: the same tools under the same names, with short descriptions and pared-down schemas, for
   * an agent that declares only a byte budget of tool schemas to its model and leaves the rest unreachable (agy
   * 1.5.25: about 57 KB for all servers together). Passed to `services.mcp` as `compactCatalog`.
   */
  readonly mcpCatalog?: 'full' | 'compact';
};

/** What the session needs: the MCP servers of the mission, and for a `'session-new'` model probe the declared program's pipes. */
export type AcpProviderServices = {
  mcp(spawn: BuildSpawnOpts, options?: ProviderMcpOptions): Promise<ProviderMcpPlan>;
  readonly binary?: {
    converse(name: string, args: readonly string[], options?: { readonly env?: Readonly<Record<string, string>>; readonly timeoutMs?: number }): Promise<AcpConversation>;
  };
};

/**
 * Whether a mission's current process runs inside the mission fence. The daemon sets it at load
 * (`mission-fence-state.ts`); this module is also part of the published SDK, where nothing sets it
 * and every session keeps the `authenticateWith` detour.
 */
let fenceSource: (missionId: string) => boolean = () => false;

export function setAcpFenceSource(source: (missionId: string) => boolean): void {
  fenceSource = source;
}

/** What a launch names on `auth_required`: the provider's words for a fence that refuses Unix sockets, when it wrote some. */
function signInFor(signIn: AcpSignIn, spawn: BuildSpawnOpts): AcpSignIn {
  return spawn.unixSocketsDenied === true && signIn.socketsDenied ? { fallback: signIn.socketsDenied } : signIn;
}

/** The probe stops itself at 30 s (`models.ts`); the daemon's deadline is the backstop. */
const PROBE_CONVERSATION_MS = 40_000;

function modelsOf(services: AcpProviderServices, spec: AcpAgentSpec): ModelsStrategy | undefined {
  if (spec.modelProbe === undefined) return spec.models;
  if (spec.models) throw new Error(`provider \`${spec.id}\`: \`models\` and \`modelProbe\` are exclusive`);
  const { binary } = services;
  if (!binary) throw new Error(`provider \`${spec.id}\`: \`modelProbe\` needs \`services.binary\` (pass \`ctx.provider\`)`);
  return {
    discover: (profile) => discoverAcpModels({
      // The profile's own command when the manifest declared it, the canonical name otherwise.
      open: () => binary.converse(
        spec.binary.names.includes(profile.cmd) ? profile.cmd : spec.binary.names[0]!, spec.args,
        { env: profile.env, timeoutMs: PROBE_CONVERSATION_MS },
      ),
      command: profile.cmd,
      profileId: profile.id,
      ...(spec.signIn ? { signIn: spec.signIn } : {}),
      ...(spec.authenticateWith ? { authenticateWith: spec.authenticateWith } : {}),
      keep: profile.knownModels,
    }),
  };
}

type SessionModeTable = Readonly<Partial<Record<PermissionMode, readonly string[]>>>;

/** A non-empty id, or a non-empty list of them: what one entry of `sessionModes` may be. */
function sessionModeIds(value: unknown): string[] | null {
  const list: unknown[] = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  if (list.length === 0) return null;
  const ids: string[] = [];
  for (const id of list) {
    if (typeof id !== 'string' || id.trim().length === 0) return null;
    ids.push(id.trim());
  }
  return ids;
}

/** The table, each entry as a list of ids in order of preference. */
function checkedSessionModes(spec: AcpAgentSpec): SessionModeTable | undefined {
  if (spec.sessionModes === undefined) return undefined;
  const table: unknown = spec.sessionModes;
  if (table === null || typeof table !== 'object' || Array.isArray(table)) {
    throw new Error(`provider \`${spec.id}\`: \`sessionModes\` must map permission modes to the agent's mode ids`);
  }
  const known: readonly string[] = PERMISSION_MODES;
  const checked: Partial<Record<PermissionMode, readonly string[]>> = {};
  for (const [mode, value] of Object.entries(table)) {
    if (!known.includes(mode)) {
      throw new Error(`provider \`${spec.id}\`: \`sessionModes\` names the unknown permission mode ${JSON.stringify(mode)}; known: ${PERMISSION_MODES.join(', ')}`);
    }
    const ids = sessionModeIds(value);
    if (!ids) {
      throw new Error(`provider \`${spec.id}\`: \`sessionModes.${mode}\` must be the id of one of the agent's modes, or a non-empty list of them`);
    }
    checked[mode as PermissionMode] = ids;
  }
  return checked;
}

/**
 * The agent modes the mission's permission mode maps to, in order of preference. A sandbox name counts as
 * the mode it means, and a value Timon does not know as `plan`, as everywhere a mode is resolved. No
 * permission mode set = none: the session keeps the agent's own.
 */
function sessionModeFor(table: SessionModeTable | undefined, mode: string | null | undefined): readonly string[] | null {
  if (!table || !mode) return null;
  const canonical = resolveSupportedPermissionMode(mode, PERMISSION_MODES);
  return Object.entries(table).find(([m]) => m === canonical)?.[1] ?? null;
}

/** The provider's extra arguments for this launch; anything but a list of strings fails the launch, named. */
function launchArgsOf(spec: AcpAgentSpec, spawn: BuildSpawnOpts): string[] {
  if (!spec.launchArgs) return [];
  const extra: unknown = spec.launchArgs(spawn);
  if (!Array.isArray(extra) || !extra.every((a) => typeof a === 'string')) {
    throw new Error(`provider \`${spec.id}\`: \`launchArgs\` must return a list of strings`);
  }
  return [...extra];
}

function checkedMcpHttp(spec: AcpAgentSpec): 'announced' | 'always' {
  const value: unknown = spec.mcpHttp;
  if (value === undefined || value === 'announced') return 'announced';
  if (value === 'always') return 'always';
  throw new Error(`provider \`${spec.id}\`: \`mcpHttp\` must be 'announced' or 'always', not ${JSON.stringify(value)}`);
}

function checkedMcpCatalog(spec: AcpAgentSpec): 'full' | 'compact' {
  const value: unknown = spec.mcpCatalog;
  if (value === undefined || value === 'full') return 'full';
  if (value === 'compact') return 'compact';
  throw new Error(`provider \`${spec.id}\`: \`mcpCatalog\` must be 'full' or 'compact', not ${JSON.stringify(value)}`);
}

export function defineProvider(services: AcpProviderServices, spec: AcpAgentSpec): NativeProviderDefinition {
  const permissionsByAgent = spec.permissionsByAgent ?? false;
  const mcpHttpAlways = checkedMcpHttp(spec) === 'always';
  const mcpOptions = checkedMcpCatalog(spec) === 'compact' ? { compactCatalog: true } : undefined;
  const extensionRequests = spec.extensionRequests ? { ...spec.extensionRequests } : undefined;
  for (const [method, handler] of Object.entries(extensionRequests ?? {})) {
    const problem = acpExtensionMethodProblem(method);
    if (problem) throw new Error(`provider \`${spec.id}\`: extension request ${problem}`);
    if (typeof handler !== 'function') throw new Error(`provider \`${spec.id}\`: extension request \`${method}\` has no handler`);
  }
  const sessionModes = checkedSessionModes(spec);
  const models = modelsOf(services, spec);
  // Open sessions by mission, so that killing a mission lets go of its pipes.
  const sessions = new Map<string, AcpSessionDriver>();
  return {
    id: spec.id,
    // The agent is one process for the whole conversation; its exit ends the chat.
    transport: { kind: 'stdio-persistent' },
    // Marked unless the provider affirms its agent takes HTTP servers: the registry then knows the daemon cannot
    // count on this provider taking one (`stdio-only-mcp.ts`).
    codec: markStdioOnlyMcpCodec({
      kind: 'driver',
      extractSessionId: extractAcpSessionId,
      openSession: ({ io, spawn, host, profileId }: Parameters<ProcessDriverCodec['openSession']>[0]) => {
        // A new session knows nothing yet: what the previous one announced must never be offered while this one
        // starts, nor survive it if this agent announces nothing.
        forgetAcpSessionModes(spawn.missionId);
        const current = () => sessions.get(spawn.missionId) === driver;
        const driver: AcpSessionDriver = new AcpSessionDriver({
          io,
          host,
          // The process starts in `cfg.cwd` (or the daemon's own when unset): the session must say the same.
          cwd: spawn.cfg.cwd ?? process.cwd(),
          systemPrompt: spawn.systemPrompt,
          model: spawn.cfg.model ?? null,
          reasoningEffort: spawn.cfg.reasoningEffort ?? null,
          sessionMode: sessionModeFor(sessionModes, spawn.cfg.permission_mode),
          // A level changed mid-mission reaches the agent through its own modes, before the next turn: only where
          // the provider wrote the table that says which mode a level is.
          ...(sessionModes
            ? {
              sessionModeNow: () => sessionModeFor(sessionModes, acpPermissionModeOf(spawn.missionId) ?? spawn.cfg.permission_mode),
              // Only the mission's current session speaks for it: a replaced one reporting late is ignored.
              onSessionModes: (state: AcpSessionModeState) => {
                if (current()) recordAcpSessionModes(spawn.missionId, (mode) => sessionModeFor(sessionModes, mode), state);
              },
            }
            : {}),
          resumeSession: spawn.resumeSession,
          // The HTTP servers only to an agent that announced it takes them, or whose provider affirms it does:
          // a wrong entry fails the whole `session/new`.
          mcpServers: async (agent) => {
            const http = mcpHttpAlways || agent.http;
            const { servers, skipped } = serializeAcpMcpServers((await services.mcp(spawn, mcpOptions)).servers, { http });
            if (skipped.length) {
              console.warn(`[timon] mcp: ${profileId ?? spec.id} announces no HTTP MCP support, left out of the session: ${skipped.join(', ')}`);
            }
            return servers;
          },
          permissionsByAgent,
          profileId: profileId ?? spec.id,
          ...(spec.signIn ? { signIn: signInFor(spec.signIn, spawn) } : {}),
          ...(spec.authenticateWith ? { authenticateWith: spec.authenticateWith } : {}),
          fenced: () => fenceSource(spawn.missionId),
          ...(extensionRequests ? { extensionRequests } : {}),
          // A session that ends on its own (the agent exits) takes its modes with it, but a replaced one never
          // clears what its successor announced.
          onClose: () => {
            if (!current()) return;
            sessions.delete(spawn.missionId);
            forgetAcpSessionModes(spawn.missionId);
          },
        });
        sessions.set(spawn.missionId, driver);
        return driver;
      },
    }, !mcpHttpAlways),
    launch: async (spawn, profile) => ({
      cmd: profile.cmd,
      args: [...spec.args, ...launchArgsOf(spec, spawn)],
      cwd: spawn.cfg.cwd,
      env: { ...profile.env, ...(spec.env?.(spawn) ?? {}), ...(spawn.oneShot ? spec.oneShotEnv : undefined) },
      // The driver writes the handshake; the system prompt and the first message travel through the session.
      initialStdin: null,
    }),
    // opencode and Hermes both keep sessions in their own global store, found again by `session/resume` or `session/load` from any process.
    session: { store: 'global', resumable: true },
    // Shared by an agent that asks and one that never does: the channel exists, `permissionsByAgent` says which this is.
    permission: { model: 'protocol', byAgent: permissionsByAgent },
    // Provider errors come back as text in the reply, never as a reset time.
    limits: { reporting: 'textual' },
    mcp: { timon: true },
    // Lets go of the pipes; the runner kills the process.
    lifecycle: {
      dispose(missionId: string): void {
        sessions.get(missionId)?.close();
        sessions.delete(missionId);
        forgetAcpSessionModes(missionId);
      },
    },
    ...(models ? { models } : {}),
    declares: { ...spec.declares, binary: spec.binary, spans: 'stream-json' },
  };
}
