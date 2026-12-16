/**
 * A Google server's MCP elicitation, from Google to the person and back
 * (recette of 05/12/2026: Drive and Gmail asked for permission, nobody
 * answered, and the tool turned forever).
 *
 * The path proved, with the official Claude provider mounted as the daemon
 * mounts it: Google sends `elicitation/create` inside the stream of its
 * `tools/call` response, through the daemon's relay; the CLI turns it into a
 * stream-json `control_request`; the provider's codec makes it a `host_request`;
 * the daemon routes it as `agent.ts` does (the mission's own autonomy decides);
 * the person's answer goes back to the CLI as a `control_response`, which the
 * CLI posts to Google through the relay, and Google finishes the call.
 *
 * Proved too: the relay keeps the `tools/call` stream open while the card
 * waits, and with confirmations on the `v1` variant is chosen for a chat
 * mission on a provider that can carry the answer (claude), never for an
 * unattended one.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PassThrough } from 'node:stream';
import express from 'express';

const { mountOfficialProviders, stubCliBinaries } = await import('../../../tests/helpers/official-providers.js');
await stubCliBinaries('claude');
assert.ok((await mountOfficialProviders()).includes('provider-claude'));

const { dbApi } = await import('../../db.js');
const { agentConfig } = await import('../../paths.js');
const { resolveMasterKey } = await import('../../secrets/key.js');
const { config, setConfig } = await import('../../config/load.js');
const { registerGoogleMcpCredentials, setGoogleMcpOriginsForTests } = await import('../../mcp-google.js');
const { resolveLaunchServers } = await import('../../mcp.js');
const { createMcpRelayMiddleware } = await import('../../mcp-relay-server.js');
const { mcpRelayLaunchTarget } = await import('../../mcp-relay.js');
const { getBackend } = await import('../../backends/index.js');
const { HOST_REQUEST } = await import('../../backends/types.js');
const { isAutonomousMission } = await import('../../agent.js');
const { answerElicitation, listElicitations, routeHostRequest } = await import('../../elicitations.js');
const { clearGoogleAccountsForTests, saveGoogleConsent } = await import('./accounts.js');
const { resetGoogleAgentClientForTests } = await import('./client.js');
const { googleMcpProvider, googleMcpVariant, googleServerId, resetGoogleMcpVariantsForTests, syncGoogleMcpServers } = await import('./servers.js');

resolveMasterKey({ keyring: null });
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const A = 'https://www.googleapis.com/auth/';
const ACCESS = 'google-access-token-elicit-0123456789';
const ASK = { type: 'object', properties: { decision: { type: 'string', enum: ['ALLOW_ONCE', 'DENY_ONCE'] } }, required: ['decision'] };
const MESSAGE = 'Drive needs permission to read 3 external items from ada@example.com';
/** How long Google stays silent before the answer, longer than any buffering would hide. */
const HELD_MS = 300;

// ── The fake Google MCP endpoint ──────────────────────────────────────────────
// `tools/call` answers with an event stream: the elicitation first, then
// nothing until the client posts its answer, then the tool's result.
type Held = { res: import('node:http').ServerResponse; callId: unknown; path: string; bearer: string | undefined };
const held = new Map<string, Held>();
const upstream = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const msg = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { id?: unknown; method?: string; result?: { action?: string; content?: Record<string, unknown> } };
    if (msg.method === 'tools/call') {
      const elicitationId = `elic-${held.size + 1}`;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: elicitationId, method: 'elicitation/create', params: { message: MESSAGE, requestedSchema: ASK } })}\n\n`);
      held.set(elicitationId, { res, callId: msg.id, path: req.url ?? '', bearer: req.headers.authorization });
      return;
    }
    // The client's answer to the elicitation: a JSON-RPC response, no method.
    const waiting = typeof msg.id === 'string' ? held.get(msg.id) : undefined;
    if (waiting && msg.result) {
      held.delete(msg.id as string);
      res.writeHead(202).end();
      const answered = `${msg.result.action}${msg.result.content ? ` ${JSON.stringify(msg.result.content)}` : ''}`;
      waiting.res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: waiting.callId, result: { content: [{ type: 'text', text: answered }] } })}\n\n`);
      return;
    }
    res.writeHead(400).end();
  });
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const UP = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
setGoogleMcpOriginsForTests({ gmail: UP, calendar: UP, drive: UP });
const unregister = registerGoogleMcpCredentials(googleMcpProvider);

