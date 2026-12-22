/**
 * Pure half of the GPT-Live bridge: the spoken exchange grouped into turns,
 * which of those turns become a delegated request, and how the agent's answer
 * is cut down to what GPT-Live accepts.
 *
 * GPT-Live streams two transcripts — the user's words and what it actually
 * says — as bare fragments with no turn boundary (OpenAI, "Transcript
 * deltas"). A turn closes here when the other speaker takes the floor, or
 * after a silence: `TURN_GAP_MS` for the user, `VOICE_GAP_MS` for GPT-Live.
 *
 * In client delegation, `session.delegation.created` carries no task text,
 * only an id: the request is rebuilt from the user's turns heard since the
 * previous delegation. Those turns are therefore HELD, not journaled, until we
 * know their fate — a delegated turn becomes the mission's user message, and
 * journaling it too would show it twice. A held turn is journaled once
 * GPT-Live has answered it itself (its own turn closes without a delegation).
 *
 * A session opened through Codex (`blocks`) cuts differently: see
 * `appendToBlock`.
 */

import { closesNoise, isNoiseOnly, withoutNoises } from './noises';

/** GPT-Live accepts at most 500 tokens per append. ~3 characters a token in
 *  French keeps a margin; the full answer stays in the chat anyway. */
export const MAX_SPOKEN_CHARS = 1400;

/** Silence after which a user turn is over. */
export const TURN_GAP_MS = 1200;

/** Silence after which GPT-Live's own turn is over. Its transcript arrives at
 *  the pace of the audio, and the synthesis pauses well past `TURN_GAP_MS` on
 *  an identifier read out character by character: one answer then split into
 *  two bubbles. The user speaking still closes it at once. */
export const VOICE_GAP_MS = 6000;

function gap(speaker: VoiceSpeaker): number {
  return speaker === 'voice' ? VOICE_GAP_MS : TURN_GAP_MS;
}

/** GPT-Live is audibly talking: its turn is open AND a fragment came recently.
 *  An open voice turn alone is not enough, it outlives the speech by
 *  `VOICE_GAP_MS`. */
export function isSpeaking(state: VoiceTranscript, now: number): boolean {
  const turn = state.open.voice;
  return !!turn && now - turn.lastAt <= TURN_GAP_MS;
}

/** Spoken turns handed to the agent with a delegated request, at most. */
export const MAX_CONTEXT_TURNS = 12;
export const MAX_CONTEXT_CHARS = 4000;

/** `voice` is GPT-Live itself: its output transcript, what the user heard. */
export type VoiceSpeaker = 'user' | 'voice';

export type VoiceTurn = {
  id: string;
  speaker: VoiceSpeaker;
  /** Fragments concatenated exactly as received. */
  text: string;
  startMs: number | null;
  endMs: number | null;
  /** Local clock of the last fragment, for the silence rule. */
  lastAt: number;
  /** GPT-Live reading out an answer the agent already wrote in the thread:
   *  the chat shows the written one only. */
  relay?: boolean;
  /** Said by the voice over the user's sentence: not on screen, so that it
   *  cannot appear above what it answers. */
  hidden?: boolean;
  /** Said over a request now sent: its bubble goes after that message, so only
   *  the journal's echo may create it (see `journalAnchored`). */
  anchored?: boolean;
};

export type VoiceTranscript = {
  /** A session where both may talk at once: see `appendToBlock`. */
  blocks: boolean;
  open: { user: VoiceTurn | null; voice: VoiceTurn | null };
  /** Closed turns waiting to be journaled: user turns whose fate is not known
   *  yet and, with `blocks`, what the voice said over them. */
  held: VoiceTurn[];
  /** With `blocks`: voice turns ended while the user's sentence goes on. */
  aside: VoiceTurn[];
  /** Journaled turns since the last delegation: the agent never heard them. */
  recent: VoiceTurn[];
  /** Request of the previous delegation, reused when GPT-Live delegates
   *  twice on one utterance (a correction, a follow-up). */
  lastRequest: string;
  /** An agent answer was handed to GPT-Live and the user has not spoken
   *  since: whatever it says now is that answer read aloud. */
  relaying: boolean;
  /** Audio time at which the user was last heard, with `blocks`. */
  heardUntil: number | null;
  /** A sound transcribed on its own, kept in case the next words close it. */
  noise: string;
};

