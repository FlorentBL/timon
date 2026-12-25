/**
 * Downloads the TEXT of an install script a person pasted, so that the window
 * can look for the MCP server it declares (`POST /api/mcp/script`).
 *
 * The script is data: it is held in memory, handed back, and never run nor
 * written to disk. Public https addresses only, for everybody, judged again at
 * each redirect and pinned to the answers that were judged. No failure repeats
 * the address: a path or a query may carry a key.
 */
import { assertMcpLiteralAllowed, mcpPinnedLookup } from './mcp-url-guard.js';
import { DestinationRefusedError, guardedFetch } from './plugins/net-guard.js';

export type McpScriptErrorCode = 'address_refused' | 'unreachable' | 'not_found' | 'timeout' | 'too_large' | 'not_text';
export type McpScriptResult =
  | { ok: true; text: string }
  | { ok: false; error: { code: McpScriptErrorCode; message: string } };

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;

class ScriptFailure extends Error {
  constructor(readonly code: McpScriptErrorCode, message: string) { super(message); }
}

/** The body, given up as soon as it is over the limit: the size counted is the decompressed one. */
async function readBody(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new ScriptFailure('too_large', 'the script is larger than 256 KB');
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new ScriptFailure('not_text', 'the address does not answer with text');
  }
  if (text.includes('\0')) throw new ScriptFailure('not_text', 'the address does not answer with text');
  return text;
}

export async function readMcpScript(input: { url: string; /** The caller gave up. */ signal?: AbortSignal }): Promise<McpScriptResult> {
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(input.signal ? [input.signal] : [])]);
  try {
    const res = await guardedFetch(input.url, { headers: { accept: 'text/plain, */*;q=0.8', 'user-agent': 'timon' }, signal }, {
      destination: (url) => {
        if (url.protocol !== 'https:') throw new DestinationRefusedError('https only');
        assertMcpLiteralAllowed(url.hostname);
        return { allowPrivateNetwork: false };
      },
      lookup: mcpPinnedLookup,
      maxRedirects: 5,
      idleMs: TIMEOUT_MS,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new ScriptFailure('not_found', `the address answered an error (${res.status})`);
    }
    return { ok: true, text: await readBody(res) };
  } catch (err) {
    const failure = err instanceof ScriptFailure ? err
      : signal.aborted ? new ScriptFailure('timeout', 'no answer in time')
        : err instanceof DestinationRefusedError && !/does not resolve$/.test(err.message)
          ? new ScriptFailure('address_refused', 'only a public https address can be read')
          : new ScriptFailure('unreachable', 'the address cannot be reached');
    return { ok: false, error: { code: failure.code, message: failure.message } };
  }
}
