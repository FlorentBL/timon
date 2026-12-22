/**
 * Pure reading of the `oai-events` data channel, and which announcement of a
 * delegation counts.
 *
 * A session opened with an API key and one opened by the Codex CLI talk two
 * dialects. The first sends `session.*` events with a `delta`, and a delegation
 * that is only an id. The second drops the prefix, sends each fragment as an
 * `*.added` item, and a delegation that carries the request. It also repeats
 * the same words as `turn.*` events, which are left aside: one source of words
 * only. A name nobody knows is reported as such, type only: its content may be
 * what was said.
 */
import type { VoiceSpeaker } from './bridge';

export type ChannelEvent =
  | { kind: 'started' }
  | { kind: 'transcript'; speaker: VoiceSpeaker; delta: string; startMs: number | null; endMs: number | null }
  /** `target` is `null` when the event names none. `request` is empty when the
   *  event only names the delegation; `offsetMs` places it on the timeline the
   *  transcripts are stamped with. */
  | { kind: 'delegation'; id: string; target: string | null; request: string; offsetMs: number | null }
  | { kind: 'closed' }
  | { kind: 'error'; message: string }
  | { kind: 'ignored' }
  | { kind: 'unknown'; type: string };

type Raw = {
  type?: unknown;
  delta?: unknown;
  start_ms?: unknown;
  end_ms?: unknown;
  offset_ms?: unknown;
  delegation?: { id?: unknown; target?: unknown };
  item?: { id?: unknown; text?: unknown; target?: unknown; content?: unknown };
  error?: { message?: unknown };
};

/** Known and of no use here, with or without the `session.` prefix. */
const IGNORED = new Set([
  'created', 'updated', 'usage.updated', 'context.appended', 'commentary.appended', 'thinking.appended',
  'delegation.context.appended', 'input_audio.appended',
  // The words of the `*.added` fragments again, grouped by turn.
  'turn.created', 'turn.delta', 'turn.done',
]);

function timeline(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** The words of a delegation item's content. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' ? text((part as { text?: unknown }).text) ?? '' : ''))
    .join(' ')
    .trim();
}

export function readChannelEvent(data: string): ChannelEvent {
  let raw: Raw;
  try {
    const parsed: unknown = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object') return { kind: 'ignored' };
    raw = parsed as Raw;
  } catch {
    return { kind: 'ignored' };
  }
  const type = text(raw.type);
  if (!type) return { kind: 'ignored' };
  const name = type.startsWith('session.') ? type.slice('session.'.length) : type;
  const unknown: ChannelEvent = { kind: 'unknown', type: type.replace(/[^\w./-]/g, '?').slice(0, 80) };
  switch (name) {
    case 'started':
      return { kind: 'started' };
    case 'closed':
      return { kind: 'closed' };
    case 'input_transcript.delta':
    case 'input_transcript.added':
    case 'output_transcript.delta':
    case 'output_transcript.added': {
      const delta = name.endsWith('.added') ? text(raw.item?.text) : text(raw.delta);
      if (!delta) return { kind: 'ignored' };
      return {
        kind: 'transcript',
        speaker: name.startsWith('input_') ? 'user' : 'voice',
        delta,
        startMs: timeline(raw.start_ms),
        endMs: timeline(raw.end_ms),
      };
    }
    case 'delegation.created': {
      const id = text(raw.delegation?.id) ?? text(raw.item?.id);
      if (!id) return unknown;
      return {
        kind: 'delegation',
        id,
        target: text(raw.delegation?.target) ?? text(raw.item?.target),
        request: contentText(raw.item?.content),
        offsetMs: timeline(raw.offset_ms),
      };
    }
    case 'error':
      return { kind: 'error', message: text(raw.error?.message) ?? 'unknown error' };
    default:
      return IGNORED.has(name) ? { kind: 'ignored' } : unknown;
  }
}

/** Two sources announcing one delegation do so within this. */
const SAME_DELEGATION_MS = 10_000;

/**
 * A Codex session announces a delegation on the data channel and to the
 * daemon, under the same id. The channel is the reference: the daemon's
 * announcement only counts while the channel has never made one.
 */
export function createDelegationGate() {
  const seen = new Set<string>();
  let channelSpeaks = false;
  let daemonAt = Number.NEGATIVE_INFINITY;
  return {
    /** The user spoke: what comes next is a new request. */
    heard(): void {
      daemonAt = Number.NEGATIVE_INFINITY;
    },
    fromChannel(id: string, now: number): boolean {
      channelSpeaks = true;
      if (seen.has(id) || now - daemonAt < SAME_DELEGATION_MS) return false;
      seen.add(id);
      return true;
    },
    fromDaemon(id: string, now: number): boolean {
      if (channelSpeaks || seen.has(id)) return false;
      seen.add(id);
      daemonAt = now;
      return true;
    },
  };
}
