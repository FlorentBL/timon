/** Set TIMON_ACCEPTANCE_<CLI> to the installed executable to run its loopback-only bench. */
import '../test-home.js';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import {
  createProviderContext, spawnOptions,
} from '../../../packages/provider-testing/src/index.js';
import { createClaudeProvider } from '../../official-providers/provider-claude/lib/claude.js';
import { createClaudeToken } from '../../official-providers/provider-claude/lib/token.js';
import { createClaudeUsage } from '../../official-providers/provider-claude/lib/usage.js';
import { createGrokProvider } from '../../official-providers/provider-grok/lib/grok.js';
import type { BuildSpawnOpts } from '../backends/types.js';
import { AcpTransport } from '../backends/acp/transport.js';
import type { ProviderMcpOptions, ProviderMcpServer } from '../../../packages/sdk/src/provider.js';

type Json = Record<string, unknown>;
type Tool = Json & { name: string };
const BIN = fileURLToPath(new URL('../../bin/timon-mcp.mjs', import.meta.url));
const LIST = 'mcp__timon__tool_list';
const GET = 'mcp__timon__tool_get';
const UNLOCKED = 'mcp__timon__health';
const HEALTH = 'toolset-acceptance-health';
const MODEL = 'claude-haiku-4-5';
const MISSION = 'toolset-acceptance';

async function json(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString()) as Json;
}

function reply(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function fixture(t: TestContext, model: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'timon-toolset-acceptance-'));
  const cwd = join(home, 'work');
  mkdirSync(cwd);
  const wire = join(home, 'mcp.jsonl');
  writeFileSync(wire, '');
  const wrapper = join(home, 'mcp.mjs');
  // Keep the MCP pipe unchanged and record which methods the CLI really uses.
  writeFileSync(wrapper, `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
const [bin, log] = process.argv.slice(2);
const server = spawn(process.execPath, [bin], { stdio: ['pipe', 'pipe', 'inherit'] });
server.stdin.on('error', () => server.kill());
const lists = new Set();
createInterface({ input: server.stdout }).on('line', (line) => {
  const rpc = JSON.parse(line);
  if (lists.delete(rpc.id) && Array.isArray(rpc.result?.tools)) {
    const tools = rpc.result.tools;
    appendFileSync(log, JSON.stringify({ pid: server.pid, method: 'listed', tools }) + '\\n');
  }
  process.stdout.write(line + '\\n');
});
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  const rpc = JSON.parse(line);
  if (rpc.method === 'tools/list') lists.add(rpc.id);
  if (rpc.method) appendFileSync(log, JSON.stringify({ pid: server.pid, method: rpc.method, name: rpc.params?.name }) + '\\n');
  server.stdin.write(line + '\\n');
});
input.on('close', () => server.stdin.end());
server.on('close', () => { input.close(); process.stdin.destroy(); });
`);
  let saved: unknown = null;
  const daemon = createServer(async (req, res) => {
    try {
      if (req.url === `/api/missions/${MISSION}/tool-rules` && req.method === 'GET') {
        assert.equal(req.headers.authorization, 'Bearer fake-mission-token');
        return reply(res, { granted: [], denied: [] });
      }
      if (req.url === `/api/missions/${MISSION}/mcp-toolset` && (req.method === 'GET' || req.method === 'PUT')) {
        assert.equal(req.headers.authorization, 'Bearer fake-mission-token');
        if (req.method === 'PUT') saved = (await json(req)).names;
        return reply(res, { names: saved });
      }
      if (req.url === '/api/health/resources') return reply(res, { message: HEALTH });
      await model(req, res);
    } catch (error) {
      reply(res, { error: { message: String(error) } }, 400);
    }
  });
  daemon.listen(0, '127.0.0.1');
  await once(daemon, 'listening');
  t.after(() => { daemon.close(); daemon.closeAllConnections(); });
  const address = daemon.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  const identity = {
    TIMON_HOME: home, TIMON_ORCH_URL: url, TIMON_MISSION_ID: MISSION,
    TIMON_API_TOKEN: 'fake-mission-token',
  };
  const env = {
    PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home,
    TMPDIR: home, TEMP: home, TMP: home,
    APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: '127.0.0.1,localhost',
    ...identity,
  };
  const mcp = (toolset?: 'task' | 'chat', compact = false): Extract<ProviderMcpServer, { type: 'stdio' }> => ({
    role: 'timon', type: 'stdio', name: 'timon', command: process.execPath, args: [wrapper, BIN, wire],
    env: { ...identity, ...(toolset ? { TIMON_MCP_TOOLSET: toolset } : {}), ...(compact ? { TIMON_MCP_COMPACT: '1' } : {}) },
  });
  const ctx = createProviderContext();
  t.after(() => ctx.cleanup());
  const services = {
    ...ctx.provider,
    async mcp(opts: BuildSpawnOpts, options?: ProviderMcpOptions) {
      const base = await ctx.provider.mcp(opts, options);
      return { ...base, servers: [mcp(options?.toolset === 'core' ? 'task' : undefined, options?.compactCatalog)], identityEnv: identity, daemonUrl: url };
    },
  };
  const wireLog = () => readFileSync(wire, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { pid: number; method: string; name?: string; tools?: Tool[] });
  const catalogues = () => wireLog().flatMap((row) => row.tools ? [row.tools] : []);
  return { home, cwd, url, env, mcp, services, wireLog, catalogues, saved: () => saved };
}

