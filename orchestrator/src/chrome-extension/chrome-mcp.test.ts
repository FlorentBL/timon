/**
 * The `chrome` MCP server (bin/chrome-mcp.mjs): the names of Timon in Chrome, a relay to the daemon on the mission's
 * token, errors turned into text the agent can read, and the injection into every mission once a profile is paired.
 */
import '../test-home.js';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTONOMOUS_TOOLS } from './autonomous.js';
import { isInjectedMcpServer } from '../injected-mcp.js';
import { PRE_APPROVED_MCP_TOOLS } from '../backends/mcp-preapproved.js';

const SCRIPT = fileURLToPath(new URL('../../bin/chrome-mcp.mjs', import.meta.url));

/** The tool names of Timon in Chrome: the instructions agents already hold name them. */
const TIMON_IN_CHROME = ['list_profiles', 'switch_profile', 'tabs_context', 'tabs_create', 'tabs_close', 'navigate', 'get_page_text', 'read_page', 'find', 'computer', 'form_input', 'upload_file', 'handle_dialog', 'wait_for', 'downloads_list', 'download_file', 'console_messages', 'network_requests', 'network_request', 'javascript_exec'];

async function withServer(reply: (body: unknown, auth: string | undefined) => { status: number; json: unknown }, run: (rpc: (method: string, params?: unknown) => Promise<Record<string, unknown>>) => Promise<void>) {
  const seen: Array<{ body: unknown; auth: string | undefined }> = [];
  const http = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as unknown;
      seen.push({ body, auth: req.headers.authorization });
      const r = reply(body, req.headers.authorization);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json));
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const child = spawn(process.execPath, [SCRIPT], {
    env: { ...process.env, TIMON_ORCH_URL: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, TIMON_API_TOKEN: 'mission-secret', TIMON_AGENT: 'witness' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let buffer = '';
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, i)) as { id: number };
      buffer = buffer.slice(i + 1);
      waiting.get(msg.id)?.(msg as unknown as Record<string, unknown>);
    }
  });
  let n = 0;
  const rpc = (method: string, params?: unknown) => new Promise<Record<string, unknown>>((resolve) => {
    const id = ++n;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  try { await run(rpc); } finally { child.kill(); http.close(); void seen; }
}

test('chrome mcp: the tools are the ones of Timon in Chrome, under a server named chrome, and the daemon knows each one', async () => {
  assert.deepEqual([...AUTONOMOUS_TOOLS].sort(), [...TIMON_IN_CHROME].sort());
  await withServer(() => ({ status: 200, json: { content: [] } }), async (rpc) => {
    const init = (await rpc('initialize', {})).result as { serverInfo: { name: string }; instructions: string };
    assert.equal(init.serverInfo.name, 'chrome');
    assert.match(init.instructions, /Timon · witness/);
    const list = (await rpc('tools/list')).result as { tools: Array<{ name: string }> };
    assert.deepEqual(list.tools.map((t) => t.name), TIMON_IN_CHROME);
  });
  assert.equal(isInjectedMcpServer('chrome'), true);
  for (const name of TIMON_IN_CHROME) assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__chrome__${name}`), name);
});

test('chrome mcp: a call is relayed on the mission token, and a refusal comes back as text, never a crash', async () => {
  await withServer((body) => {
    const tool = (body as { tool: string }).tool;
    return tool === 'navigate'
      ? { status: 409, json: { error: 'Autonomous agents are switched off in Chrome.', code: 'autonomous_off' } }
      : { status: 200, json: { content: [{ type: 'text', text: 'ok' }] } };
  }, async (rpc) => {
    const ok = (await rpc('tools/call', { name: 'tabs_context', arguments: {} })).result as { content: unknown[]; isError?: boolean };
    assert.deepEqual(ok.content, [{ type: 'text', text: 'ok' }]);
    assert.equal(ok.isError, undefined);
    const refused = (await rpc('tools/call', { name: 'navigate', arguments: { url: 'https://example.com/' } })).result as { content: Array<{ text: string }>; isError: boolean };
    assert.equal(refused.isError, true);
    assert.match(refused.content[0]!.text, /switched off in Chrome/);
    const unknown = await rpc('tools/call', { name: 'rm_rf', arguments: {} });
    assert.ok(unknown.error);
  });
});

test('chrome mcp: the daemon sees the mission token and the tool, never anything else of the process', async () => {
  const seen: Array<{ body: unknown; auth: string | undefined }> = [];
  await withServer((body, auth) => { seen.push({ body, auth }); return { status: 200, json: { content: [] } }; }, async (rpc) => {
    await rpc('tools/call', { name: 'find', arguments: { query: 'Buy' } });
  });
  assert.deepEqual(seen, [{ body: { tool: 'find', args: { query: 'Buy' } }, auth: 'Bearer mission-secret' }]);
});

test('the agent is told to call switch_profile when a profile is named, never to conclude "not paired" without it', async () => {
  const { chromeBullet } = await import('../agent.js');
  const text = chromeBullet().replace(/\s+/g, ' ');
  assert.match(text, /call `switch_profile` with it straight away/);
  assert.match(text, /Never conclude that a profile is "not paired"/);
  assert.match(text, /install page/);
});
