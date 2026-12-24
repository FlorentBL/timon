/**
 * Talks to an MCP server nobody has saved yet: `initialize`, then `tools/list`,
 * and either the tools or a classified failure (`POST /api/mcp/check`).
 *
 * Nothing is kept: the process of a stdio server runs inside the mission fence
 * with a minimal environment and a temporary folder that is its working folder
 * and its package cache, all removed afterwards. No answer quotes a secret, and
 * nothing a server prints on stderr is read.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { packageCacheEnv } from './backends/package-cache-env.js';
import { getHost } from './host/index.js';
import { missionTmpDir } from './host/isolation.js';
import { spawnTree } from './host/kill-tree.js';
import { bridgeEnvironment } from './mcp-stdio-bridges.js';
import type { McpHttpConfig, McpStdioConfig } from './mcp.js';
import { assertMcpLiteralAllowed, mcpPinnedLookup } from './mcp-url-guard.js';
import { missionTempEnv, prepareMissionTmpDir } from './mission-tmp.js';
import { TIMON_HOME } from './paths.js';
import { defaultLookup, DestinationRefusedError, guardedFetch, type AddressLookup } from './plugins/net-guard.js';
import { fenceMissionCommand, missionScopeUnit, releaseFencePolicy, type MissionLaunch } from './resources.js';

export type McpCheckErrorCode =
  | 'unreachable' | 'command_not_found' | 'key_refused' | 'oauth_required'
  | 'timeout' | 'not_mcp' | 'address_refused' | 'launch_refused';

export type McpCheckTool = { name: string; title?: string; description?: string };

export type McpCheckResult = {
  /** How long this check waits before giving up. */
  timeout_ms: number;
  /** A package runner (`npx`, `uvx`…): its first launch downloads the server. */
  package_runner: boolean;
} & (
  | { ok: true; tools: McpCheckTool[]; truncated: boolean; server: { name?: string; version?: string } }
  | { ok: false; error: { code: McpCheckErrorCode; message: string } }
);

export type McpCheckLimits = { httpMs: number; stdioMs: number; runnerMs: number };
const LIMITS: McpCheckLimits = { httpMs: 20_000, stdioMs: 30_000, runnerMs: 120_000 };

const PROTOCOL_VERSION = '2025-06-18';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_TOOLS = 500;
const MAX_PAGES = 20;

class CheckFailure extends Error {
  constructor(readonly code: McpCheckErrorCode, message: string) { super(message); }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One conversation with a server, whatever carries it. */
type Rpc = {
  request(method: string, params: Json): Promise<Json>;
  notify(method: string): Promise<void>;
};

async function listTools(rpc: Rpc): Promise<{ tools: McpCheckTool[]; truncated: boolean; server: { name?: string; version?: string } }> {
  const init = await rpc.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'timon', version: '1' },
  });
  const hello = init.result;
  if (!isObject(hello) || typeof hello.protocolVersion !== 'string') {
    throw new CheckFailure('not_mcp', 'the server did not answer `initialize` as an MCP server does');
  }
  await rpc.notify('notifications/initialized');
  const info = isObject(hello.serverInfo) ? hello.serverInfo : {};
  const server = {
    ...(typeof info.name === 'string' ? { name: info.name.slice(0, 200) } : {}),
    ...(typeof info.version === 'string' ? { version: info.version.slice(0, 100) } : {}),
  };
  const tools: McpCheckTool[] = [];
  // A server that offers resources or prompts only announces no tools.
  if (!isObject(hello.capabilities) || !hello.capabilities.tools) return { tools, truncated: false, server };
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await rpc.request('tools/list', cursor === undefined ? {} : { cursor });
    const result = answer.result;
    if (!isObject(result) || !Array.isArray(result.tools)) throw new CheckFailure('not_mcp', 'the server did not list its tools');
    for (const tool of result.tools) {
      if (!isObject(tool) || typeof tool.name !== 'string') continue;
      if (tools.length === MAX_TOOLS) return { tools, truncated: true, server };
      tools.push({
        name: tool.name.slice(0, 200),
        ...(typeof tool.title === 'string' ? { title: tool.title.slice(0, 200) } : {}),
        ...(typeof tool.description === 'string' ? { description: tool.description.slice(0, 1_000) } : {}),
      });
    }
    if (typeof result.nextCursor !== 'string' || !result.nextCursor) return { tools, truncated: false, server };
    cursor = result.nextCursor;
  }
  return { tools, truncated: true, server };
}