export type Fragment = { delta: string; startMs?: number | null; endMs?: number | null };

/** What a transition produced: turns to write into the mission, in order. */
export type Step = { state: VoiceTranscript; journal: VoiceTurn[] };

export function emptyTranscript(blocks = false): VoiceTranscript {
  return {
    blocks, open: { user: null, voice: null }, held: [], aside: [], recent: [], lastRequest: '',
    relaying: false, heardUntil: null, noise: '',
  };
}

/** Punctuation left at the head of a sentence cut in two. */
const ORPHAN_PUNCTUATION = /^[\s,.;:!?…]+/;

/** The words of a turn, as shown, written and sent. */
export function turnText(turn: VoiceTurn): string {
  return withoutNoises(turn.text).replace(/\s+/g, ' ').replace(ORPHAN_PUNCTUATION, '').trim();
}

/** Letters and digits only, to compare two transcriptions of the same words. */
function letters(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function other(speaker: VoiceSpeaker): VoiceSpeaker {
  return speaker === 'user' ? 'voice' : 'user';
}

function remember(recent: VoiceTurn[], turns: VoiceTurn[]): VoiceTurn[] {
  return [...recent, ...turns].slice(-MAX_CONTEXT_TURNS);
}

function shown(turn: VoiceTurn): VoiceTurn {
  if (!turn.hidden) return turn;
  const { hidden: _hidden, ...rest } = turn;
  return rest;
}

/** Writes everything settled so far, with `last` after it. */
function settle(state: VoiceTranscript, last: VoiceTurn[] = []): Step {
  const journal = [...state.held, ...state.aside, ...last].filter((turn) => !!turnText(turn)).map(shown);
  return { state: { ...state, held: [], aside: [], recent: remember(state.recent, journal) }, journal };
}

/** Nothing to write: no text, or a full stop alone said over the user. */
function empty(turn: VoiceTurn): boolean {
  return !turnText(turn) || (!!turn.hidden && !letters(turnText(turn)));
}

/** A user turn waits for its fate; a voice turn settles every held one,
 *  unless it was said over a sentence that still goes on. */
function close(state: VoiceTranscript, speaker: VoiceSpeaker): Step {
  const turn = state.open[speaker];
  if (!turn) return { state, journal: [] };
  const closed = { ...state, open: { ...state.open, [speaker]: null } };
  if (empty(turn)) return { state: closed, journal: [] };
  if (speaker === 'user') return { state: { ...closed, held: [...closed.held, turn] }, journal: [] };
  if (closed.open.user && turn.hidden) return { state: { ...closed, aside: [...closed.aside, turn] }, journal: [] };
  return settle(closed, [turn]);
}

function chain(first: Step, next: (state: VoiceTranscript) => Step): Step {
  const second = next(first.state);
  return { state: second.state, journal: [...first.journal, ...second.journal] };
}

function grow(turn: VoiceTurn, fragment: Fragment, now: number): VoiceTurn {
  return { ...turn, text: turn.text + fragment.delta, endMs: fragment.endMs ?? turn.endMs, lastAt: now };
}

function startTurn(state: VoiceTranscript, speaker: VoiceSpeaker, fragment: Fragment, now: number, newId: () => string): VoiceTurn {
  return {
    id: newId(),
    speaker,
    text: fragment.delta,
    startMs: fragment.startMs ?? null,
    endMs: fragment.endMs ?? null,
    lastAt: now,
    ...(speaker === 'voice' && state.relaying ? { relay: true } : {}),
  };
}

function withTurn(state: VoiceTranscript, speaker: VoiceSpeaker, turn: VoiceTurn): VoiceTranscript {
  return { ...state, open: { ...state.open, [speaker]: turn } };
}

/** Under this many letters, what the voice says over the user is an
 *  acknowledgement ("okay, I see"), not an answer. */
const ACK_MAX_LETTERS = 24;
/** A short answer is an answer once nobody has said anything for this long. */
export const REPLY_SILENCE_MS = 4000;
/** Audio silence before the voice answering a sentence that just ended. */
const REPLY_PAUSE_MS = 500;

/** The voice answered: the user's sentence is over, and goes before it. */
function publish(state: VoiceTranscript): VoiceTranscript {
  const block = state.open.user;
  if (!block) return state;
  const voice = state.open.voice;
  return {
    ...state,
    open: { user: null, voice: voice ? shown(voice) : null },
    held: [...state.held, block, ...state.aside.map(shown)],
    aside: [],
  };
}

function voiceTurnIsOver(state: VoiceTranscript, speaker: VoiceSpeaker, at: number | null, now: number): boolean {
  const voice = state.open.voice;
  if (!voice) return false;
  const paused = at === null || voice.endMs === null ? null : at - voice.endMs;
  // Audio that follows on is the same sentence, however late its words arrive.
  if (speaker === 'voice' && now - voice.lastAt > VOICE_GAP_MS) return paused === null || paused > TURN_GAP_MS;
  if (at === null || voice.endMs === null || paused === null) return false;
  if (speaker === 'user') return paused > TURN_GAP_MS;
  if (paused > TURN_GAP_MS && (state.heardUntil ?? -1) > voice.endMs) return true;
  // What it was saying when the user cut in is not its answer to them.
  const block = state.open.user;
  return !!block && !voice.hidden && paused > REPLY_PAUSE_MS && block.endMs !== null && block.endMs <= at;
}

/**
 * A Codex session: both may talk at once, and the user pauses at will. So
 * everything the user says is one turn, a block, until the voice really
 * answers, hands it over, or the call ends; the other one speaking ends
 * nothing by itself. Turns follow the audio times, not the arrival ones.
 */
function appendToBlock(state: VoiceTranscript, speaker: VoiceSpeaker, fragment: Fragment, now: number, newId: () => string): Step {
  const at = fragment.startMs ?? null;
  let step: Step = voiceTurnIsOver(state, speaker, at, now) ? close(state, 'voice') : { state, journal: [] };

  if (speaker === 'user') {
    const block = step.state.open.user;
    const said = { ...step.state, relaying: false, heardUntil: fragment.endMs ?? step.state.heardUntil };
    if (block) return { state: withTurn(said, 'user', grow(block, fragment, now)), journal: step.journal };
    // Going on without a real pause is the same sentence, even once the voice
    // talked over it and it went on screen.
    const last = [...said.held].reverse().find((turn) => turn.speaker === 'user');
    if (last && at !== null && last.endMs !== null && at - last.endMs <= TURN_GAP_MS) {
      const held = said.held.map((turn) => (turn === last ? grow(turn, fragment, now) : turn));
      return { state: { ...said, held }, journal: step.journal };
    }
    // A new sentence: what was answered before it is not part of it.
    step = chain({ state: said, journal: step.journal }, (s) => settle(s));
    return { state: withTurn(step.state, 'user', startTurn(step.state, 'user', fragment, now, newId)), journal: step.journal };
  }

  const current = step.state.open.voice;
  const block = step.state.open.user;
  const turn = current
    ? grow(current, fragment, now)
    : {
        ...startTurn(step.state, 'voice', fragment, now, newId),
        ...(block && (at ?? 0) >= (block.startMs ?? 0) ? { hidden: true } : {}),
      };
  const next = withTurn(step.state, 'voice', turn);
  // Words alone do not make an answer while the user is still talking: it must
  // also run on after they stopped.
  const outlasts = !block || turn.endMs === null || block.endMs === null || turn.endMs - block.endMs > TURN_GAP_MS;
  const answers = turn.hidden && !turn.relay && outlasts && letters(turnText(turn)).length > ACK_MAX_LETTERS;
  return { state: answers ? publish(next) : next, journal: step.journal };
}

/** One transcript fragment. `newId` names the turn it opens, if it opens one. */
export function appendFragment(
  state: VoiceTranscript,
  speaker: VoiceSpeaker,
  fragment: Fragment,
  now: number,
  newId: () => string,
): Step {
  let from = state;
  let said = fragment;
  if (speaker === 'user') {
    // "[sniff" then "]Ok": the two halves are one annotation.
    if (closesNoise(from.noise, said.delta)) said = { ...said, delta: from.noise + said.delta };
    if (from.noise) from = { ...from, noise: '' };
    // A sound opens no turn; inside one, it goes when the turn is read.
    if (!from.open.user && isNoiseOnly(said.delta)) {
      return { state: { ...from, noise: /\]\s*$/.test(said.delta) ? '' : said.delta }, journal: [] };
    }
  }
  if (from.blocks) return appendToBlock(from, speaker, said, now, newId);
  let step = close(from, other(speaker));
  const current = step.state.open[speaker];
  if (current && now - current.lastAt > gap(speaker)) step = chain(step, (s) => close(s, speaker));
  // The user taking the floor ends the reading: GPT-Live's next words answer them.
  if (speaker === 'user' && step.state.relaying) step = { ...step, state: { ...step.state, relaying: false } };
  const open = step.state.open[speaker];
  const turn = open ? grow(open, said, now) : startTurn(step.state, speaker, said, now, newId);
  return { state: withTurn(step.state, speaker, turn), journal: step.journal };
}