function run(t: TestContext, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(cmd, args, { cwd, env, stdio: 'pipe', windowsHide: true });
  child.stdin.on('error', () => undefined);
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
  const lines: Json[] = [];
  const completed = once(child, 'close');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 15_000);
  t.after(async () => {
    child.kill('SIGKILL');
    await completed.catch(() => undefined);
  });
  child.once('close', () => clearTimeout(deadline));
  // A start failure also rejects an in-flight turn.
  void completed.catch(() => undefined);
  const input = createInterface({ input: child.stdout });
  const next = (predicate: (row: Json) => boolean, after: number) => new Promise<Json>((resolve, reject) => {
    const timer = setTimeout(() => fail('no result after 8 s'), 8_000);
    const cleanup = () => {
      clearTimeout(timer);
      input.off('line', check);
      child.off('close', closed);
      child.off('error', failed);
    };
    const fail = (why: string) => {
      cleanup();
      reject(new Error(`${cmd}: ${why}\n${stderr}\n${JSON.stringify(lines.slice(-2)).slice(0, 3000)}`));
    };
    const closed = (code: number) => fail(`exit ${code}`);
    const failed = (error: Error) => fail(error.message);
    const check = () => {
      const row = lines.slice(after).find(predicate);
      if (row) { cleanup(); resolve(row); }
    };
    input.on('line', check);
    child.once('close', closed);
    child.once('error', failed);
    check();
  });
  input.on('line', (line) => {
    try { lines.push(JSON.parse(line) as Json); } catch { stderr += `${line}\n`; }
  });
  return { child, lines, next, completed };
}

function send(child: ChildProcessWithoutNullStreams, payload: unknown) {
  child.stdin.write(`${JSON.stringify(payload)}\n`);
}

async function stop(process: ReturnType<typeof run>) {
  process.child.kill();
  await process.completed;
}