/** A server may echo what it was given: no secret comes back through its names or descriptions. */
function scrubber(secrets: readonly string[]): (text: string) => string {
  const values = secrets.flatMap((value) => [value, value.replace(/^(Bearer|Basic|Token)\s+/i, '')])
    .filter((value) => value.length >= 6).sort((a, b) => b.length - a.length);
  return (text) => values.reduce((out, value) => out.split(value).join('***'), text);
}

/* ── http ───────────────────────────────────────────────────────────────── */

/** Where the typed url may point: anywhere a person may save it, or public addresses only. */
export type McpCheckReach = 'any' | 'public';

function httpRpc(config: McpHttpConfig, reach: McpCheckReach, signal: AbortSignal): Rpc & { close(): Promise<void> } {
  let first: URL;
  try {
    first = new URL(config.url);
  } catch {
    throw new CheckFailure('unreachable', 'the url is not a valid http(s) url');
  }
  if (first.protocol !== 'http:' && first.protocol !== 'https:') throw new CheckFailure('unreachable', 'the url is not an http(s) url');
  const carries = Object.keys(config.headers ?? {}).length > 0;
  let strict = reach === 'public';
  const options = {
    destination: (url: URL) => {
      const moved = url.origin !== first.origin;
      // A key header is sent to the origin it was typed for, and to no other.
      if (moved && carries) throw new DestinationRefusedError(`the server redirects to ${url.origin}: use that url`);
      strict = moved || reach === 'public';
      if (strict) assertMcpLiteralAllowed(url.hostname);
      return { allowPrivateNetwork: !strict, allowPlainHttp: true };
    },
    // Read after `destination` judged the same hop, and pinned to the very answers it checked.
    lookup: (async (hostname) => (strict ? mcpPinnedLookup(hostname) : defaultLookup(hostname))) satisfies AddressLookup,
    maxRedirects: 3,
    idleMs: 0,
  };
  let session: string | null = null;
  let version: string | null = null;
  let id = 0;

  const send = async (body: Json): Promise<Response> => {
    const headers: Record<string, string> = {
      ...(config.headers ?? {}),
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(session ? { 'mcp-session-id': session } : {}),
      ...(version ? { 'mcp-protocol-version': version } : {}),
    };
    try {
      return await guardedFetch(first, { method: 'POST', headers, body: JSON.stringify(body), signal }, options);
    } catch (err) {
      if (signal.aborted) throw new CheckFailure('timeout', 'no answer in time');
      if (err instanceof DestinationRefusedError) {
        throw new CheckFailure(/does not resolve$/.test(err.message) ? 'unreachable' : 'address_refused', err.message);
      }
      const cause = (err as { code?: unknown }).code;
      throw new CheckFailure('unreachable', `the server cannot be reached${typeof cause === 'string' ? ` (${cause})` : ''}`);
    }
  };

  const refused = (res: Response): CheckFailure | null => {
    if (res.ok) return null;
    void res.body?.cancel().catch(() => undefined);
    if (res.status === 401 && !carries && /bearer|resource_metadata/i.test(res.headers.get('www-authenticate') ?? '')) {
      return new CheckFailure('oauth_required', 'the server asks for a sign-in (401)');
    }
    if (res.status === 401 || res.status === 403) {
      return new CheckFailure('key_refused', carries ? `the server refuses the key (${res.status})` : `the server asks for a key (${res.status})`);
    }
    if (res.status >= 500) return new CheckFailure('unreachable', `the server answered an error (${res.status})`);
    return new CheckFailure('not_mcp', `the address does not answer as an MCP server (${res.status})`);
  };

  return {
    async request(method, params) {
      const wanted = ++id;
      const res = await send({ jsonrpc: '2.0', id: wanted, method, params });
      const failure = refused(res);
      if (failure) throw failure;
      session = res.headers.get('mcp-session-id') ?? session;
      const answer = await readAnswer(res, wanted, signal);
      if (method === 'initialize' && isObject(answer.result) && typeof answer.result.protocolVersion === 'string') {
        version = answer.result.protocolVersion.slice(0, 40).replace(/[^\w.-]/g, '');
      }
      return answer;
    },
    async notify(method) {
      const res = await send({ jsonrpc: '2.0', method });
      const failure = refused(res);
      if (failure) throw failure;
      void res.body?.cancel().catch(() => undefined);
    },
    async close() {
      if (!session) return;
      // Best effort: the server's own session is given back.
      await guardedFetch(first, {
        method: 'DELETE', headers: { ...(config.headers ?? {}), 'mcp-session-id': session }, signal: AbortSignal.timeout(2_000),
      }, options).then((res) => res.body?.cancel()).catch(() => undefined);
    },
  };
}