/** An agent answer was just handed to GPT-Live. What it was saying before
 *  closes now, so the reading starts a turn of its own. */
export function startRelay(state: VoiceTranscript): Step {
  const step = close(state, 'voice');
  return { state: { ...step.state, relaying: true }, journal: step.journal };
}

/** A short answer only shows as one once it is followed by silence. Both then
 *  go on screen, and are journaled as any answered turn. */
function publishAnswered(state: VoiceTranscript, now: number): VoiceTranscript {
  const block = state.open.user;
  if (!block) return state;
  const reply = state.open.voice?.hidden ? state.open.voice : state.aside.at(-1);
  if (!reply || reply.relay || reply.lastAt < block.lastAt || now - reply.lastAt <= REPLY_SILENCE_MS) return state;
  return publish(state);
}

/** Clock tick: closes the turns that went silent. A block is not closed by
 *  its own silence: the user may just be looking for their words. */
export function closeIdle(state: VoiceTranscript, now: number): Step {
  let step: Step = { state: state.blocks ? publishAnswered(state, now) : state, journal: [] };
  for (const speaker of state.blocks ? ['voice'] as const : ['user', 'voice'] as const) {
    const turn = step.state.open[speaker];
    if (turn && now - turn.lastAt > gap(speaker)) step = chain(step, (s) => close(s, speaker));
  }
  return step;
}