const app = express();
app.use(createMcpRelayMiddleware());
const relayServer = app.listen(0, '127.0.0.1');
await once(relayServer, 'listening');
const relayPort = (relayServer.address() as AddressInfo).port;

clearGoogleAccountsForTests();
const account = saveGoogleConsent({
  identity: { sub: '7070', email: 'ada@example.com' },
  tokens: { access_token: ACCESS, token_type: 'Bearer', refresh_token: 'google-refresh-elicit-0123456789', expires_at: Date.now() + 3_600_000, scope: `openid ${A}userinfo.email ${A}drive.readonly` },
  levels: { gmail: 'none', calendar: 'none', drive: 'read' },
  requestedScopes: [],
  connectedBy: null,
});
syncGoogleMcpServers();
const DRIVE = googleServerId(account.id, 'drive');
mkdirSync(dirname(agentConfig('ada')), { recursive: true });
writeFileSync(agentConfig('ada'), JSON.stringify({ backend: 'claude', mcp_servers: [DRIVE] }));

// ── The CLI's side ────────────────────────────────────────────────────────────

type Relayed = { url: string; headers: Record<string, string> };

async function driveFor(missionId: string): Promise<Relayed> {
  const [server] = await resolveLaunchServers([DRIVE], (s) => mcpRelayLaunchTarget(s, { agent: 'ada', missionId }, { port: relayPort }));
  assert.ok(server && server.type === 'http');
  return { url: server.url, headers: server.headers ?? {} };
}

