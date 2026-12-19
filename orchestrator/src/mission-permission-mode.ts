/**
 * The permission mode of a mission that is already running, as the composer's
 * selector reads and changes it (TODO #430).
 *
 * The level lives on `missions.permission_mode_override`, which every turn
 * reads (`spawnTurn`). What differs from one backend to the next is WHEN a new
 * value takes hold: a one-shot CLI is respawned on every turn and picks it up
 * at once, while a persistent one (claude) fixed it at launch and is relaunched
 * on its session before the next message (`sendToAgent`). An ACP agent that
 * announced its own session modes is switched to the one the level maps to,
 * in the same session, before its next turn (TODO #1291).
 */
import { dbApi, type MissionRow } from './db.js';
import { loadConfig, type AgentConfig } from './agent-config.js';
import { defaultBackendName } from './backends/index.js';
import { catalogBackend, resolvedPermissionModeFor, supportedPermissionModesOf } from './backends/catalog.js';
import { acpSessionModeStatus, type AcpSessionModeStatus } from './backends/acp/live-session-modes.js';
import { canonicalPermissionMode, effectiveLevel, permissionModeRefusal, type OverrideAuthority } from './users/privileged-overrides.js';

/**
 * The rungs a selector offers, lowest first. `dontAsk` stays out: it refuses
 * every tool use that was not pre-approved, which reads as a broken agent to
 * someone choosing from a menu. The route still accepts it from a caller
 * allowed to name it.
 */
const BRIDGE_LADDER = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'] as const;

/** A sandbox dialect only knows three levels (`sandboxLevelForPermissionMode`):
 *  offering five would show three entries that all run the same sandbox. */
const SANDBOX_LADDER = ['plan', 'auto', 'bypassPermissions'] as const;

export type MissionPermissionState = {
  /** The level the next turn really runs in, as its Claude name: on a backend
   *  that declares its supported modes, the one it really runs (`acceptEdits`
   *  for an `auto` it leaves out, `plan` for any other); a sandbox dialect runs
   *  `default` and `acceptEdits` in its workspace-write sandbox, so it reads
   *  `auto` here (`acceptEdits` where the provider has no judge), not the label
   *  the agent's config carries. */
  mode: string;
  /** The level as written on the mission or the agent, before the backend
   *  had its say. Differs from `mode` only where the backend rounds it. */
  configured: string;
  /** Where that level comes from. */
  source: 'mission' | 'agent' | 'default';
  backend: string;
  /** False when the backend cannot honour a change of level mid-mission: the
   *  selector is then hidden rather than offering a value that does nothing. */
  switchable: boolean;
  /** What THIS caller may pick, lowest first. */
  choices: string[];
  /** On an agent that applies the level through its own session modes (ACP):
   *  the mode it runs, and whether it took the one the level selects. The
   *  selector says so when it did not. */
  agentMode?: { mode: string | null; status: AcpSessionModeStatus['status'] };
};

function agentConfigOf(mission: MissionRow): AgentConfig {
  try { return loadConfig(mission.agent_name); } catch { return {}; }
}

function backendOf(mission: MissionRow, cfg: AgentConfig): string {
  return mission.backend_override ?? cfg.backend ?? defaultBackendName();
}

/**
 * The two models that apply a level at launch follow a change: the bridge
 * re-reads it when the CLI is relaunched, the sandbox when it is respawned.
 * A protocol session (ACP) follows one only through the session modes its
 * agent announced, and only the levels its provider maps to one of them
 * (`acpSessionModeStatus`). `none` runs everything unguarded whatever we write.
 */
function switchableBackend(backend: string, missionId: string): boolean {
  const model = catalogBackend(backend)?.permissionModel;
  if (model === 'mcp-bridge' || model === 'sandbox') return true;
  return model === 'protocol' && acpSessionModeStatus(missionId, null) !== null;
}

