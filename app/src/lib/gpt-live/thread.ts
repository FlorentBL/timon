/**
 * The spoken turns in a chat thread: the bubbles of the call in progress and
 * those of the journal, which replays on reload, land on the same ids.
 */
import { turnText, type VoiceSpeaker, type VoiceTurn } from './bridge';

export type ThreadBubble = { id: string; role: 'user' | 'agent'; voice: VoiceSpeaker; content: string };

/** The bubble of a spoken turn, filled in by the thread with its time. */
export function voiceBubble(id: string, speaker: VoiceSpeaker, content: string): ThreadBubble {
  return { id, role: speaker === 'user' ? 'user' : 'agent', voice: speaker, content };
}

/** The turns on screen right now, drawn or updated where they began. */
export function withLiveTurns<M extends { id: string; content: string }>(
  messages: M[],
  turns: readonly VoiceTurn[],
  render: (text: string) => string,
  create: (bubble: ThreadBubble) => M,
): M[] {
  let next = messages;
  for (const turn of turns) {
    // Read-aloud agent answer: the written bubble above already says it.
    const words = turnText(turn);
    if (turn.relay || !words) continue;
    const content = render(words);
    const at = next.findIndex((message) => message.id === turn.id);
    if (at >= 0) {
      if (next[at]!.content !== content) next = next.map((message, i) => (i === at ? { ...message, content } : message));
      // Said over a request: it has no place until the journal gives it one.
    } else if (!turn.anchored) {
      next = [...next, create(voiceBubble(turn.id, turn.speaker, content))];
    }
  }
  return next;
}

/** A turn read back from the journal: its place is the event's, and a second
 *  writing of the same turn only completes it. */
export function withJournaled<M extends { id: string; content: string }>(
  messages: M[],
  id: string,
  content: string,
  create: () => M,
): M[] {
  return messages.some((message) => message.id === id)
    ? messages.map((message) => (message.id === id ? { ...message, content } : message))
    : [...messages, create()];
}

/** A request became the mission's message: the bubbles of its words go, and
 *  so do those said over it, which the journal puts back after it. */
export function withoutDelegated<M extends { id: string }>(
  messages: M[],
  delegation: { consumed: readonly VoiceTurn[]; over: readonly VoiceTurn[] },
): M[] {
  const gone = new Set([...delegation.consumed, ...delegation.over].map((turn) => turn.id));
  return messages.some((message) => gone.has(message.id)) ? messages.filter((message) => !gone.has(message.id)) : messages;
}
