/**
 * One `tools/call` on a remote MCP server over Streamable HTTP (MCP
 * 2025-06-18), made by the daemon for `ctx.google.callTool`.
 *
 * A session per call: `initialize`, `notifications/initialized`, the call,
 * then the session closed. Three round trips, but no session state to expire
 * or to share between plugins and accounts.
 *
 * The server may answer with JSON or an event stream; on a stream it may ask
 * the client something before the result (`elicitation/create`, `ping`). An
 * elicitation goes to the caller's handler and its answer is posted back in
 * the same session; with no handler (the client did not announce the
 * capability) it is declined.
 *
 * The bearer goes in the header only. Nothing the server writes is quoted in
 * an outcome: a status, a JSON-RPC code, or the result itself.
 */
import { BRAND } from '../../brand.js';

const PROTOCOL_VERSION = '2025-06-18';

/** A call that has not finished in this time is abandoned (an elicitation waits on its own clock). */
const CALL_TIMEOUT_MS = 120_000;

/** A server answer larger than this is refused: a tool result is text, not a download. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export type McpElicitRequest = {
  message: string;
  mode: 'form' | 'url';
  requestedSchema: Record<string, unknown> | null;
  url: string | null;
};

export type McpElicitAnswer = {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, unknown>;
};

export type McpToolResult = {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
  isError: boolean;
};

export type McpCallOutcome =
  | { kind: 'result'; result: McpToolResult }
  /** 401: the token is refused (expired, revoked). */
  | { kind: 'unauthorized' }
  /** 403 with `error="insufficient_scope"`: the token lacks a scope. */
  | { kind: 'insufficient_scope' }
  | { kind: 'http'; status: number }
  /** The server answered the call with a JSON-RPC error (unknown tool, bad arguments). */
  | { kind: 'rpc_error'; code: number }
  /** The server answered something that is not MCP, or too much of it. */
  | { kind: 'protocol' };

export type McpCallInput = {
  url: string;
  token: string;
  tool: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  /** Present: the client announces elicitation and hands each request here. */
  onElicitation?: (request: McpElicitRequest) => Promise<McpElicitAnswer>;
};

type JsonRpcMessage = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
};

class Stop extends Error {
  constructor(readonly outcome: McpCallOutcome) {
    super(outcome.kind);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refusal(res: Response): McpCallOutcome {
  if (res.status === 401) return { kind: 'unauthorized' };
  if (res.status === 403 && /insufficient_scope/i.test(res.headers.get('www-authenticate') ?? '')) {
    return { kind: 'insufficient_scope' };
  }
  return { kind: 'http', status: res.status };
}

/** Reads the body as text, refusing more than `MAX_BODY_BYTES`. */
async function* chunks(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) throw new Stop({ kind: 'protocol' });
      yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
    void res.body.cancel().catch(() => undefined);
  }
}

/**
 * Every JSON-RPC message of an answer, in order: the single object of a JSON
 * answer, or the `data` of each event of a stream. `onMessage` returns true
 * once it has what it waited for, which stops the reading.
 */
async function readMessages(res: Response, onMessage: (msg: JsonRpcMessage) => Promise<boolean>): Promise<boolean> {
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/event-stream')) {
    let buffer = '';
    for await (const text of chunks(res)) {
      buffer += text.replace(/\r\n/g, '\n');
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(data); } catch { throw new Stop({ kind: 'protocol' }); }
        if (isRecord(parsed) && await onMessage(parsed)) return true;
      }
    }
    return false;
  }
  if (type.includes('application/json')) {
    let text = '';
    for await (const part of chunks(res)) text += part;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Stop({ kind: 'protocol' }); }
    for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
      if (isRecord(msg) && await onMessage(msg)) return true;
    }
    return false;
  }
  return false;
}

function elicitRequestOf(params: unknown): McpElicitRequest {
  const p = isRecord(params) ? params : {};
  const mode = p.mode === 'url' ? 'url' : 'form';
  return {
    message: typeof p.message === 'string' ? p.message : '',
    mode,
    requestedSchema: mode === 'form' && isRecord(p.requestedSchema) ? p.requestedSchema : null,
    url: mode === 'url' && typeof p.url === 'string' ? p.url : null,
  };
}

function toolResultOf(result: unknown): McpToolResult | null {
  if (!isRecord(result) || !Array.isArray(result.content)) return null;
  return {
    content: result.content,
    ...(isRecord(result.structuredContent) ? { structuredContent: result.structuredContent } : {}),
    isError: result.isError === true,
  };
}

export async function callMcpTool(input: McpCallInput): Promise<McpCallOutcome> {
  const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let session: string | null = null;
  let protocol = PROTOCOL_VERSION;

  const post = (body: unknown): Promise<Response> => fetch(input.url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${input.token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': protocol } : {}),
    },
    body: JSON.stringify(body),
    signal,
    redirect: 'error',
  });

  /** Answers a request the server made in the middle of the call. */
  const answerServer = async (msg: JsonRpcMessage): Promise<void> => {
    let reply: Record<string, unknown>;
    if (msg.method === 'elicitation/create') {
      const answer = input.onElicitation ? await input.onElicitation(elicitRequestOf(msg.params)) : { action: 'decline' as const };
      reply = { jsonrpc: '2.0', id: msg.id, result: answer };
    } else if (msg.method === 'ping') {
      reply = { jsonrpc: '2.0', id: msg.id, result: {} };
    } else {
      reply = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
    }
    const res = await post(reply);
    void res.body?.cancel().catch(() => undefined);
  };

  try {
    const init = await post({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: input.onElicitation ? { elicitation: {} } : {},
        clientInfo: { name: BRAND.id, version: '1' },
      },
    });
    if (!init.ok) {
      void init.body?.cancel().catch(() => undefined);
      return refusal(init);
    }
    session = init.headers.get('mcp-session-id');
    let initialized = false;
    await readMessages(init, async (msg) => {
      if (msg.id !== 1) return false;
      if (isRecord(msg.result)) {
        initialized = true;
        if (typeof msg.result.protocolVersion === 'string') protocol = msg.result.protocolVersion;
      }
      return true;
    });
    if (!initialized) return { kind: 'protocol' };

    const notified = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    void notified.body?.cancel().catch(() => undefined);
    if (!notified.ok) return refusal(notified);

    const call = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: input.tool, arguments: input.args } });
    if (!call.ok) {
      void call.body?.cancel().catch(() => undefined);
      return refusal(call);
    }
    let outcome: McpCallOutcome = { kind: 'protocol' };
    await readMessages(call, async (msg) => {
      if (typeof msg.method === 'string' && msg.id !== undefined && msg.result === undefined && msg.error === undefined) {
        await answerServer(msg);
        return false;
      }
      if (msg.id !== 2) return false; // a notification, or the answer to another request
      if (isRecord(msg.error)) {
        outcome = { kind: 'rpc_error', code: typeof msg.error.code === 'number' ? msg.error.code : 0 };
        return true;
      }
      const result = toolResultOf(msg.result);
      outcome = result ? { kind: 'result', result } : { kind: 'protocol' };
      return true;
    });
    return outcome;
  } catch (err) {
    if (err instanceof Stop) return err.outcome;
    throw err;
  } finally {
    if (session) {
      const closing = session;
      // Best effort, unawaited: the result is already in hand, and a server
      // that keeps the session lets it expire anyway.
      void fetch(input.url, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${input.token}`, 'mcp-session-id': closing, 'mcp-protocol-version': protocol },
        signal: AbortSignal.timeout(5_000),
      }).then((r) => r.body?.cancel()).catch(() => undefined);
    }
  }
}
