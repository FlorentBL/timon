/**
 * What each mission's ACP session says of its own modes, for the daemon: the
 * composer's permission selector reads it to know whether a new level can reach
 * the agent mid-mission (`mission-permission-mode.ts`), and the runner to know
 * that such a level needs no relaunch (the driver selects it before the next
 * turn, `AcpDriverOptions.sessionModeNow`).
 *
 * Fed by the sessions of a provider that declares a `sessionModes` table
 * (`defineProvider`), and only by the mission's current session. Dropped when a
 * new session opens (until it reports), when the current one closes (the agent
 * exited) and when the mission lets go of its backend (`lifecycle.dispose`). In
 * memory only, and fail-closed: until a session has opened in this daemon and
 * announced its modes, nothing is known and no level is offered.
 *
 * The level itself is read from the daemon through `setAcpPermissionModeSource`:
 * the SDK's copy of the ACP runtime is declared only, so this module needs no twin.
 */
import { PERMISSION_MODES, type PermissionMode } from '../permission-models.js';
import type { AcpSessionModeState } from './driver.js';

type Live = {
  /** The agent mode ids a permission mode maps to, in order of preference. */
  readonly ids: (mode: string | null) => readonly string[] | null;
  readonly state: AcpSessionModeState;
};

const live = new Map<string, Live>();

/**
 * The mission's permission mode as it stands now, read before each turn of an
 * ACP session. Unset = the launch's own, and a session never switches.
 */
let permissionModeSource: (missionId: string) => string | null = () => null;

export function setAcpPermissionModeSource(source: (missionId: string) => string | null): void {
  permissionModeSource = source;
}

export function acpPermissionModeOf(missionId: string): string | null {
  try {
    return permissionModeSource(missionId);
  } catch {
    return null;
  }
}

/**
 * What a session reported (`AcpDriverOptions.onSessionModes`), with the ids
 * each permission mode maps to (`ids`, the provider's `sessionModeFor`).
 */
export function recordAcpSessionModes(
  missionId: string, ids: (mode: string | null) => readonly string[] | null, state: AcpSessionModeState,
): void {
  if (state.announced.length === 0) live.delete(missionId);
  else live.set(missionId, { ids, state });
}

export function forgetAcpSessionModes(missionId: string): void {
  live.delete(missionId);
}

export type AcpSessionModeStatus = {
  /** The permission modes whose agent mode the session announced: the only
   *  levels a change can carry to the agent. */
  readonly reachable: readonly PermissionMode[];
  /** The agent's own mode the session runs, as far as it is known. */
  readonly agentMode: string | null;
  /** `pending`: `mode` was asked after the session's last turn began, and is
   *  selected before the next one. `refused`: the agent did not take it (not
   *  announced, or refused) and keeps `agentMode`. */
  readonly status: 'applied' | 'pending' | 'refused';
};

/**
 * Where the session of `missionId` stands against the permission mode `mode`.
 * Null = no session of a provider with a table has announced modes here: no
 * level can reach that agent mid-mission.
 */
export function acpSessionModeStatus(missionId: string, mode: string | null): AcpSessionModeStatus | null {
  const entry = live.get(missionId);
  if (!entry) return null;
  const { ids, state } = entry;
  const reachable = PERMISSION_MODES.filter((m) => ids(m)?.some((id) => state.announced.includes(id)));
  if (reachable.length === 0) return null;
  const wanted = (ids(mode) ?? []).join('\n');
  const status = wanted !== state.requested.join('\n') ? 'pending' : state.applied ? 'applied' : 'refused';
  return { reachable, agentMode: state.current, status };
}