/** The JSON-RPC answer `id` out of a JSON body or an event stream, read no further than needed. */
async function readAnswer(res: Response, id: number, signal: AbortSignal): Promise<Json> {
  const stream = (res.headers.get('content-type') ?? '').includes('text/event-stream');
  const reader = res.body?.getReader();
  if (!reader) throw new CheckFailure('not_mcp', 'the server answered nothing');
  const matching = (text: string): Json | null => {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return null; }
    return (Array.isArray(parsed) ? parsed : [parsed]).find((m): m is Json => isObject(m) && m.id === id && ('result' in m || 'error' in m)) ?? null;
  };
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        size += value.byteLength;
        if (size > MAX_BYTES) throw new CheckFailure('not_mcp', 'the server answered too much');
        text += decoder.decode(value, { stream: true });
      }
      if (stream) {
        const events = text.split(/\r?\n\r?\n/);
        text = done ? '' : events.pop() ?? '';
        for (const event of events) {
          const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
          const found = data && matching(data);
          if (found) return answered(found);
        }
      }
      if (done) break;
    }
    const found = stream ? null : matching(text);
    if (found) return answered(found);
    throw new CheckFailure('not_mcp', 'the address does not answer as an MCP server');
  } catch (err) {
    if (err instanceof CheckFailure) throw err;
    throw signal.aborted ? new CheckFailure('timeout', 'no answer in time') : new CheckFailure('unreachable', 'the connection was cut');
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function answered(message: Json): Json {
  // The server's own words are not repeated: they may quote what it was sent.
  if ('error' in message) {
    const code = isObject(message.error) && typeof message.error.code === 'number' ? ` (${message.error.code})` : '';
    throw new CheckFailure('not_mcp', `the server answered an MCP error${code}`);
  }
  return message;
}

/* ── stdio ──────────────────────────────────────────────────────────────── */

export function isPackageRunner(command: string, args: readonly string[] = []): boolean {
  const name = command.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, '');
  if (['npx', 'uvx', 'bunx', 'pipx'].includes(name)) return true;
  if (['pnpm', 'yarn'].includes(name)) return args[0] === 'dlx';
  if (name === 'npm') return args[0] === 'exec' || args[0] === 'x';
  return name === 'uv' && args[0] === 'tool' && args[1] === 'run';
}

function stdioRpc(child: ChildProcess, signal: AbortSignal, timedOut: () => string): Rpc {
  const waiting = new Map<number, { resolve: (m: Json) => void; reject: (err: Error) => void }>();
  let over: CheckFailure | null = null;
  let text = '';
  let size = 0;
  let noise = false;
  let id = 0;

  const stop = (failure: CheckFailure): void => {
    over ??= failure;
    for (const call of waiting.values()) call.reject(over);
    waiting.clear();
  };
  const write = (message: Json): void => { child.stdin?.write(`${JSON.stringify(message)}\n`); };

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    size += chunk.length;
    if (size > MAX_BYTES) { stop(new CheckFailure('not_mcp', 'the program printed too much')); child.stdout?.destroy(); return; }
    text += chunk;
    const lines = text.split('\n');
    text = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message: unknown;
      try { message = JSON.parse(line); } catch { noise = true; continue; }
      if (!isObject(message) || message.jsonrpc !== '2.0') { noise = true; continue; }
      if (typeof message.method === 'string') {
        // The server asks the client something: a ping is answered, the rest declined.
        if (message.id !== undefined) {
          write(message.method === 'ping'
            ? { jsonrpc: '2.0', id: message.id, result: {} }
            : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not supported' } });
        }
        continue;
      }
      const call = typeof message.id === 'number' ? waiting.get(message.id) : undefined;
      if (!call) continue;
      waiting.delete(message.id as number);
      try { call.resolve(answered(message)); } catch (err) { call.reject(err as Error); }
    }
  });
  // Drained and dropped: it may print the key it was given.
  child.stderr?.resume();
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', () => undefined);
  child.on('error', (err: NodeJS.ErrnoException) => {
    stop(err.code === 'ENOENT'
      ? new CheckFailure('command_not_found', 'the command is not found')
      : new CheckFailure('unreachable', `the program cannot be started (${err.code ?? 'error'})`));
  });
  // `close`, not `exit`: an answer printed just before the end is read first.
  child.on('close', (code) => {
    stop(code === 127
      ? new CheckFailure('command_not_found', 'the command is not found')
      : noise || text.trim()
        ? new CheckFailure('not_mcp', 'the program does not speak MCP')
        : new CheckFailure('unreachable', `the program stopped before answering${code === null ? '' : ` (exit code ${code})`}`));
  });
  const giveUp = (): void => {
    stop(noise ? new CheckFailure('not_mcp', 'the program does not speak MCP') : new CheckFailure('timeout', timedOut()));
  };
  // The deadline can pass while the program is being started: it is then never heard again.
  if (signal.aborted) giveUp();
  else signal.addEventListener('abort', giveUp, { once: true });

  return {
    request(method, params) {
      return new Promise((resolve, reject) => {
        if (over) { reject(over); return; }
        const wanted = ++id;
        waiting.set(wanted, { resolve, reject });
        write({ jsonrpc: '2.0', id: wanted, method, params });
      });
    },
    async notify(method) { write({ jsonrpc: '2.0', method }); },
  };
}

