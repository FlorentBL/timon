/**
 * What the card of a canvas node says about the agent's activity, in words:
 * "Idle", "Working on <mission>". The node's ring carries the colour; the
 * card names the state and the mission behind it.
 */
import type { ActiveState } from '@/lib/agent-state';
import { t } from '@/lib/i18n';

export type AgentCardState = {
  state: ActiveState;
  /** The mission the state is about, by the name the missions lists give it; null when idle or untitled. */
  mission: string | null;
};

/** The message key and its variables, kept apart so a test reads the rule without a locale. */
export function agentCardStateMessage({ state, mission }: AgentCardState): { key: string; vars?: Record<string, string> } {
  const title = mission?.replace(/\s+/g, ' ').trim() || null;
  if (state === 'idle') return { key: 'agentsPage.card.state.idle' };
  return title
    ? { key: `agentsPage.card.state.${state}On`, vars: { mission: title } }
    : { key: `agentsPage.card.state.${state}` };
}

export function agentCardStateLabel(card: AgentCardState): string {
  const { key, vars } = agentCardStateMessage(card);
  return t(key, vars);
}
