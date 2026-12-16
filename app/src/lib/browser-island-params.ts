import type { IslandParams } from '@/lib/island-tree';
import { isValidAgentName, normalizeAgentName } from './agent-name-rule';

/** `{ agent, display }`. A `profile` handed by a source is dropped: the daemon
 *  resolves it from the agent (`components/browser-island.tsx`). So is a
 *  `mission`, which saved layouts and older proposals still carry: the view
 *  follows the conversation the chat shows, never one kept in a layout. Kept
 *  apart from the island so registering it does not load the browser view. */
export function parseBrowserIslandParams(raw: unknown): IslandParams | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { agent: rawAgent, display } = raw as Record<string, unknown>;
  // The daemon's own rule for an agent name, in NFC as it stores them.
  const agent = typeof rawAgent === 'string' ? normalizeAgentName(rawAgent) : '';
  if (!isValidAgentName(agent)) return null;
  return {
    agent,
    display: display === 'mobile' || display === 'desktop' ? display : 'auto',
  };
}