function sse(res: ServerResponse, events: Array<[string, Json]>) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [type, event] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...event })}\n\n`);
  res.end();
}

function anthropic(res: ServerResponse, request: number, block: Json): void {
  const usage = { input_tokens: 10, output_tokens: 1 };
  const tool = block.type === 'tool_use';
  const start = tool ? { ...block, input: {} } : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text };
  sse(res, [
    ['message_start', { message: { id: `msg_${request}`, type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, usage } }],
    ['content_block_start', { index: 0, content_block: start }],
    ['content_block_delta', { index: 0, delta }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }],
    ['message_stop', {}],
  ]);
}

function toolsOf(body: Json): Tool[] {
  assert.ok(Array.isArray(body.tools));
  return body.tools as Tool[];
}

function names(tools: Tool[]): string[] {
  return tools.map((tool) => tool.name);
}

function measure(t: TestContext, label: string, tools: Tool[]) {
  t.diagnostic(`${label}: ${tools.length} schemas, ${Buffer.byteLength(JSON.stringify(tools))} bytes`);
}

function assertOpening(t: TestContext, label: string, catalogues: Tool[][]): void {
  const core = catalogues[0]!;
  const opened = catalogues.at(-1)!;
  assert.deepEqual(names(core).slice(0, 2), ['tool_list', 'tool_get']);
  assert.deepEqual(opened.slice(0, -1), core);
  assert.equal(opened.at(-1)?.name, 'health');
  let hasOpened = false;
  for (const list of catalogues) {
    hasOpened ||= names(list).includes('health');
    assert.deepEqual(list, hasOpened ? opened : core);
  }
  measure(t, `${label} MCP core`, core);
  measure(t, `${label} MCP opened`, opened);
}

test('the starting budgets are measured on the Timon MCP wire', async (t) => {
  const f = await fixture(t, async (_req, res) => reply(res, {}));
  for (const [label, core, compact] of [
    ['full', undefined, false], ['full compact', undefined, true], ['task core', 'task', false], ['task core compact', 'task', true],
  ] as const) {
    const server = f.mcp(core, compact);
    const p = run(t, server.command, [...server.args], f.cwd, { ...f.env, ...server.env });
    const response = p.next((line) => line.id === 1, 0);
    send(p.child, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const result = await response;
    const tools = toolsOf(result.result as Json);
    assert.ok(tools.length > 0);
    measure(t, label, tools);
    p.child.stdin.end();
    await p.completed;
  }
});

test('Claude calls both discovery tools and replays the opened tool on resume', { skip: !process.env.TIMON_ACCEPTANCE_CLAUDE }, async (t) => {
  const snapshots: Tool[][] = [];
  const history: Json[] = [];
  const f = await fixture(t, async (req, res) => {
    if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return reply(res, {});
    const body = await json(req);
    appendFileSync(join(f.home, 'model-tools.jsonl'), `${JSON.stringify(body.tools ?? [])}\n`);
    if (!body.stream) return reply(res, { id: 'msg_probe', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ready' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    const tools = toolsOf(body);
    // The title helper uses the same protocol and is independent of the scripted turn.
    if (!names(tools).includes(LIST)) return anthropic(res, 0, { type: 'text', text: 'Acceptance' });
    snapshots.push(tools);
    history.push(body);
    const n = snapshots.length;
    const next = [
      [LIST, { keyword: 'health' }],
      [GET, { names: ['health'] }],
      null,
      [UNLOCKED, {}],
      null,
      [UNLOCKED, {}],
      null,
    ][n - 1];
    anthropic(res, n, next
      ? { type: 'tool_use', id: `toolu_${n}`, name: next[0], input: next[1] }
      : { type: 'text', text: 'acceptance turn finished' });
  });
  const token = createClaudeToken(f.services);
  const provider = createClaudeProvider(f.services, token, createClaudeUsage(f.services, token));
  const profile = {
    id: 'claude', cmd: process.env.TIMON_ACCEPTANCE_CLAUDE!,
    env: {
      ANTHROPIC_BASE_URL: f.url, ANTHROPIC_API_KEY: 'test-only',
      CLAUDE_CONFIG_DIR: f.home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
  };
  const opts = { cfg: { cwd: f.cwd, model: MODEL, permission_mode: 'bypassPermissions' as const } };
  const launch = async (resume: string | null) => {
    const plan = await provider.launch(spawnOptions({ cwd: f.cwd, missionId: MISSION, message: 'Toolset acceptance turn.' }, MODEL, resume, opts), profile);
    assert.equal(plan.env?.ENABLE_TOOL_SEARCH, 'false');
    const p = run(t, plan.cmd, [...plan.args, '--strict-mcp-config'], f.cwd, { ...f.env, ...plan.env });
    const result = p.next((line) => line.type === 'result', 0);
    p.child.stdin.write(plan.initialStdin!);
    assert.equal((await result).is_error, false, JSON.stringify(p.lines.slice(-1)));
    return p;
  };
  const first = await launch(null);
  const second = first.next((line) => line.type === 'result', first.lines.length);
  send(first.child, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Call the tool now.' }] }, parent_tool_use_id: null });
  assert.equal((await second).is_error, false);
  const sessionId = first.lines.find((line) => line.type === 'system' && line.subtype === 'init')?.session_id;
  assert.equal(typeof sessionId, 'string');
  await stop(first);
  const resumed = await launch(String(sessionId));
  await stop(resumed);

  assert.equal(snapshots.length, 7, JSON.stringify({
    wire: f.wireLog(), snapshots: snapshots.map((s) => s.length),
    lastMessages: history.map((h) => JSON.stringify((h.messages as Json[]).at(-1)).slice(0, 330)),
  }));
  const [core, afterList, afterGet, opened, afterOpen, replay, afterReplay] = snapshots as [Tool[], Tool[], Tool[], Tool[], Tool[], Tool[], Tool[]];
  assert.equal(names(core).filter((name) => name === LIST || name === GET).length, 2);
  assert.ok(!names(core).includes(UNLOCKED));
  assert.deepEqual(afterList, core);
  assert.deepEqual(afterGet, core, 'Claude takes changes at the next user turn');
  assert.deepEqual(opened.filter((tool) => tool.name !== UNLOCKED), core);
  assert.equal(opened.length, core.length + 1);
  assert.deepEqual(afterOpen, opened);
  assert.deepEqual(replay, opened);
  assert.deepEqual(afterReplay, opened);
  assert.ok(JSON.stringify(history[1]).includes('health'));
  assert.ok(JSON.stringify(history[2]).includes('next turn'));
  assert.ok(JSON.stringify(history[4]).includes(HEALTH));
  assert.ok(JSON.stringify(history[6]).includes(HEALTH));
  const wire = f.wireLog();
  assert.deepEqual(wire.flatMap((row) => row.name ?? []), ['tool_list', 'tool_get', 'health', 'health']);
  assert.equal(new Set(wire.filter((row) => row.method === 'initialize').map((row) => row.pid)).size, 2);
  assert.equal((f.saved() as string[]).at(-1), 'health');
  assertOpening(t, 'Claude', f.catalogues());
  measure(t, 'Claude core', core.filter((tool) => tool.name.startsWith('mcp__timon__')));
  measure(t, 'Claude after opening and replay', opened.filter((tool) => tool.name.startsWith('mcp__timon__')));
  t.diagnostic(`Claude inserted health at index ${names(opened).indexOf(UNLOCKED)} of ${opened.length}`);
});

function responses(res: ServerResponse, n: number, call?: { name: string; args: Json; namespace?: string }) {
  const response = { id: `resp_${n}`, status: 'completed', output: [] as Json[], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } };
  const item = call?.name === 'tool_search'
    ? { id: `ts_${n}`, type: 'tool_search_call', call_id: `call_${n}`, execution: 'client', arguments: call.args }
    : call
    ? { id: `fc_${n}`, type: 'function_call', call_id: `call_${n}`, name: call.name, arguments: JSON.stringify(call.args), ...(call.namespace ? { namespace: call.namespace } : {}) }
    : { id: `msg_${n}`, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'acceptance finished', annotations: [] }] };
  response.output = [item];
  sse(res, [
    ['response.created', { response: { ...response, output: [], status: 'in_progress' } }],
    ['response.output_item.added', { output_index: 0, item }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response }],
  ]);
}

test('Codex exec calls discovery tools under the Timon namespace and sees the opening in exec resume', { skip: !process.env.TIMON_ACCEPTANCE_CODEX }, async (t) => {
  const snapshots: Tool[][] = [];
  const discoveries = new Set<string>();
  let step = 0;
  let searched = false;
  const f = await fixture(t, async (req, res) => {
    if (!req.url?.startsWith('/v1/responses')) return reply(res, { data: [] });
    const body = await json(req);
    snapshots.push(toolsOf(body));
    const searchOutputs = ((body.input ?? []) as Json[]).filter((item) => item.type === 'tool_search_output');
    const tools = [...toolsOf(body), ...searchOutputs.flatMap((item) => item.tools as Tool[])].flatMap((tool) => tool.type === 'namespace'
      ? (tool.tools as Tool[]).map((definition) => ({ ...definition, namespace: tool.name ?? tool.namespace ?? tool.type }))
      : [tool]);
    const n = snapshots.length;
    const action = ['tool_list', 'tool_get', null, 'health', null][step];
    if (!action) { step++; return responses(res, n); }
    const tool = tools.find(({ name, namespace }) => name === `mcp__timon__${action}` || (namespace === 'mcp__timon' && name === action));
    if (!tool && !searched) {
      searched = true;
      return responses(res, n, { name: 'tool_search', args: { query: `timon ${action}`, limit: 12 } });
    }
    if (!tool) return reply(res, { error: { message: `Missing ${action}: ${JSON.stringify({ tools: tools.map(({ name, namespace, type }) => [name, namespace, type]), input: (body.input as Json[])?.slice(-2).map((i) => JSON.stringify(i).slice(0, 900)) })}` } }, 400);
    discoveries.add(`${tool.namespace ?? ''}/${tool.name}`);
    searched = false;
    step++;
    const args = action === 'tool_list' ? { keyword: 'health' } : action === 'tool_get' ? { names: ['health'] } : {};
    responses(res, n, { name: tool.name, args, ...(typeof tool.namespace === 'string' ? { namespace: tool.namespace } : {}) });
  });
  const server = f.mcp('task');
  const config = [
    'model = "gpt-5.5"', 'model_provider = "acceptance"', 'approval_policy = "never"',
    '[model_providers.acceptance]', 'name = "Acceptance"', `base_url = "${f.url}/v1"`,
    'env_key = "ACCEPTANCE_API_KEY"', 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0',
    '[mcp_servers.timon]', `command = ${JSON.stringify(server.command)}`, `args = ${JSON.stringify(server.args)}`,
    'default_tools_approval_mode = "approve"',
    '[mcp_servers.timon.env]', ...Object.entries(server.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`),
  ].join('\n');
  writeFileSync(join(f.home, 'config.toml'), config);
  const cmd = process.env.TIMON_ACCEPTANCE_CODEX!;
  const env = { ...f.env, CODEX_HOME: f.home, ACCEPTANCE_API_KEY: 'test-only' };
  const flags = ['--json', '--skip-git-repo-check'];
  const first = run(t, cmd, ['exec', ...flags, 'Discover health.'], f.cwd, env);
  first.child.stdin.end();
  assert.equal((await first.completed)[0], 0, JSON.stringify(first.lines.slice(-5)));
  const thread = first.lines.find((line) => line.type === 'thread.started')?.thread_id;
  assert.equal(typeof thread, 'string');
  const resumed = run(t, cmd, ['exec', 'resume', ...flags, String(thread), 'Call the tool now.'], f.cwd, env);
  resumed.child.stdin.end();
  assert.equal((await resumed.completed)[0], 0, JSON.stringify(resumed.lines.slice(-5)));
  assert.deepEqual([...discoveries], ['mcp__timon/tool_list', 'mcp__timon/tool_get', 'mcp__timon/health']);
  assert.deepEqual(f.wireLog().flatMap((row) => row.name ?? []), ['tool_list', 'tool_get', 'health']);
  assert.ok(JSON.stringify(resumed.lines).includes(HEALTH));
  assert.ok(snapshots.every((tools) => !tools.some(({ name }) => /^(tool_list|tool_get)$/.test(name))));
  assertOpening(t, 'Codex', f.catalogues());
  t.diagnostic(`Codex search output: ${[...discoveries].join(', ')}`);
});

