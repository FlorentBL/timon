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

/** An agent answer read aloud has no bubble: the written one already says it. */
function hasBubble(turn: VoiceTurn): boolean {
  return !turn.relay && !!turnText(turn);
}

/** What newer turns change in the thread: nothing, only the words of a
 *  bubble, or which turns there are. */
export function turnsChange(before: readonly VoiceTurn[], after: readonly VoiceTurn[]): 'none' | 'words' | 'turns' {
  const same = before.length === after.length && before.every((turn, i) => {
    const now = after[i]!;
    return turn === now || (turn.id === now.id && !!turn.anchored === !!now.anchored && hasBubble(turn) === hasBubble(now));
  });
  if (!same) return 'turns';
  return before.some((turn, i) => turn.text !== after[i]!.text && hasBubble(turn)) ? 'words' : 'none';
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
    if (!hasBubble(turn)) continue;
    const content = render(turnText(turn));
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