/** End of session: everything still pending is part of the conversation. */
export function flushAll(state: VoiceTranscript): Step {
  const pending = [
    ...state.held,
    ...state.aside,
    ...[state.open.user, state.open.voice].filter((t): t is VoiceTurn => !!t && !empty(t)),
  ].filter((turn) => !!turnText(turn)).map(shown).sort((a, b) => (a.startMs ?? a.lastAt) - (b.startMs ?? b.lastAt));
  return { state: emptyTranscript(state.blocks), journal: pending };
}

/** Plain-text recap of the turns the agent never heard, newest kept first. */
export function voiceContext(turns: readonly VoiceTurn[]): string {
  const lines: string[] = [];
  let budget = MAX_CONTEXT_CHARS;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]!;
    const line = `${turn.speaker === 'user' ? 'User' : 'Voice assistant'}: ${turnText(turn)}`;
    if (line.length > budget) break;
    budget -= line.length;
    lines.unshift(line);
  }
  return lines.join('\n');
}

export type Delegation = {
  state: VoiceTranscript;
  /** The user's words that make up the request; empty if nothing was heard. */
  request: string;
  /** Earlier spoken exchanges, for the agent to know what "it" refers to. */
  context: string;
  /** Turns folded into the request: their live bubbles give way to the
   *  mission's user message. */
  consumed: VoiceTurn[];
  /** What the voice said over the request: these bubbles go after it. */
  over: VoiceTurn[];
};

function words(text: string): Array<{ word: string; end: number }> {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({ word: match[0].toLowerCase(), end: match.index + match[0].length }));
}

/** `announced` after `heard`, the words that end one and start the other said
 *  once; `null` when they share none there. */
function stitch(heard: string, announced: string): string | null {
  const head = words(heard);
  const tail = words(announced);
  let shared = Math.min(head.length, tail.length);
  while (shared > 0 && !tail.slice(0, shared).every((part, i) => part.word === head[head.length - shared + i]!.word)) shared -= 1;
  return shared > 0 ? `${heard}${announced.slice(tail[shared - 1]!.end)}` : null;
}