/** The level an ACP session was asked for: the mission's, else the agent's own, as the driver reads it. */
function sessionLevelOf(mission: MissionRow, cfg: AgentConfig): string | null {
  return mission.permission_mode_override || cfg.permission_mode || null;
}

/**
 * Whether the mission's agent takes a new level within its running session
 * (an ACP agent that announced its modes): the runner then sends the next
 * message as it is, the driver selecting the mode first, instead of
 * relaunching the process (`permissionModeStale` in `agent.ts`).
 */
export function missionPermissionFollowsInSession(missionId: string): boolean {
  const mission = dbApi.getMission(missionId);
  if (!mission) return false;
  const backend = backendOf(mission, agentConfigOf(mission));
  return catalogBackend(backend)?.permissionModel === 'protocol' && acpSessionModeStatus(missionId, null) !== null;
}

export function missionPermissionState(
  missionId: string,
  authority: OverrideAuthority,
): MissionPermissionState | null {
  const mission = dbApi.getMission(missionId);
  if (!mission) return null;
  const cfg = agentConfigOf(mission);
  const backend = backendOf(mission, cfg);
  const fromMission = mission.permission_mode_override;
  const configured = canonicalPermissionMode(fromMission || cfg.permission_mode || 'default');
  const source = fromMission ? 'mission' : cfg.permission_mode ? 'agent' : 'default';
  const entry = catalogBackend(backend);
  // A sandbox's workspace-write rung is named `auto` only where the provider has
  // a judge behind it; without one it is `acceptEdits` (`AUTO_MODE_FALLBACK`).
  const ladder: readonly string[] = entry?.permissionModel === 'sandbox'
    ? [...new Set(SANDBOX_LADDER.map((m) => resolvedPermissionModeFor(backend, m) ?? m))]
    : BRIDGE_LADDER;
  // A rung the backend would run as another one is not a choice.
  const supported = supportedPermissionModesOf(backend);
  const level = effectiveLevel(configured, backend);
  // Fail-closed on a protocol session: only a level whose agent mode the session announced.
  const session = entry?.permissionModel === 'protocol' ? acpSessionModeStatus(missionId, sessionLevelOf(mission, cfg)) : null;
  const reachable: readonly string[] | null = session ? session.reachable : null;
  return {
    // The same rounding the permission ceiling applies: showing the label
    // would name a level the sandbox does not have (a tester read
    // `acceptEdits` on the agent and a mode the mission did not run in).
    // Then the backend's own name for it: the ceiling ranks a sandbox's
    // workspace-write as `auto`, a provider without a judge calls it `acceptEdits`.
    mode: resolvedPermissionModeFor(backend, level) ?? level,
    configured,
    source,
    backend,
    switchable: switchableBackend(backend, missionId),
    choices: ladder.filter((m) => (!supported || supported.includes(m))
      && (!reachable || reachable.includes(m))
      && permissionModeRefusal(m, authority, backend) === null),
    ...(session ? { agentMode: { mode: session.agentMode, status: session.status } } : {}),
  };
}

/** Whether the backend serving `missionId` can take a new level mid-mission. */
export function missionPermissionSwitchable(missionId: string): boolean {
  const mission = dbApi.getMission(missionId);
  if (!mission) return false;
  return switchableBackend(backendOf(mission, agentConfigOf(mission)), missionId);
}

/**
 * On a switchable backend, whether `mode` can reach its agent. Every level can
 * where it is applied at launch; on a protocol session, only one whose agent
 * mode the session announced: any other would be stored and shown while the
 * agent kept running in its own.
 */
export function missionPermissionReachable(missionId: string, mode: string): boolean {
  const mission = dbApi.getMission(missionId);
  if (!mission) return false;
  const backend = backendOf(mission, agentConfigOf(mission));
  if (catalogBackend(backend)?.permissionModel !== 'protocol') return true;
  const session = acpSessionModeStatus(missionId, null);
  return !!session && (session.reachable as readonly string[]).includes(mode);
}
