/**
 * Which mission a Telegram message belongs to. Pure, so the three outcomes
 * (same mission, `/new`, inactivity delay) are tested without a database.
 */

/** Minutes without a message after which the next one opens a new mission.
 *  30 min: long enough to bridge a pause in a live exchange (reading, a
 *  meeting, a coffee), short enough that a message the next morning is not
 *  silently glued to yesterday's unrelated topic. Configurable per channel. */
export const DEFAULT_IDLE_MINUTES = 30;

export type Conversation = { mission_id: string; agent: string; last_at: number };

export type TurnDecision =
  | { kind: 'reset'; rest: string }
  | { kind: 'continue'; missionId: string }
  | { kind: 'new'; reason: 'no-mission' | 'idle' | 'agent-changed' };

/** `/new`, `/new@MyBot`, optionally followed by the first words of the new
 *  conversation. A command addressed to another bot of the same group is not
 *  ours (`botName` known and different). */
export function parseNewCommand(text: string, botName?: string): { rest: string } | undefined {
  const match = text.trim().match(/^\/new(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/i);
  if (!match) return;
  if (match[1] && botName && match[1].toLowerCase() !== botName.toLowerCase()) return;
  return { rest: (match[2] ?? '').trim() };
}

export function idleLimitMs(minutes: number | undefined): number {
  const value = minutes ?? DEFAULT_IDLE_MINUTES;
  return Number.isFinite(value) && value > 0 ? value * 60_000 : 0; // 0 = never expires
}

export function decideTurn(input: {
  text: string;
  agent: string;
  conversation: Conversation | undefined;
  now: number;
  idleMinutes?: number;
  botName?: string;
}): TurnDecision {
  const command = parseNewCommand(input.text, input.botName);
  if (command) return { kind: 'reset', rest: command.rest };
  const conv = input.conversation;
  if (!conv) return { kind: 'new', reason: 'no-mission' };
  // An `@tag` routed to another agent cannot continue this agent's mission.
  if (conv.agent !== input.agent) return { kind: 'new', reason: 'agent-changed' };
  const limit = idleLimitMs(input.idleMinutes);
  if (limit > 0 && input.now - conv.last_at > limit) return { kind: 'new', reason: 'idle' };
  return { kind: 'continue', missionId: conv.mission_id };
}