/** Share of the words heard that `announced` carries too, in the same order. */
function covered(heard: string, announced: string): number {
  const head = words(heard);
  const tail = words(announced);
  let row = new Array<number>(tail.length + 1).fill(0);
  for (const part of head) {
    const next = [0];
    tail.forEach((other, i) => next.push(part.word === other.word ? row[i]! + 1 : Math.max(row[i + 1]!, next[i]!)));
    row = next;
  }
  return head.length > 0 ? row[tail.length]! / head.length : 1;
}

/** Above this share, the announced text is the same speech transcribed anew. */
const SAME_SPEECH = 0.7;

/**
 * The delegation carries the request as the voice service cut it, often only
 * the end of what was said. Words heard are never dropped for it: the two are
 * joined, unless it is the same speech written anew, and then what was heard
 * is kept aside for the agent.
 */
function wholeRequest(heard: string, announced: string): { request: string; asHeard: string } {
  const head = letters(heard);
  const tail = letters(announced);
  const only = (request: string) => ({ request, asHeard: '' });
  if (!tail || head.includes(tail)) return only(heard);
  if (!head || tail.includes(head)) return only(announced);
  const joined = stitch(heard, announced);
  if (joined !== null) return only(joined);
  if (tail.length >= head.length && covered(heard, announced) >= SAME_SPEECH) return { request: announced, asHeard: heard };
  return only(`${heard} ${announced}`);
}

export function takeDelegation(state: VoiceTranscript, announced = ''): Delegation {
  const closed = close(state, 'user').state;
  const consumed = closed.held.filter((turn) => turn.speaker === 'user');
  const heard = consumed.map(turnText).filter(Boolean).join(' ');
  const whole = wholeRequest(heard, withoutNoises(announced).trim());
  const request = whole.request.replace(ORPHAN_PUNCTUATION, '') || state.lastRequest;
  const from = consumed[0]?.startMs ?? null;
  const over: VoiceTurn[] = [];
  const anchor = (turn: VoiceTurn): VoiceTurn => {
    const said = turn.speaker === 'voice' && !turn.relay
      && (turn.hidden || (consumed.length > 0 && from !== null && turn.startMs !== null && turn.startMs >= from));
    if (!said) return turn;
    const anchored = { ...shown(turn), anchored: true };
    over.push(anchored);
    return anchored;
  };
  const voice = closed.open.voice;
  return {
    state: {
      ...closed,
      open: { user: null, voice: voice ? anchor(voice) : null },
      held: closed.held.filter((turn) => turn.speaker === 'voice').map(anchor),
      aside: closed.aside.map(anchor),
      recent: [],
      lastRequest: request,
    },
    request,
    context: [voiceContext(closed.recent), whole.asHeard && `User (as heard): ${whole.asHeard}`].filter(Boolean).join('\n'),
    consumed,
    over,
  };
}

/** The request is in the thread: what the voice said over it is written after
 *  it. A turn still being said is written as it stands, and again once over. */
export function journalAnchored(state: VoiceTranscript): Step {
  const done = [...state.held, ...state.aside].filter((turn) => turn.anchored);
  const open = state.open.voice?.anchored ? [state.open.voice] : [];
  return {
    state: {
      ...state,
      held: state.held.filter((turn) => !turn.anchored),
      aside: state.aside.filter((turn) => !turn.anchored),
      recent: remember(state.recent, done),
    },
    journal: [...done, ...open].filter((turn) => !!turnText(turn)),
  };
}

/** Whether words transcribed late are already part of the request sent. */
export function alreadyAsked(state: VoiceTranscript, delta: string): boolean {
  return letters(state.lastRequest).includes(letters(withoutNoises(delta)));
}

/** Agent bubbles are HTML; GPT-Live wants plain prose, without code blocks it
 *  would read aloud character by character. */
export function spokenAnswer(html: string, plain: (html: string) => string): string {
  const withoutCode = html.replace(/<pre[\s\S]*?<\/pre>/gi, ' (code shown in the chat) ');
  const text = plain(withoutCode).replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_SPOKEN_CHARS) return text;
  const cut = text.slice(0, MAX_SPOKEN_CHARS);
  const sentence = cut.lastIndexOf('. ');
  return `${sentence > MAX_SPOKEN_CHARS / 2 ? cut.slice(0, sentence + 1) : cut}… (the rest is in the chat)`;
}
