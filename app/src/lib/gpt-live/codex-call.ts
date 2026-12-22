/**
 * The daemon side of a voice call opened through the Codex CLI: what the page
 * asks of `/api/ui/gpt-live/codex/*`. Audio and the data channel stay the
 * browser's; answers, notes and the hang-up go through the daemon.
 */
const BASE = '/api/ui/gpt-live/codex';
/** After a failed poll. */
const RETRY_MS = 1_000;
/** Consecutive failed polls before the call is given up. */
const MAX_FAILURES = 5;

type Fetcher = typeof fetch;

export type CodexStart =
  | { ok: true; callId: string; sdp: string }
  | { ok: false; status: number; body: unknown };

export async function startCodexCall(
  input: { sdp: string; instructions: string; history: unknown },
  fetcher: Fetcher = fetch,
): Promise<CodexStart> {
  const res = await fetcher(`${BASE}/calls`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { callId?: unknown; sdp?: unknown };
  return res.ok && typeof body.callId === 'string' && typeof body.sdp === 'string'
    ? { ok: true, callId: body.callId, sdp: body.sdp }
    : { ok: false, status: res.status, body };
}

export type CodexCallHandlers = {
  delegation: (id: string, request: string) => void;
  /** The daemon ended the call, or cannot be reached; `error` is its reason. */
  ended: (error: unknown) => void;
};

type Poll = {
  events?: Array<{ seq?: unknown; type?: unknown; id?: unknown; request?: unknown }>;
  ended?: { error?: unknown } | null;
};

/** Asks for the call's events until it ends or `signal` aborts. The asking is
 *  also what keeps the call alive on the daemon. */
export async function watchCodexCall(
  callId: string,
  handlers: CodexCallHandlers,
  signal: AbortSignal,
  fetcher: Fetcher = fetch,
  retryMs = RETRY_MS,
): Promise<void> {
  let after = 0;
  let failures = 0;
  while (!signal.aborted) {
    let body: Poll;
    try {
      const res = await fetcher(`${BASE}/calls/${encodeURIComponent(callId)}/events?after=${after}`, { cache: 'no-store', signal });
      const answer: unknown = await res.json();
      // Gone for good: asking again would not bring it back.
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        if (!signal.aborted) handlers.ended(answer);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      body = answer as Poll;
    } catch {
      if (signal.aborted) return;
      failures += 1;
      if (failures >= MAX_FAILURES) { handlers.ended(null); return; }
      await new Promise((resolve) => setTimeout(resolve, retryMs));
      continue;
    }
    failures = 0;
    if (signal.aborted) return;
    for (const event of body.events ?? []) {
      if (typeof event.seq === 'number') after = Math.max(after, event.seq);
      if (event.type === 'delegation' && typeof event.id === 'string') {
        handlers.delegation(event.id, typeof event.request === 'string' ? event.request : '');
      }
    }
    if (body.ended) { handlers.ended(body.ended.error ?? null); return; }
  }
}

async function post(callId: string, path: string, body: unknown, fetcher: Fetcher): Promise<void> {
  try {
    await fetcher(`${BASE}/calls/${encodeURIComponent(callId)}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // Sent as the page leaves the screen: it must still go out.
      keepalive: path === 'visibility',
    });
  } catch { /* the answer stays written in the chat */ }
}

/** `answer` is said aloud, `note` only informs the voice. With `delegationId`,
 *  the daemon drops an answer it already took to the voice itself. */
export async function sayInCodexCall(
  callId: string,
  text: string,
  kind: 'answer' | 'note',
  delegationId?: string,
  fetcher: Fetcher = fetch,
): Promise<void> {
  await post(callId, 'speech', { text: text.slice(0, 4_000), kind, ...(delegationId ? { delegationId } : {}) }, fetcher);
}

/** Names the mission working on a delegation: the daemon then answers it even
 *  if this page is frozen. */
export async function expectCodexAnswer(
  callId: string,
  expected: { delegationId: string; missionId: string; request: string; fallback: string },
  fetcher: Fetcher = fetch,
): Promise<void> {
  await post(callId, 'delegations', { ...expected, request: expected.request.slice(0, 20_000) }, fetcher);
}

/** A page off screen is slowed or frozen: the daemon waits longer for it. */
export async function setCodexHidden(callId: string, hidden: boolean, fetcher: Fetcher = fetch): Promise<void> {
  await post(callId, 'visibility', { hidden }, fetcher);
}

/** `keepalive`: still sent while the page is being closed. */
export function endCodexCall(callId: string, fetcher: Fetcher = fetch): void {
  void fetcher(`${BASE}/calls/${encodeURIComponent(callId)}`, { method: 'DELETE', keepalive: true })
    .catch(() => { /* the daemon ends a call nobody asks about */ });
}
