/**
 * What `codex app-server` tells a voice call, read through zod and reduced to
 * the few facts the daemon acts on. Pure: no process, no log.
 *
 * Two shapes announce a delegation and both are read: the raw handoff request
 * forwarded as `thread/realtime/itemAdded`, and the `turnInputAccepted` item of
 * the thread's realtime history.
 */
import { z } from 'zod';

const MAX_SDP_CHARS = 64_000;
const MAX_REQUEST_CHARS = 4_000;

const ThreadId = z.string().min(1).max(200);
const Id = z.string().min(1).max(200);

const Sdp = z.object({ threadId: ThreadId, sdp: z.string().min(1).max(MAX_SDP_CHARS) });
const Turn = z.object({ threadId: ThreadId, turn: z.object({ id: Id }) });
const Failure = z.object({ threadId: ThreadId, message: z.string() });
const Closed = z.object({ threadId: ThreadId, reason: z.string().nullable().optional() });
const Item = z.object({ threadId: ThreadId, item: z.object({ type: z.string().max(100) }).passthrough() });
const HandoffRequest = z.object({ handoff_id: Id, input_transcript: z.string().optional() });
const AcceptedInput = z.object({ handoffId: Id, input: z.string().optional() });

export type CodexNotice =
  | { kind: 'sdp'; threadId: string; sdp: string }
  /** The backing model started working: it must not. */
  | { kind: 'turn'; threadId: string; turnId: string }
  | { kind: 'delegation'; threadId: string; id: string; request: string }
  | { kind: 'failed'; threadId: string; message: string }
  | { kind: 'closed'; threadId: string; reason: string | null }
  /** A shape this reader does not know: its type only, never its content. */
  | { kind: 'unknown'; type: string };

/** Realtime notifications that carry nothing the daemon needs. */
const IGNORED_ITEMS = new Set([
  'realtimeSessionStarted', 'frame', 'transcriptSegment', 'bemItemPromoted', 'realtimeSessionClosed', 'sessionInputSaved',
]);

function safeType(type: string): string {
  return type.replace(/[^\w./-]/g, '?').slice(0, 80);
}

/** The user's words out of a delegated input, which Codex may wrap in tags. */
export function requestText(input: string): string {
  const tagged = /<input>([\s\S]*?)<\/input>/.exec(input);
  const text = tagged
    ? tagged[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    : input;
  return text.trim().slice(0, MAX_REQUEST_CHARS);
}

function itemNotice(method: string, params: unknown): CodexNotice | null {
  const parsed = Item.safeParse(params);
  if (!parsed.success) return { kind: 'unknown', type: safeType(method) };
  const { threadId, item } = parsed.data;
  if (item.type === 'handoff_request') {
    const handoff = HandoffRequest.safeParse(item);
    return handoff.success
      ? { kind: 'delegation', threadId, id: handoff.data.handoff_id, request: requestText(handoff.data.input_transcript ?? '') }
      : { kind: 'unknown', type: safeType(item.type) };
  }
  if (item.type === 'turnInputAccepted') {
    const accepted = AcceptedInput.safeParse(item);
    return accepted.success
      ? { kind: 'delegation', threadId, id: accepted.data.handoffId, request: requestText(accepted.data.input ?? '') }
      : { kind: 'unknown', type: safeType(item.type) };
  }
  return IGNORED_ITEMS.has(item.type) ? null : { kind: 'unknown', type: safeType(item.type) };
}

/** `null`: nothing to do (another subject, or a notification read elsewhere). */
export function readNotice(method: string, params: unknown): CodexNotice | null {
  switch (method) {
    case 'thread/realtime/sdp': {
      const parsed = Sdp.safeParse(params);
      return parsed.success ? { kind: 'sdp', ...parsed.data } : { kind: 'unknown', type: safeType(method) };
    }
    case 'turn/started': {
      const parsed = Turn.safeParse(params);
      return parsed.success
        ? { kind: 'turn', threadId: parsed.data.threadId, turnId: parsed.data.turn.id }
        : { kind: 'unknown', type: safeType(method) };
    }
    case 'thread/realtime/error': {
      const parsed = Failure.safeParse(params);
      return parsed.success ? { kind: 'failed', ...parsed.data } : { kind: 'unknown', type: safeType(method) };
    }
    case 'thread/realtime/closed': {
      const parsed = Closed.safeParse(params);
      return parsed.success
        ? { kind: 'closed', threadId: parsed.data.threadId, reason: parsed.data.reason ?? null }
        : { kind: 'unknown', type: safeType(method) };
    }
    case 'thread/realtime/itemAdded':
    case 'thread/realtime/item/completed':
      return itemNotice(method, params);
    default:
      return null;
  }
}

export type CodexFailure = 'usage_limit' | 'refused' | 'incompatible' | 'failed';

/** Which sentence the user gets for what the CLI or the service answered. */
export function classifyFailure(message: string, rpcCode: number | null = null): CodexFailure {
  if (/usage[ _-]?limit|rate[ _-]?limit|quota|\b429\b/i.test(message)) return 'usage_limit';
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|refused|not (?:allowed|available|eligible|enabled)/i.test(message)) return 'refused';
  if (rpcCode === -32601 || rpcCode === -32602 || /unknown variant|unknown field|missing field|method not found|requires experimentalApi|unexpected argument|unknown feature/i.test(message)) {
    return 'incompatible';
  }
  return 'failed';
}