function post(target: Relayed, body: unknown): Promise<IncomingMessage> {
  const { pathname } = new URL(target.url);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: relayPort, path: pathname, method: 'POST',
      headers: {
        host: `127.0.0.1:${relayPort}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-session-id': 'sess-1', ...target.headers,
      },
    }, resolve);
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

/** The JSON-RPC messages of an event stream, as they arrive. */
async function* events(res: IncomingMessage): AsyncGenerator<{ id?: unknown; method?: string; params?: { message: string; requestedSchema: unknown }; result?: { content: { text: string }[] } }> {
  let buffer = '';
  for await (const chunk of res) {
    buffer += String(chunk);
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split('\n').find((line) => line.startsWith('data: '));
      if (data) yield JSON.parse(data.slice(6));
    }
  }
}

/** A stand-in for the CLI's process: what the daemon writes on its stdin, read back as frames. */
function fakeProcess() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const frames: Array<{ type: string; response: { subtype: string; request_id: string; response?: { action: string; content?: Record<string, unknown> } } }> = [];
  stdin.on('data', (chunk) => { for (const line of String(chunk).split('\n').filter(Boolean)) frames.push(JSON.parse(line)); });
  return { proc: { stdin, stdout } as never, frames, flush: () => new Promise<void>((resolve) => setImmediate(resolve)) };
}

/**
 * One Drive call, end to end. `answer` plays the person (or does nothing when
 * the daemon must decline alone). Returns the tool's text and what was seen.
 */
async function callDrive(missionId: string, answer: (missionId: string) => Promise<void>) {
  const target = await driveFor(missionId);
  const res = await post(target, { jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'list_recent_files', arguments: {} } });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/event-stream/);
  const stream = events(res);
  const first = (await stream.next()).value;
  assert.ok(first && first.method === 'elicitation/create', 'Google\'s question reaches the CLI through the relay');

  // The CLI asks its host, as Claude Code writes it in stream-json.
  const backend = getBackend('claude');
  const parsed = backend.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'cli-req-1',
    request: { subtype: 'elicitation', mcp_server_name: DRIVE, message: first.params!.message, mode: 'form', requested_schema: first.params!.requestedSchema },
  }));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.type, HOST_REQUEST);
  const cli = fakeProcess();
  // What `agent.ts` does with a host_request: bound to this process, autonomy read from the mission.
  const mission = dbApi.getMission(missionId)!;
  routeHostRequest({
    missionId, agent: 'ada', payload: parsed[0]!.payload, unattended: isAutonomousMission(mission),
    answer: backend.answerHostRequest ? (requestId, a) => backend.answerHostRequest!(cli.proc, requestId, a) : null,
  });
  await answer(missionId);
  await cli.flush();
  assert.equal(cli.frames.length, 1, 'exactly one answer reaches the CLI');
  const frame = cli.frames[0]!;
  assert.equal(frame.type, 'control_response');
  assert.equal(frame.response.request_id, 'cli-req-1');

  // The CLI posts the answer to Google through the relay; Google finishes the call.
  const reply = await post(target, { jsonrpc: '2.0', id: first.id, result: frame.response.response });
  assert.equal(reply.statusCode, 202);
  reply.resume();
  const last = (await stream.next()).value;
  return { text: last?.result?.content[0]?.text ?? null, answer: frame.response.response! };
}

function auditOf(missionId: string): Array<Record<string, unknown>> {
  return dbApi.listEvents(missionId)
    .filter((e) => e.type === 'elicitation_resolved')
    .map((e) => JSON.parse(e.payload) as Record<string, unknown>);
}

test('a chat mission: the Drive server\'s question becomes a card, and the person\'s answer reaches Google', async () => {
  dbApi.createMission('m-ada-chat', 'ada', 'list my recent files', { channel: 'chat' });
  const { text, answer } = await callDrive('m-ada-chat', async (missionId) => {
    const [card] = listElicitations(missionId);
    assert.ok(card, 'a card waits for the person');
    assert.equal(card.serverName, DRIVE, 'the card names the relayed Google server');
    assert.equal(card.message, MESSAGE);
    assert.deepEqual(card.fields.map((f) => [f.name, f.options]), [['decision', ['ALLOW_ONCE', 'DENY_ONCE']]]);
    // Google stays silent while the person reads: the relay must not cut its stream.
    await new Promise((resolve) => setTimeout(resolve, HELD_MS));
    assert.equal(held.size, 1, 'the tools/call stream is still open');
    assert.deepEqual(answerElicitation(card.id, { action: 'accept', content: { decision: 'ALLOW_ONCE' } }, { kind: 'user', id: null }), { ok: true });
  });
  assert.deepEqual(answer, { action: 'accept', content: { decision: 'ALLOW_ONCE' } });
  assert.equal(text, 'accept {"decision":"ALLOW_ONCE"}', 'Google finished the call with the person\'s answer');
  assert.equal(held.size, 0);
  assert.equal(listElicitations('m-ada-chat').length, 0, 'the card is retired');
  const [audit] = auditOf('m-ada-chat');
  assert.equal(audit?.action, 'accept');
  assert.equal(audit?.origin, 'user');
  assert.equal(audit?.server, DRIVE);
  assert.deepEqual(audit?.fields, ['decision'], 'the field names, never their values');
  assert.equal(JSON.stringify(audit).includes('ALLOW_ONCE'), false);
});

test('REFUSAL: an unattended mission is answered decline at once, with no card, and Google still finishes the call', async () => {
  dbApi.createMission('m-ada-routine', 'ada', 'nightly digest', { channel: 'routine' });
  const { text, answer } = await callDrive('m-ada-routine', async (missionId) => {
    assert.equal(listElicitations(missionId).length, 0, 'nobody to ask: no card');
  });
  assert.deepEqual(answer, { action: 'decline' });
  assert.equal(text, 'decline');
  const [audit] = auditOf('m-ada-routine');
  assert.equal(audit?.action, 'decline');
  assert.equal(audit?.origin, 'unattended');
  assert.equal(audit?.card, false);
});

test('confirmations on: v1 for a chat mission on claude, which answers elicitations; v1self for an unattended one', () => {
  assert.equal(typeof getBackend('claude').answerHostRequest, 'function', 'the mounted claude provider can carry an answer back');
  const before = config();
  try {
    resetGoogleMcpVariantsForTests();
    assert.equal(googleMcpVariant('m-ada-chat'), 'v1self', 'confirmations off (the default): v1self');
    setConfig({ ...before, google: { ...before.google, confirmedActions: true } });
    resetGoogleMcpVariantsForTests();
    assert.equal(googleMcpVariant('m-ada-chat'), 'v1');
    assert.equal(googleMcpVariant('m-ada-routine'), 'v1self', 'nobody to confirm a send');
  } finally {
    setConfig(before);
    resetGoogleMcpVariantsForTests();
  }
});

test.after(() => {
  unregister();
  setGoogleMcpOriginsForTests(null);
  relayServer.closeAllConnections();
  relayServer.close();
  upstream.closeAllConnections();
  upstream.close();
});
