import { spokenAnswer } from './bridge';

/** The part of a chat message the relay reads. An agent bubble streamed in
 *  live keeps its prose as markdown in `text` and leaves `content` empty:
 *  `content` only carries HTML built elsewhere (a voice bubble, a notice). */
export type RelayMessage = { id: string; role: string; voice?: unknown; content: string; text?: readonly string[] };

/** How the relay turns a bubble into words: the agent's markdown into HTML,
 *  then HTML into plain text. */
export type RelayReader = {
  markdown: (text: readonly string[]) => string;
  plain: (html: string) => string;
};

/** The agent's written bubbles that appeared since `before`, joined as HTML.
 *  Voice bubbles are GPT-Live's own words: saying them back would echo. */
export function answerSince(
  messages: readonly RelayMessage[],
  before: ReadonlySet<string>,
  markdown: RelayReader['markdown'],
): string {
  return messages
    .filter((message) => message.role === 'agent' && !message.voice && !before.has(message.id))
    .map((message) => message.content + (message.text?.length ? markdown(message.text) : ''))
    .filter((html) => html.trim() !== '')
    .join('\n');
}

/** What GPT-Live is told about a delegated turn that just ended: its written
 *  answer, spoken-ready, or '' when the agent wrote nothing. */
export function delegationAnswer(
  messages: readonly RelayMessage[],
  before: ReadonlySet<string>,
  read: RelayReader,
): string {
  return spokenAnswer(answerSince(messages, before, read.markdown), read.plain);
}

/** An agent turn GPT-Live did not ask for, watched since it started. */
export type UndelegatedWatch = { before: ReadonlySet<string> } | null;

export type RelayInput = {
  live: boolean;
  thinking: boolean;
  /** A delegation is queued or running: its answer goes back through it. */
  delegationPending: boolean;
  messages: readonly RelayMessage[];
};

/**
 * Follows the agent turns that start without a voice delegation (a typed
 * message, an ask_user answer, a mission waking up) and yields their written
 * answer once the turn ends, for GPT-Live to hear. A delegation in flight
 * covers whatever turn runs meanwhile, so the watch is dropped rather than
 * relaying the same answer twice.
 */
export function relayStep(
  watch: UndelegatedWatch,
  input: RelayInput,
  read: RelayReader,
): { watch: UndelegatedWatch; relay: string | null } {
  if (!input.live || input.delegationPending) return { watch: null, relay: null };
  if (input.thinking) {
    return { watch: watch ?? { before: new Set(input.messages.map((message) => message.id)) }, relay: null };
  }
  if (!watch) return { watch: null, relay: null };
  // Nobody asked GPT-Live for this turn: a turn with nothing written stays silent.
  const text = delegationAnswer(input.messages, watch.before, read);
  return { watch: null, relay: text || null };
}