test('Grok loads the Timon config and calls discovery tools through its native MCP search', { skip: !process.env.TIMON_ACCEPTANCE_GROK }, async (t) => {
  const search = (query: string) => ({ name: 'search_tool', args: { query } });
  const use = (name: string, args: Json) => ({ name: 'use_tool', args: { tool_name: `timon__${name}`, tool_input: args } });
  const script = [
    search('timon tool_list tool_get'), use('tool_list', { keyword: 'health' }),
    use('tool_get', { names: ['health'] }), null,
    search('timon health'), use('health', {}), null,
  ];
  let step = 0;
  const f = await fixture(t, async (req, res) => {
    if (req.url === '/models' || req.url === '/v1/models') return reply(res, { data: [{ id: 'grok-4.1-fast', object: 'model', owned_by: 'acceptance' }] });
    if (req.url === '/api-key') return reply(res, { api_key: 'test-only', valid: true, redacted_api_key: 'test-only' });
    if (req.method === 'POST' && req.url === '/chat/completions') {
      const body = await json(req);
      const offered = toolsOf(body).map((tool) => (tool.function as Tool)?.name);
      if (!offered.includes('search_tool') || !offered.includes('use_tool')) return reply(res, { error: { message: 'No native MCP search' } }, 400);
      assert.ok(!offered.includes('tool_list') && !offered.includes('tool_get'));
      const call = script[step++];
      const delta = call ? { tool_calls: [{ index: 0, id: `tool_${step}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: 'Acceptance complete.' };
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ id: 'chat_1', created: 1, model: 'grok-4.1-fast', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    return reply(res, { error: { message: 'Unexpected acceptance endpoint' } }, 400);
  });
  const fakes = { ...f.services, mcp: (opts: BuildSpawnOpts) => f.services.mcp(opts, { toolset: 'core' }) };
  // The provider stages auth from its host before it creates the CLI's private home.
  const savedHostEnv = process.env;
  process.env = { ...process.env, HOME: f.home, USERPROFILE: f.home, GROK_AUTH_DIR: f.home };
  t.after(() => { process.env = savedHostEnv; });
  const provider = createGrokProvider(fakes, { warn: () => undefined });
  const model = 'grok-4.1-fast';
  const profile = {
    id: 'grok', cmd: process.env.TIMON_ACCEPTANCE_GROK!,
    env: {
      XAI_API_KEY: 'test-only', GROK_CODE_XAI_API_KEY: 'test-only',
      GROK_XAI_API_BASE_URL: f.url, XAI_API_BASE_URL: f.url, GROK_MODELS_BASE_URL: f.url,
      GROK_CLI_BASE_URL: f.url, GROK_CLI_CHAT_PROXY_BASE_URL: f.url,
    },
  };
  const launch = async (resume: string | null) => {
    const plan = await provider.launch(spawnOptions({
      cwd: f.cwd, missionId: MISSION, message: resume ? 'Call the tool now.' : 'Discover health.',
    }, model, resume, { cfg: { cwd: f.cwd, model, permission_mode: 'bypassPermissions' } }), profile);
    assert.match(readFileSync(join(plan.env!.GROK_HOME!, 'config.toml'), 'utf8'), /\[mcp_servers\.timon\]/);
    const p = run(t, plan.cmd, plan.args, f.cwd, { ...f.env, ...plan.env });
    const result = p.next((line) => line.type === 'result', 0);
    p.child.stdin.end();
    const last = await result;
    assert.equal(last.is_error, false, JSON.stringify(last));
    await p.completed;
    return { last, lines: p.lines };
  };
  const first = await launch(null);
  assert.equal(typeof first.last.session_id, 'string');
  for (const name of ['timon__tool_list', 'timon__tool_get']) {
    assert.ok(JSON.stringify(first.lines).includes(name), name);
  }
  const resumed = await launch(String(first.last.session_id));
  assert.ok(JSON.stringify(resumed.lines).includes(HEALTH),
    JSON.stringify(resumed.lines.filter((line) => line.type === 'user')).slice(-1500));
  assert.deepEqual(f.wireLog().flatMap((row) => row.name ?? []), ['tool_list', 'tool_get', 'health']);
  assertOpening(t, 'Grok', f.catalogues());
  t.diagnostic('Grok use_tool: timon__tool_list, timon__tool_get, timon__health');
});

test('Antigravity discovers the Timon tools in a real ACP session', { skip: !process.env.TIMON_ACCEPTANCE_AGY }, async (t) => {
  const snapshots: Tool[][] = [];
  const histories: Json[] = [];
  const f = await fixture(t, async (req, res) => {
    if (!req.url?.includes(':streamGenerateContent')) return reply(res, {});
    const body = await json(req);
    histories.push(body);
    const specs = ((body.tools ?? []) as Json[]).flatMap((group) => (group.functionDeclarations ?? []) as Tool[]);
    if (!specs.length) {
      const assistant = { candidates: [{ content: { role: 'model', parts: [{ text: 'Acceptance' }] }, finishReason: 'STOP', index: 0 }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(assistant)}\n\n`);
      return;
    }
    snapshots.push(specs);
    const n = snapshots.length;
    const next = [
      { name: 'mcp_timon_tool_list', args: { keyword: 'health' } },
      { name: 'mcp_timon_tool_get', args: { names: ['health'] } },
      null,
      { name: 'mcp_timon_health', args: {} },
    ][n - 1];
    if (next) assert.ok(names(specs).includes(next.name), next.name);
    const part = next
      ? { functionCall: { name: next.name, args: { ...next.args, toolSummary: 'Check the Timon toolset' } } }
      : { text: 'acceptance completed' };
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 },
    })}\n\n`);
  });
  const server = f.mcp('task', true);
  const p = run(t, process.env.TIMON_ACCEPTANCE_AGY!, ['acp'], f.cwd, {
    ...f.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    GEMINI_API_KEY: 'test-only', GOOGLE_GEMINI_BASE_URL: f.url, AGY_CLI_MODEL_API_MAX_RETRIES: '0',
  });
  const updates: unknown[] = [];
  const acp = new AcpTransport({
    io: { stdin: p.child.stdin, stdout: p.child.stdout },
    requestTimeoutMs: 5_000,
    onSessionUpdate: (update) => { updates.push(update); },
    onPermissionRequest: async ({ options }) => {
      const approve = options.find((option) => option.kind === 'allow_once');
      return approve ? { outcome: 'selected', optionId: approve.optionId } : { outcome: 'cancelled' };
    },
  });
  await acp.initialize();
  await acp.request('authenticate', { methodId: 'gemini-api-key', apiKey: 'test-only', _meta: { apiKey: 'test-only' } }, 5_000);
  const { sessionId } = await acp.newSession({
    cwd: f.cwd,
    mcpServers: [{ name: server.name, command: server.command, args: [...server.args], env: Object.entries(server.env).map(([name, value]) => ({ name, value })) }],
  });
  const prompt = async (text: string) => {
    const result = await acp.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 5_000) as Json;
    assert.equal(result.stopReason, 'end_turn');
  };
  await prompt('Discover health.');
  await prompt('Call the tool now.');
  await stop(p);
  const wire = f.wireLog();
  assert.deepEqual(wire.flatMap((row) => row.name ?? []), ['tool_list', 'tool_get', 'health'],
    JSON.stringify({ snapshots: snapshots.map(names), updates: updates.slice(-4) }).slice(-3600));
  const shown = snapshots.map((tools) => tools.filter(({ name }) => name?.startsWith('mcp_timon_')));
  const core = shown[0]!;
  const opened = shown[3]!;
  assert.equal(core.filter(({ name }) => /_tool_(list|get)$/.test(name)).length, 2);
  assert.ok(snapshots.every((tools) => !names(tools).some((name) => name === 'tool_list' || name === 'tool_get')));
  assert.deepEqual(shown.slice(0, 3), [core, core, core]);
  assert.deepEqual(opened.filter(({ name }) => name !== 'mcp_timon_health'), core);
  assert.equal(opened.length, core.length + 1);
  assert.deepEqual(shown[4], opened);
  assert.ok(histories.some((request) => JSON.stringify(request.contents).includes(HEALTH)));
  assertOpening(t, 'Antigravity', f.catalogues());
  measure(t, 'Antigravity forced core', core);
  measure(t, 'Antigravity after opening', opened);
});
