/**
 * Relays an outside MCP client's requests to this app's own daemon: the MCP
 * endpoint (`/mcp`) and its OAuth steps (`/.well-known/oauth-*`,
 * `/oauth/register|token|revoke`). The web app is what a public address or a
 * tailnet name usually fronts (`public-docs/docs/installation/remote-access.md`),
 * so the one address a person pastes must work here too.
 *
 * A pass-through, narrowed on purpose:
 *  - always the LOCAL daemon: the address belongs to this machine, whatever
 *    machine the browser has active;
 *  - never the session cookie: these paths take a client's Bearer token or
 *    nothing, and the daemon refuses a cookie there anyway;
 *  - the host the client used travels as `X-Forwarded-Host` (and the scheme as
 *    `X-Forwarded-Proto` when a proxy in front said it), so the daemon names
 *    THIS origin in its metadata (`orchestrator/src/remote-mcp/origin.ts`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { localTarget } from '../machines/target';
import { MCP_CLIENT_HOST_HEADER, MCP_RELAY_PATH, relayHeaders } from './mcp-client-paths';

const RESPONSE_HEADERS = ['content-type', 'www-authenticate', 'cache-control', 'pragma', 'location', 'allow'] as const;
/** A tool call is small: the relay has no reason to carry the daemon's general 25 MB. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const OAUTH_WRITE_PATH = /^\/oauth\/(register|token|revoke)$/;

type RelayRequest = Pick<Request, 'method' | 'url' | 'headers' | 'signal'> & {
  body: ReadableStream<Uint8Array> | null;
};

async function readBody(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = stream.getReader();
  let bytes = new Uint8Array(0);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      const total = length + value.byteLength;
      if (total > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      if (total > bytes.byteLength) {
        // Grow one buffer so many tiny chunks cannot inflate memory with per-chunk overhead.
        const grown = new Uint8Array(Math.min(MAX_BODY_BYTES, Math.max(total, bytes.byteLength * 2)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value, length);
      length = total;
    }
  } finally {
    reader.releaseLock();
  }
}

function bodyTooLarge(): Response {
  return Response.json({ error: 'request body too large' }, { status: 413, headers: { 'cache-control': 'no-store' } });
}

export async function relayToDaemon(req: RelayRequest, path: string): Promise<Response> {
  const method = req.method.toUpperCase();
  let body: Uint8Array<ArrayBuffer> | null | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) {
      void req.body?.cancel().catch(() => {});
      return bodyTooLarge();
    }
    body = req.body ? await readBody(req.body) : new Uint8Array(0);
    if (body === null) return bodyTooLarge();
  }
  const search = new URL(req.url, 'http://localhost').search;
  let upstream: Response;
  try {
    upstream = await fetch(`${localTarget().url}${path}${search}`, {
      method, headers: relayHeaders(req.headers), body, signal: req.signal, redirect: 'manual', cache: 'no-store',
    });
  } catch {
    return Response.json({ error: 'Timon is not reachable right now' }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
  const headers = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

/**
 * Writes must reach the bounded reader before Next's proxy can clone and
 * buffer their bodies. Upstream authentication is the same as for the Next
 * relay routes: client bearer or public OAuth step, with no browser session.
 */
export function relayIncomingWrite(req: IncomingMessage, res: ServerResponse): Promise<void> | undefined {
  const pathname = req.url?.split('?', 1)[0]?.replace(/\/$/, '');
  if (!pathname) return undefined;
  if (req.method === 'POST' && OAUTH_WRITE_PATH.test(pathname)) return sendRelayResponse(req, res, pathname);
  if ((req.method === 'POST' || req.method === 'DELETE') && (pathname === '/mcp' || pathname === MCP_RELAY_PATH)) {
    return sendRelayResponse(req, res, '/mcp');
  }
}

async function sendRelayResponse(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  headers.delete(MCP_CLIENT_HOST_HEADER);
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  // Keep the socket alive long enough to send the 413 when the reader cancels.
  const chunks = req.iterator({ destroyOnReturn: false }) as AsyncIterableIterator<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await chunks.next();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    async cancel() {
      await chunks.return?.();
    },
  }, { highWaterMark: 0 });
  const response = await relayToDaemon({ method: req.method ?? '', url: req.url ?? '/', headers, body, signal: abort.signal }, path);
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (response.status === 413) res.setHeader('Connection', 'close');
  res.statusCode = response.status;
  if (response.body) await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), res);
  else res.end();
}
