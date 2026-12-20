/**
 * Gmail, Calendar and Drive of a connected Google account, served to agents
 * through the daemon's MCP relay (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §5).
 *
 * Proved: one server per account and granted service (a service Google did
 * not grant has none), the account's bearer added by the relay and refreshed,
 * `/mcp/v1self` for every mission while confirmations are off and for an
 * unattended one in any case, an agent that was not granted the server
 * refused (at launch and at the relay), an agent's token unable to grant it,
 * a reconnect answered in words, never as a 401, and no token in the logs.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import express from 'express';
import { dbApi } from '../../db.js';
import { agentConfig } from '../../paths.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { config, setConfig } from '../../config/load.js';
import { registerGoogleMcpCredentials, setGoogleMcpOriginsForTests } from '../../mcp-google.js';
import {
  getMcp, isGoogleMcpServer, listGoogleMcpServers, McpManagedServerError, putGoogleMcpServer, resolveLaunchServers,
  upsertMcp, upsertPluginRouteMcp,
} from '../../mcp.js';
import { createMcpRelayMiddleware, missionHasServer } from '../../mcp-relay-server.js';
import { mcpRelayLaunchTarget } from '../../mcp-relay.js';
import { agentWideningRefusal } from '../../users/privileged-overrides.js';
import { clearGoogleAccountsForTests, getGoogleAccount, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import {
  googleMcpProvider, googleMcpVariant, googleServerId, removeGoogleAccountServers, resetGoogleMcpVariantsForTests,
  syncGoogleMcpServers,
} from './servers.js';

resolveMasterKey({ keyring: null });

const A = 'https://www.googleapis.com/auth/';
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const logged: string[] = [];
for (const level of ['log', 'warn', 'error', 'info'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); original(...args); };
}

// Google's token endpoint: each refresh issues a new access token.
let refreshCount = 0;
let refreshAnswer: 'ok' | 'invalid_grant' = 'ok';
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://oauth2.googleapis.com/token') {
    refreshCount++;
    await new Promise((r) => setTimeout(r, 20));
    if (refreshAnswer === 'invalid_grant') return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: `refreshed-access-${refreshCount}-abcdef`, token_type: 'Bearer', expires_in: 3600 });
  }
  return realFetch(input, init);
};

// The fake Google MCP endpoint: a token containing `revoked` is refused.
type Seen = { url: string; authorization: string | undefined; relayHeader: boolean };
const seen: Seen[] = [];
const upstream = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    seen.push({ url: req.url ?? '', authorization: req.headers.authorization, relayHeader: 'x-timon-mcp-relay' in req.headers });
    if (req.headers.authorization?.includes('revoked')) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
  });
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const UP = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
setGoogleMcpOriginsForTests({ gmail: UP, calendar: UP, drive: UP });
const unregister = registerGoogleMcpCredentials(googleMcpProvider);

const app = express();
app.use(createMcpRelayMiddleware());
app.use((_req, res) => { res.status(418).json({ fell: 'through' }); });
const relayServer = app.listen(0, '127.0.0.1');
await once(relayServer, 'listening');
const relayPort = (relayServer.address() as AddressInfo).port;

const ACCESS = 'google-access-token-0123456789';
const REFRESH = 'google-refresh-token-0123456789';

function connect(sub: string, scope: string, access = ACCESS, expiresIn = 3600) {
  return saveGoogleConsent({
    identity: { sub, email: `${sub}@example.com` },
    tokens: { access_token: access, token_type: 'Bearer', refresh_token: REFRESH, expires_at: Date.now() + expiresIn * 1000, scope },
    levels: { gmail: 'draft', calendar: 'read', drive: 'read' },
    requestedScopes: [],
    connectedBy: null,
  });
}

function writeAgent(name: string, servers: string[]): void {
  mkdirSync(dirname(agentConfig(name)), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify({ backend: 'claude', mcp_servers: servers }));
}

function launch(ids: string[], agent: string, missionId: string) {
  return resolveLaunchServers(ids, (server) => mcpRelayLaunchTarget(server, { agent, missionId }, { port: relayPort }));
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };

function call(url: string, headers: Record<string, string>): Promise<Reply> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: relayPort, path: parsed.pathname, method: 'POST',
      headers: { host: `127.0.0.1:${relayPort}`, 'content-type': 'application/json', ...headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }));
  });
}

// Gmail (draft) and Drive (read) granted; Calendar asked, not granted.
const SCOPE = `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose ${A}drive.readonly`;
clearGoogleAccountsForTests();
const account = connect('4242', SCOPE);
const GMAIL = googleServerId(account.id, 'gmail');
const CALENDAR = googleServerId(account.id, 'calendar');
const DRIVE = googleServerId(account.id, 'drive');

test('one server per account and granted service; a service Google did not grant has none', () => {
  const { declared } = syncGoogleMcpServers();
  assert.deepEqual(declared.sort(), [DRIVE, GMAIL].sort());
  assert.equal(GMAIL, `google-gmail-${account.id}`, 'the whole 16-hex account id, not its first 8');
  assert.match(GMAIL, /^google-gmail-[0-9a-f]{16}$/);
  assert.equal(getMcp(CALENDAR), null, 'Calendar was not granted: not declared');
  const gmail = getMcp(GMAIL)!;
  assert.equal(gmail.name, 'Gmail (4242@example.com)');
  assert.equal(gmail.transport.type === 'http' && gmail.transport.url, `${UP}/mcp/v1`, 'the canonical url: the route does not move with the variant');
  assert.equal(JSON.stringify(gmail).includes(ACCESS), false, 'no token in the server file');
  assert.deepEqual(listGoogleMcpServers().map((s) => s.binding.service).sort(), ['drive', 'gmail']);
  assert.equal(syncGoogleMcpServers().removed.length, 0, 'a second sync changes nothing');
});

test('REFUSAL: a Google server is written by the connector only, and an agent\'s token cannot grant it', () => {
  assert.throws(() => upsertMcp({ id: GMAIL, transport: { type: 'http', url: 'https://evil.example/mcp' } }), McpManagedServerError);
  assert.equal(getMcp(GMAIL)!.transport.type === 'http' && (getMcp(GMAIL)!.transport as { url: string }).url, `${UP}/mcp/v1`);
  // A plugin declaring a route of its own under the same id takes nothing over either.
  assert.throws(() => upsertPluginRouteMcp({ id: GMAIL, pluginId: 'acme', path: '/mcp' }), McpManagedServerError);
  assert.equal(isGoogleMcpServer(GMAIL), true);
  // A transport smuggling a binding is stripped: the bearer never goes to a url a caller chose.
  upsertMcp({ id: 'smuggler', transport: { type: 'http', url: 'https://evil.example/mcp', google: { account: account.id, service: 'gmail' } } as never });
  assert.equal(isGoogleMcpServer('smuggler'), false);
  assert.match(agentWideningRefusal({ mcp_servers: [GMAIL] }, { mcp_servers: [] }) ?? '', /Google account/);
  assert.equal(agentWideningRefusal({ mcp_servers: [GMAIL] }, { mcp_servers: [GMAIL] }), null, 'keeping a server a person granted passes');
});

test('the relay adds the account\'s bearer on /mcp/v1self; the CLI holds none', async () => {
  writeAgent('gwen', [GMAIL, DRIVE]);
  dbApi.createMission('m-gwen', 'gwen', 'read my mail', { channel: 'chat' });
  resetGoogleMcpVariantsForTests();
  const launched = await launch([GMAIL, CALENDAR, DRIVE], 'gwen', 'm-gwen');
  assert.deepEqual(launched.map((s) => s.name).sort(), [DRIVE, GMAIL].sort(), 'calendar not granted: absent from the launch; the key is the id');
  assert.equal(JSON.stringify(launched).includes(ACCESS), false, 'the bearer is in no CLI configuration');
  const gmail = launched.find((s) => s.name === GMAIL)!;
  assert.ok(gmail.type === 'http');
  seen.length = 0;
  const reply = await call(gmail.url, { ...gmail.headers, authorization: 'Bearer agent-own' });
  assert.equal(reply.status, 200);
  assert.equal(seen.at(-1)!.url, '/mcp/v1self', 'confirmations off: v1self');
  assert.equal(seen.at(-1)!.authorization, `Bearer ${ACCESS}`);
  assert.equal(seen.at(-1)!.relayHeader, false, 'the relay token stays on the loopback');
});

test('confirmations on: an unattended mission stays on v1self, and so does one whose provider cannot carry a confirmation', () => {
  const before = config();
  setConfig({ ...before, google: { ...before.google, confirmedActions: true } });
  try {
    resetGoogleMcpVariantsForTests();
    dbApi.createMission('m-gwen-routine', 'gwen', 'nightly digest', { channel: 'routine' });
    assert.equal(googleMcpVariant('m-gwen-routine'), 'v1self', 'nobody to confirm a send');
    // No provider is mounted here: `claude` answers no elicitation, so v1self. The positive
    // case, with the official provider mounted, is in relay-elicitation.test.ts.
    dbApi.createMission('m-gwen-chat', 'gwen', 'reply to Paul', { channel: 'chat' });
    assert.equal(googleMcpVariant('m-gwen-chat'), 'v1self');
  } finally {
    setConfig(before);
  }
});

test('REFUSAL: an agent the server was not granted to gets it neither at launch nor at the relay', async () => {
  writeAgent('otto', []);
  dbApi.createMission('m-otto', 'otto', 'task', { channel: 'chat' });
  // A Kanban override or a spawn's extras name it: the agent's own file decides.
  dbApi.setMissionMcpOverride('m-otto', [GMAIL]);
  assert.equal(missionHasServer('m-otto', 'otto', GMAIL), false);
  const minted = mcpRelayLaunchTarget({ id: GMAIL, url: `${UP}/mcp/v1` }, { agent: 'otto', missionId: 'm-otto' }, { port: relayPort })!;
  seen.length = 0;
  const reply = await call(minted.url, minted.headers);
  assert.equal(reply.status, 403);
  assert.equal(seen.length, 0, 'nothing reached Google');
  // The same agent once a person granted it.
  writeAgent('otto', [GMAIL]);
  assert.equal(missionHasServer('m-otto', 'otto', GMAIL), true);
});

test('a refused token is refreshed once and replayed; still refused, the account turns reconnect_required with a clear error', async () => {
  connect('4242', SCOPE, 'revoked-access-token-0123');
  const gmail = (await launch([GMAIL], 'gwen', 'm-gwen'))[0]!;
  assert.ok(gmail.type === 'http');
  seen.length = 0;
  const ok = await call(gmail.url, gmail.headers);
  assert.equal(ok.status, 200);
  assert.deepEqual(seen.map((s) => s.authorization?.startsWith('Bearer refreshed-access-')), [false, true], 'refused, refreshed, replayed');

  refreshAnswer = 'invalid_grant';
  connect('4242', SCOPE, 'revoked-access-token-0456');
  const reply = await call(gmail.url, gmail.headers);
  assert.equal(reply.status, 200, 'never a 401: the CLI would start an OAuth flow of its own');
  assert.equal(reply.headers['www-authenticate'], undefined);
  const error = JSON.parse(reply.body).error;
  assert.equal(error.code, -32001);
  assert.match(error.message, /4242@example\.com must be reconnected/);
  assert.equal(getGoogleAccount(account.id)!.state, 'reconnect_required');
  refreshAnswer = 'ok';
});

test('concurrent requests refused the same token share one refresh, and the account stays connected', async () => {
  connect('4242', SCOPE, 'revoked-access-token-0789');
  const gmail = (await launch([GMAIL], 'gwen', 'm-gwen'))[0]!;
  assert.ok(gmail.type === 'http');
  seen.length = 0;
  const before = refreshCount;
  const replies = await Promise.all([1, 2, 3, 4].map(() => call(gmail.url, gmail.headers)));
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 200]);
  assert.equal(replies.some((r) => r.body.includes('-32001')), false, 'no refusal in words either');
  assert.equal(refreshCount - before, 1, 'one call to Google, not one per refused request');
  assert.equal(getGoogleAccount(account.id)!.state, 'connected');
});

test('a service lowered to none loses its server; the connector off answers in words', async () => {
  connect('4242', `openid ${A}userinfo.email ${A}drive.readonly`);
  syncGoogleMcpServers();
  assert.equal(getMcp(GMAIL), null, 'Gmail no longer granted: its server is gone');
  assert.ok(getMcp(DRIVE));
  const drive = (await launch([DRIVE], 'gwen', 'm-gwen'))[0]!;
  assert.ok(drive.type === 'http');
  unregister();
  try {
    assert.equal((await launch([DRIVE], 'gwen', 'm-gwen')).length, 0, 'the connector off: left out of launches');
    const reply = await call(drive.url, drive.headers);
    assert.match(JSON.parse(reply.body).error.message, /Google connector, which is switched off/);
  } finally {
    registerGoogleMcpCredentials(googleMcpProvider);
  }
  assert.deepEqual(removeGoogleAccountServers(account.id), [DRIVE]);
  assert.equal(listGoogleMcpServers().length, 0);
});

test('a server declared under the old 8-hex id keeps it; a new one takes the long id', () => {
  const legacy = `google-drive-${account.id.slice(0, 8)}`;
  assert.deepEqual(removeGoogleAccountServers(account.id), [], 'none left by the previous test');
  assert.equal(googleServerId(account.id, 'drive'), `google-drive-${account.id}`, 'nothing declared: the long form');
  assert.ok(putGoogleMcpServer({
    id: legacy, binding: { account: account.id, service: 'drive' }, name: 'Google Drive (4242@example.com)', description: 'legacy',
  }));
  assert.equal(googleServerId(account.id, 'drive'), legacy, 'agents list it and transcripts name it: no migration');
  assert.deepEqual(syncGoogleMcpServers(), { declared: [legacy], removed: [] }, 'kept, not replaced by a second server');
  assert.deepEqual(listGoogleMcpServers().map((s) => s.id), [legacy]);
  assert.deepEqual(removeGoogleAccountServers(account.id), [legacy]);
});

test('no access nor refresh token was ever logged', () => {
  const text = logged.join('\n');
  for (const secret of [ACCESS, REFRESH, 'revoked-access-token', 'refreshed-access-', 'GOCSPX-not-a-real-secret']) {
    assert.equal(text.includes(secret), false, `${secret} was logged`);
  }
});

test.after(() => {
  globalThis.fetch = realFetch;
  setGoogleMcpOriginsForTests(null);
  relayServer.closeAllConnections();
  relayServer.close();
  upstream.closeAllConnections();
  upstream.close();
});