async function checkStdio(config: McpStdioConfig, signal: AbortSignal, timedOut: () => string) {
  const host = getHost();
  let bin: string;
  try {
    bin = host.bin(config.command);
  } catch {
    throw new CheckFailure('command_not_found', 'the command is not found on this machine');
  }
  // A relative path would be read from the check's own empty folder.
  if (!isAbsolute(bin)) throw new CheckFailure('command_not_found', 'the command is not found on this machine');
  const checkId = `mcp-check-${randomBytes(6).toString('hex')}`;
  const dir = missionTmpDir(TIMON_HOME, checkId);
  let launch: MissionLaunch | null = null;
  try {
    try {
      launch = fenceMissionCommand(bin, config.args ?? [], missionScopeUnit(checkId), { timonHome: TIMON_HOME, cwd: dir, missionId: checkId });
    } catch (err) {
      throw new CheckFailure('launch_refused', (err as Error).message);
    }
    if (!prepareMissionTmpDir(TIMON_HOME, checkId)) throw new CheckFailure('launch_refused', 'the check has no temporary folder to run in');
    const tree = await spawnTree(launch.cmd, launch.args, {
      cwd: dir,
      env: {
        ...bridgeEnvironment({}),
        ...missionTempEnv(dir, host.platform),
        ...packageCacheEnv(join(dir, 'cache')),
        ...(config.env ?? {}),
      },
    });
    try {
      return await listTools(stdioRpc(tree.child, signal, timedOut));
    } finally {
      await tree.end();
    }
  } finally {
    releaseFencePolicy(launch?.fence ?? null);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/* ── The check ──────────────────────────────────────────────────────────── */

export async function checkMcpServer(input: {
  transport: McpStdioConfig | McpHttpConfig;
  secrets: readonly string[];
  reach: McpCheckReach;
  /** The caller gave up. */
  signal?: AbortSignal;
  limits?: McpCheckLimits;
}): Promise<McpCheckResult> {
  const { transport } = input;
  const limits = input.limits ?? LIMITS;
  const runner = transport.type === 'stdio' && isPackageRunner(transport.command, transport.args);
  const timeout = transport.type === 'http' ? limits.httpMs : runner ? limits.runnerMs : limits.stdioMs;
  const base = { timeout_ms: timeout, package_runner: runner };
  const signal = AbortSignal.any([AbortSignal.timeout(timeout), ...(input.signal ? [input.signal] : [])]);
  const scrub = scrubber(input.secrets);
  try {
    let found: Awaited<ReturnType<typeof listTools>>;
    if (transport.type === 'http') {
      const rpc = httpRpc(transport, input.reach, signal);
      try {
        found = await listTools(rpc);
      } finally {
        await rpc.close();
      }
    } else {
      found = await checkStdio(transport, signal, () => `no answer within ${Math.round(timeout / 1000)} s${
        runner ? ': the first launch downloads the package, try again' : ''}`);
    }
    const clean = <T extends Record<string, string | undefined>>(record: T): T =>
      Object.fromEntries(Object.entries(record).map(([key, value]) => [key, value === undefined ? value : scrub(value)])) as T;
    return { ...base, ok: true, tools: found.tools.map(clean), truncated: found.truncated, server: clean(found.server) };
  } catch (err) {
    if (!(err instanceof CheckFailure)) throw err;
    return { ...base, ok: false, error: { code: err.code, message: scrub(err.message) } };
  }
}
