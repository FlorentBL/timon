/**
 * The team a mission is held to: the one rule `teamVisibleAgents` filters the
 * live list with and `users/team-access.ts` applies to every route naming an
 * agent. A leaf module, so `agent.ts` and the users layer share it without a cycle.
 */
import { canonicalAgentName, loadConfig } from './agent-config.js';
import { dbApi } from './db.js';

/** The team a mission is held to, and the agents it reaches whatever their team. */
export type TeamScope = { team: string; keep: ReadonlySet<string> };

/**
 * The team boundary of the mission `missionId`, or null when it has none (no
 * mission, an agent outside any team, an agent gone since). The mission read is
 * the CALLER'S OWN mission, resolved from the token bound to it, so it does not
 * go through `scopedDb`.
 *
 * `keep` holds the two exemptions `sendAgentMessage` keeps open: the pilot that
 * launched the mission and the agent the caller reports to. Without them a
 * teamed agent could not name who to report to.
 */
export function missionTeamScope(missionId: string | null | undefined): TeamScope | null {
  if (!missionId) return null;
  const mission = dbApi.getMission(missionId);
  if (!mission) return null;
  let self: ReturnType<typeof loadConfig>;
  try {
    self = loadConfig(mission.agent_name);
  } catch {
    return null; // an agent deleted or unreadable: nothing to bound it with
  }
  const team = self.team ?? null;
  if (!team) return null;
  // Canonicalised like `sendAgentMessage` does: a pilot named with another
  // case would drop out of the exemption it exists to keep.
  const keep = new Set<string>([canonicalAgentName(mission.agent_name)]);
  if (mission.parent_agent) keep.add(canonicalAgentName(mission.parent_agent));
  if (self.reports_to) keep.add(canonicalAgentName(self.reports_to));
  return { team, keep };
}
