/**
 * The words a line of state is read in. `Signal` is the one sentence the
 * panel shows for the code index, git and the containers, in the card's
 * words (`agentsGrid.*`); `PastilleTone` the colour the card gave each of
 * them, which a line's picto takes.
 */

import type { ProjectSignalLineTone } from '@/components/project-signal/signal-line';

export type SignalTone = 'ok' | 'idle' | 'warn' | 'alert';
export type Signal = { tone: SignalTone; text: string };

/**
 * The colour of one signal. `neutral` says nothing is expected there (no
 * folder, not a repository, a project asleep); `null` shows nothing.
 */
export type PastilleTone = 'ok' | 'neutral' | 'warn' | 'alert';

/** A pastille's colour on a line's picto: only what waits for someone stands out. */
export function lineTone(tone: PastilleTone): ProjectSignalLineTone {
  return tone === 'warn' ? 'attention' : tone === 'alert' ? 'broken' : tone;
}
