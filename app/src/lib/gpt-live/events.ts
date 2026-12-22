/**
 * Pure reading of the `oai-events` data channel, and which announcement of a
 * delegation counts.
 *
 * A session opened with an API key and one opened by the Codex CLI talk the
 * same family of events, but not certainly under the same names: each one is
 * read with and without its `session.` prefix. A name nobody knows is reported
 * as such, type only: its content may be what was said.
 */
import type { VoiceSpeaker } from './bridge';

export type ChannelEvent =
  | { kind: 'started' }
  | { kind: 'transcript'; speaker: VoiceSpeaker; delta: string; startMs: number | null; endMs: number | null }
  /** `target` is `null` when the event names none. */
  | { kind: 'delegation'; id: string; target: string | null }
  | { kind: 'closed' }
  | { kind: 'error'; message: string }
  | { kind: 'ignored' }
  | { kind: 'unknown'; type: string };

type Raw = {
  type?: unknown;
  delta?: unknown;
  start_ms?: unknown;
  end_ms?: unknown;
  delegation?: { id?: unknown; target?: unknown };
  delegation_id?: unknown;
  item?: { id?: unknown };
  error?: { message?: unknown };
};

/** Known and of no use here, under either spelling. */
const IGNORED = new Set([
  'created', 'updated', 'usage.updated', 'context.appended', 'commentary.appended', 'thinking.appended',
  'delegation.context.appended', 'input_audio.appended',
]);

function timeline(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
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
    case 'output_transcript.delta': {
      const delta = text(raw.delta);
      if (!delta) return { kind: 'ignored' };
      return {
        kind: 'transcript',
        speaker: name === 'input_transcript.delta' ? 'user' : 'voice',
        delta,
        startMs: timeline(raw.start_ms),
        endMs: timeline(raw.end_ms),
      };
    }
    case 'delegation.created': {
      const id = text(raw.delegation?.id) ?? text(raw.delegation_id) ?? text(raw.item?.id);
      return id ? { kind: 'delegation', id, target: text(raw.delegation?.target) } : unknown;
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
 * A Codex session announces a delegation on the data channel, to the daemon,
 * or both, and not under ids known to match. The channel is the reference: the
 * daemon's announcement only counts while the channel has never made one.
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
