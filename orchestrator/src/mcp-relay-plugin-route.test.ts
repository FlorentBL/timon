/**
 * A `plugin` MCP server: a route of a plugin's own, which agents reach through
 * the daemon's relay with their mission's identity. The relay makes no network
 * call and forwards no credential: it hands the request, in process, to the
 * very router the plugin mounted, with the `req.auth` a request bearing the
 * mission's own api token would get.
 *
 * Proved here, on the real relay, auth, body parser and plugin context:
 *  1. the mission's api token is in no CLI configuration, no log and not in
 *     what the plugin receives (nor the relay token, nor the CLI's own
 *     `Authorization`);
 *  2. one agent's relay token never reaches the route as another agent or
 *     mission, nor once the server is detached or its declaration deleted;
 *  3. the plugin sees a mission caller, never a person: its human-only route
 *     refuses it;
 *  5. a foreign `Host` or a forwarded request is refused as for any relay route;
 *  6. an account that may no longer use the plugin, or a plugin unloaded, gets
 *     the JSON-RPC error of a server not connected (never a 401) at the next call.
 *
 * The mission token's cap holds no `plugin:<id>`: the relay alone adds the use
 * of THAT server's plugin, when the mission's account may itself use it
 * (`relayedPluginRouteAuth`). Proved below as "GRANT n":
 *  1. an ordinary account allowed the plugin: the relay works, a plain request
 *     with the mission's token stays refused;
 *  2. a superadmin that is not a developer account: the same;
 *  3. an account not allowed the plugin: refused through the relay;
 *  4. the grant is for the dispatched plugin only, never another one attached
 *     to the same agent;
 *  5. the plugin taken away, the account disabled, the token revoked: refused
 *     at the next call;
 *  6. a human-only route still refuses the relayed mission.
 * The declaration rules (4) are in `plugins/mcp-servers-facade.test.ts`.
 */
import { admin, as } from '../tests/helpers/facade-kit.js';
import { paidTestLicense } from '../tests/helpers/paid-license.js';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';

const { createHttpPlugin } = await import('./kernel/http-service.js');
const { createBodyParser } = await import('./kernel/body-parser.js');
const { readManifest, PLUGIN_API_VERSION } = await import('./plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('./plugins/context.js');
const { currentPluginCallerMission } = await import('./plugins/als.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { dbApi } = await import('./db.js');
const { deleteMcp, getMcp, resolveLaunchServers } = await import('./mcp.js');
const { createMcpRelayMiddleware } = await import('./mcp-relay-server.js');
const { MCP_RELAY_HEADER, mcpRelayLaunchTarget, mcpRelayRoute, mintMcpRelayToken, mcpRelayKey } = await import('./mcp-relay.js');
const { serializeCodexMcpToml, serializeMcpJson } = await import('./backends/mcp-serialize.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { setLicenseState } = await import('./license/runtime.js');
const { resolveMasterKey } = await import('./secrets/key.js');
const { pluginServesRoutes } = await import('./plugins/plugin-route-dispatch.js');
const { viewerFromRequest } = await import('./users/identity.js');
const { thirdPartyPluginVisible } = await import('./users/surfaces.js');
const { MISSION_TOKEN_PERMISSIONS } = await import('./users/permissions.js');

resolveMasterKey({ keyring: null });

// Everything the daemon prints while the relay works: searched for secrets at the end.
const logged: string[] = [];
for (const level of ['log', 'warn', 'error', 'info'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); original(...args); };
}

/** A developer-owner account: its missions' tokens carry the account's full authority, so they reach a plugin's routes. */
const developerLicense = () => ({
  ...paidTestLicense(), planId: 'internal', expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
setLicenseState(developerLicense());

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'Owner', passwordHash: 'x', isSuperadmin: true });
// A second superadmin: the last one cannot be disabled, and the owner is, in a test below.
createTestAccount(dbApi, { email: 'second@example.com', name: 'Second', passwordHash: 'x', isSuperadmin: true });
const ordinary = createTestAccount(dbApi, { email: 'ordinary@example.com', name: 'Ordinary', passwordHash: 'x' });

function mission(agent: string, ownerId: string): { id: string; token: string } {
  const id = `m-${randomUUID()}`;
  dbApi.createMission(id, agent, 'plugin route test', undefined, ownerId);
  return { id, token: issueMissionApiToken(id) };
}

const alice = mission('alice', owner.id);
const alice2 = mission('alice', owner.id);
const bob = mission('bob', owner.id);
const carol = mission('carol', ordinary.id);
const dave = mission('dave', ordinary.id);

// The daemon as it is stacked: relay, auth, body parser, then the plugin routers.
const DAEMON_TOKEN = 'daemon-token-0123456789abcdef0123456789';
const app = express();
const detached = new Set<string>();
app.use(createMcpRelayMiddleware({
  // The agents' own configuration is not what is tested here (`mcp-relay.test.ts` covers it).
  attached: (missionId, agent, serverId) => dbApi.getMission(missionId)?.agent_name === agent && !detached.has(`${agent}:${serverId}`),
}));
app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: true }));
app.use(createBodyParser());

const root = new Context();
await root.plugin(createHttpPlugin(app));
let fiber!: Context;
await root.plugin({ name: 'acme-mail-holder', apply(ctx: Context) { fiber = ctx; } });
const manifest = readManifest({ timon: { id: 'acme-mail', apiVersion: PLUGIN_API_VERSION, permissions: ['mcp-servers:read', 'mcp-servers:write'] } });
assert.equal(manifest.ok, true);
if (!manifest.ok) throw new Error('unreachable');
const plugin = createPluginContext(fiber, { manifest: manifest.manifest, version: '1.0.0' }, daemonHost(root));

type Received = {
  path: string; headers: IncomingHttpHeaders; rawHeaders: string[]; body: unknown;
  caller: string | undefined; userId: string | undefined; callerMission: string | undefined; authKind: string | undefined;
  permissions: readonly string[] | undefined; seesOther: boolean;
};
const received: Received[] = [];
const router = plugin.router();
router.post('/mcp', (req, res) => {
  received.push({
    path: req.originalUrl,
    headers: { ...req.headers },
    rawHeaders: [...req.rawHeaders],
    body: req.body,
    caller: plugin.caller()?.kind,
    userId: plugin.user()?.id,
    callerMission: currentPluginCallerMission(),
    authKind: req.auth?.kind,
    permissions: req.auth?.permissions,
    seesOther: thirdPartyPluginVisible(viewerFromRequest(req), 'acme-cal'),
  });
  const id = (req.body as { id?: unknown } | undefined)?.id ?? null;
  res.json({ jsonrpc: '2.0', id, result: { mission: req.auth?.missionId ?? null } });
});
// What a plugin keeps for a person at a screen (its settings, a mailbox's password).
router.post('/human', (_req, res) => {
  if (plugin.caller()?.kind !== 'person') { res.status(403).json({ error: 'people only' }); return; }
  res.json({ ok: true });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as AddressInfo).port;

await as(admin, () => plugin.mcpServers.put('acme-mail-mcp', { name: 'acme_mail', transport: { type: 'plugin', path: '/mcp' } }));
await as(admin, () => plugin.mcpServers.put('acme-mail-human', { transport: { type: 'plugin', path: '/human' } }));
await as(admin, () => plugin.mcpServers.put('acme-mail-missing', { transport: { type: 'plugin', path: '/nothing-here' } }));

// A second plugin, whose server an agent may have attached next to the first one's.
let otherFiber!: Context;
await root.plugin({ name: 'acme-cal-holder', apply(ctx: Context) { otherFiber = ctx; } });
const otherManifest = readManifest({ timon: { id: 'acme-cal', apiVersion: PLUGIN_API_VERSION, permissions: ['mcp-servers:read', 'mcp-servers:write'] } });
if (!otherManifest.ok) throw new Error('the second manifest is valid');
const otherPlugin = createPluginContext(otherFiber, { manifest: otherManifest.manifest, version: '1.0.0' }, daemonHost(root));
const otherReceived: Array<{ permissions: readonly string[] | undefined; seesFirst: boolean }> = [];
otherPlugin.router().post('/mcp', (req, res) => {
  otherReceived.push({ permissions: req.auth?.permissions, seesFirst: thirdPartyPluginVisible(viewerFromRequest(req), 'acme-mail') });
  res.json({ jsonrpc: '2.0', id: (req.body as { id?: unknown } | undefined)?.id ?? null, result: { plugin: 'acme-cal' } });
});
await as(admin, () => otherPlugin.mcpServers.put('acme-cal-mcp', { transport: { type: 'plugin', path: '/mcp' } }));

function relayTarget(id: string, agent: string, missionId: string) {
  const stored = getMcp(id);
  assert.ok(stored && stored.transport.type === 'plugin');
  const minted = mcpRelayLaunchTarget(
    { id, url: `plugin:${JSON.stringify([stored.transport.plugin_id, stored.transport.path])}` },
    { agent, missionId }, { port },
  );
  assert.ok(minted, 'a relay target');
  return minted;
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };

function call(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: `${parsed.pathname}${parsed.search}`, method: options.method ?? 'POST',
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(options.headers ?? {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

const RPC = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' });

function assertNotConnected(reply: Reply, label: string): void {
  assert.equal(reply.status, 200, label);
  const body = JSON.parse(reply.body) as { id?: unknown; error?: { code?: unknown; message?: unknown } };
  assert.equal(body.error?.code, -32001, label);
  assert.equal(body.id, 7, `${label}: the CLI pairs the error with its call`);
  assert.equal(reply.headers['www-authenticate'], undefined, label);
}

test('the declaration is the caller plugin\'s route; the launch hands the CLI the relay, never a token or the route', async () => {
  const stored = getMcp('acme-mail-mcp');
  assert.deepEqual(stored?.transport, { type: 'plugin', plugin_id: 'acme-mail', path: '/mcp' });
  assert.equal(stored?.created_by?.agent, 'plugin:acme-mail');
  const servers = await resolveLaunchServers(['acme-mail-mcp'], (s) => mcpRelayLaunchTarget(s, { agent: 'alice', missionId: alice.id }, { port }));
  assert.equal(servers.length, 1);
  const launched = servers[0]!;
  assert.equal(launched.type, 'http');
  assert.ok(launched.type === 'http' && launched.url.startsWith(`http://127.0.0.1:${port}/mcp-relay/`));
  assert.ok(launched.type === 'http' && launched.url.endsWith('/alice'));
  const configs = [serializeMcpJson(servers) ?? '', serializeCodexMcpToml(servers) ?? ''];
  for (const config of configs) {
    assert.ok(!config.includes(alice.token), 'REQ 1: the mission api token is in no CLI configuration');
    assert.ok(!config.includes(DAEMON_TOKEN));
    assert.ok(!config.includes('/api/plugins/'), 'the CLI is not told where the plugin lives');
  }
  // Without a mission to bind the relay to, it is left out rather than handed out some other way.
  assert.deepEqual(await resolveLaunchServers(['acme-mail-mcp']), []);
});

test('REQ 1, 3: dispatched in process with the mission\'s identity; no token, relay token or Authorization reaches the plugin', async () => {
  const t = relayTarget('acme-mail-mcp', 'alice', alice.id);
  received.length = 0;
  const reply = await call(t.url, {
    // A CLI may well send what it holds: the relay token, and the mission's own token as a bearer.
    headers: { ...t.headers, authorization: `Bearer ${alice.token}`, cookie: 'timon_session=abc', 'mcp-session-id': 'sess-1' },
    body: RPC,
  });
  assert.equal(reply.status, 200, reply.body);
  assert.deepEqual(JSON.parse(reply.body), { jsonrpc: '2.0', id: 7, result: { mission: alice.id } });
  const hit = received.at(-1)!;
  assert.equal(hit.path, '/api/plugins/acme-mail/mcp', 'the plugin sees its own route, not the relay path');
  assert.deepEqual(hit.body, JSON.parse(RPC), 'parsed by the daemon\'s own body parser');
  assert.equal(hit.authKind, 'api-token', 'the identity of a request bearing the mission\'s token');
  assert.equal(hit.caller, 'mission', 'REQ 3: a mission, never a person');
  assert.equal(hit.callerMission, alice.id);
  assert.equal(hit.userId, owner.id, 'acting for the mission\'s account');
  assert.equal(hit.headers.authorization, undefined);
  assert.equal(hit.headers.cookie, undefined);
  assert.equal(hit.headers[MCP_RELAY_HEADER], undefined);
  assert.equal(hit.headers['mcp-session-id'], 'sess-1', 'the MCP session travels');
  const seen = JSON.stringify(hit);
  for (const secret of [alice.token, t.headers[MCP_RELAY_HEADER]!, 'timon_session']) {
    assert.ok(!seen.includes(secret), 'REQ 1: nothing the CLI authenticates with reaches the plugin, rawHeaders included');
  }
});

test('REQ 3: a human-only route of the plugin refuses the mission', async () => {
  const t = relayTarget('acme-mail-human', 'alice', alice.id);
  const reply = await call(t.url, { headers: t.headers, body: RPC });
  assert.equal(reply.status, 403);
  assert.deepEqual(JSON.parse(reply.body), { error: 'people only' });
});

test('REQ 2: one agent\'s relay token never reaches the route as another agent or mission', async () => {
  const a = relayTarget('acme-mail-mcp', 'alice', alice.id);
  const b = relayTarget('acme-mail-mcp', 'bob', bob.id);
  const route = new URL(a.url).pathname.split('/')[2]!;
  const key = mcpRelayKey();
  assert.ok(key);
  received.length = 0;
  const cases: Array<[string, string, Record<string, string>]> = [
    ['anonymous', a.url, {}],
    ["bob's token on alice's path", a.url, b.headers],
    ["alice's token on bob's path", b.url, a.headers],
    ['alice\'s token with bob\'s mission', a.url, { [MCP_RELAY_HEADER]: a.headers[MCP_RELAY_HEADER]!.replace(alice.id, bob.id) }],
    ['minted for alice with a mission of bob', a.url, { [MCP_RELAY_HEADER]: mintMcpRelayToken(key, route, 'alice', bob.id) }],
    ['the mission api token as a relay token', a.url, { [MCP_RELAY_HEADER]: alice.token }],
    ['the mission api token as a bearer', a.url, { authorization: `Bearer ${alice.token}` }],
    ['another server\'s route', a.url.replace(route, mcpRelayRoute('acme-mail-human', 'plugin:["acme-mail","/human"]')), a.headers],
  ];
  for (const [label, url, headers] of cases) {
    const reply = await call(url, { headers, body: RPC });
    assert.equal(reply.status, 403, label);
    assert.deepEqual(JSON.parse(reply.body), { error: 'forbidden' }, label);
  }
  assert.equal(received.length, 0, 'nothing reached the plugin');
  // Another mission of the same agent has its own token, which works for that mission only.
  const second = relayTarget('acme-mail-mcp', 'alice', alice2.id);
  const reply = await call(second.url, { headers: second.headers, body: RPC });
  assert.equal(JSON.parse(reply.body).result.mission, alice2.id);
});

test('REQ 2: detaching the server, or deleting the declaration, closes the route at the next request', async () => {
  await as(admin, () => plugin.mcpServers.put('acme-mail-cut', { transport: { type: 'plugin', path: '/mcp' } }));
  const t = relayTarget('acme-mail-cut', 'alice', alice.id);
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 200);
  detached.add('alice:acme-mail-cut');
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 403, 'detached');
  detached.delete('alice:acme-mail-cut');
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 200);
  // Moved to another path: another route, the old one leads nowhere.
  await as(admin, () => plugin.mcpServers.put('acme-mail-cut', { transport: { type: 'plugin', path: '/mcp/v2' } }));
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 403, 'moved');
  assert.equal(await as(admin, () => plugin.mcpServers.rm('acme-mail-cut')), true);
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 403, 'deleted');
});

test('REQ 5: a foreign Host or a forwarded request is refused even with the right token', async () => {
  const t = relayTarget('acme-mail-mcp', 'alice', alice.id);
  received.length = 0;
  const refused: Array<Record<string, string>> = [
    { host: 'attacker.example' },
    { host: `attacker.example:${port}` },
    { host: '192.168.1.20' },
    { 'x-forwarded-for': '203.0.113.9' },
    { forwarded: 'for=203.0.113.9' },
  ];
  for (const headers of refused) {
    const reply = await call(t.url, { headers: { ...t.headers, ...headers }, body: RPC });
    assert.equal(reply.status, 403, JSON.stringify(headers));
  }
  assert.equal(received.length, 0);
});

test('a path the plugin does not serve answers as a server not connected', async () => {
  const t = relayTarget('acme-mail-missing', 'alice', alice.id);
  assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'no such route');
});

const plainUrl = (pluginId: string) => `http://127.0.0.1:${port}/api/plugins/${pluginId}/mcp`;

/** Runs `fn` under a paid licence that is not a developer one: a superadmin's missions keep the cap. */
async function asPlainLicense(fn: () => Promise<void>): Promise<void> {
  setLicenseState(paidTestLicense());
  try { await fn(); } finally { setLicenseState(developerLicense()); }
}

test('the mission token cap itself is unchanged: it holds no plugin use', () => {
  assert.ok(!MISSION_TOKEN_PERMISSIONS.some((p) => p.startsWith('plugin:') || p === '*'));
});

test('GRANT 3 / REQ 6: an account not allowed the plugin is refused, through the relay and plainly, never with a 401', async () => {
  grantTestPermissions(dbApi, ordinary.id, []);
  const plain = await call(plainUrl('acme-mail'), { headers: { authorization: `Bearer ${carol.token}` }, body: RPC });
  assert.equal(plain.status, 404, 'a plain request with the mission\'s own token');
  const t = relayTarget('acme-mail-mcp', 'carol', carol.id);
  received.length = 0;
  assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'through the relay');
  // Allowed another plugin only: still not this one.
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-cal']);
  assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'another plugin\'s grant');
  assert.equal(received.length, 0);
  grantTestPermissions(dbApi, ordinary.id, []);
});

test('GRANT 1: an ordinary account allowed the plugin: the relay works, a plain request with the mission token stays refused', async () => {
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-mail']);
  try {
    const plain = await call(plainUrl('acme-mail'), { headers: { authorization: `Bearer ${carol.token}` }, body: RPC });
    assert.equal(plain.status, 404, 'the token itself keeps the cap');
    const t = relayTarget('acme-mail-mcp', 'carol', carol.id);
    received.length = 0;
    const reply = await call(t.url, { headers: t.headers, body: RPC });
    assert.equal(reply.status, 200, reply.body);
    assert.equal(JSON.parse(reply.body).result.mission, carol.id);
    const hit = received.at(-1)!;
    assert.equal(hit.authKind, 'api-token');
    assert.equal(hit.caller, 'mission');
    assert.equal(hit.callerMission, carol.id);
    assert.equal(hit.userId, ordinary.id);
    assert.ok(hit.permissions?.includes('plugin:acme-mail'));
    // Still refused plainly after the relayed call: the grant was stored nowhere.
    const after = await call(plainUrl('acme-mail'), { headers: { authorization: `Bearer ${carol.token}` }, body: RPC });
    assert.equal(after.status, 404, 'the grant did not outlive the relayed request');
  } finally {
    grantTestPermissions(dbApi, ordinary.id, []);
  }
});

test('GRANT 2: a superadmin that is not a developer account: the relay works, a plain request stays refused', async () => {
  await asPlainLicense(async () => {
    const plain = await call(plainUrl('acme-mail'), { headers: { authorization: `Bearer ${alice.token}` }, body: RPC });
    assert.equal(plain.status, 404, 'a superadmin\'s mission token keeps the cap');
    const t = relayTarget('acme-mail-mcp', 'alice', alice.id);
    received.length = 0;
    const reply = await call(t.url, { headers: t.headers, body: RPC });
    assert.equal(reply.status, 200, reply.body);
    assert.equal(JSON.parse(reply.body).result.mission, alice.id);
    const hit = received.at(-1)!;
    assert.equal(hit.authKind, 'api-token');
    assert.equal(hit.caller, 'mission');
    assert.ok(hit.permissions?.includes('plugin:acme-mail'));
    assert.ok(!hit.permissions?.includes('*'), 'the cap plus one plugin, not the account\'s full authority');
    const after = await call(plainUrl('acme-mail'), { headers: { authorization: `Bearer ${alice.token}` }, body: RPC });
    assert.equal(after.status, 404, 'the grant did not outlive the relayed request');
  });
});

test('GRANT 4: the dispatch to one plugin never carries another one, even attached to the same agent', async () => {
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-mail', 'plugin:acme-cal']);
  try {
    const mail = relayTarget('acme-mail-mcp', 'dave', dave.id);
    const cal = relayTarget('acme-cal-mcp', 'dave', dave.id);
    received.length = 0;
    otherReceived.length = 0;
    assert.equal((await call(mail.url, { headers: mail.headers, body: RPC })).status, 200);
    const inMail = received.at(-1)!;
    assert.ok(inMail.permissions?.includes('plugin:acme-mail'));
    assert.ok(!inMail.permissions?.some((p) => p === 'plugin:acme-cal' || p === 'plugin:*' || p === '*'), 'no grant of the other plugin');
    assert.equal(inMail.seesOther, false, 'the other plugin is hidden from this identity');
    assert.equal(otherReceived.length, 0, 'the other plugin received nothing');
    assert.equal(JSON.parse((await call(cal.url, { headers: cal.headers, body: RPC })).body).result.plugin, 'acme-cal');
    const inCal = otherReceived.at(-1)!;
    assert.ok(inCal.permissions?.includes('plugin:acme-cal'));
    assert.ok(!inCal.permissions?.includes('plugin:acme-mail'));
    assert.equal(inCal.seesFirst, false);
    // The other plugin's routes stay out of reach of the mission's token itself.
    const plain = await call(plainUrl('acme-cal'), { headers: { authorization: `Bearer ${dave.token}` }, body: RPC });
    assert.equal(plain.status, 404);
  } finally {
    grantTestPermissions(dbApi, ordinary.id, []);
  }
});

test('GRANT 6: a human-only route of the plugin still refuses a relayed mission the grant let in', async () => {
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-mail']);
  try {
    const t = relayTarget('acme-mail-human', 'carol', carol.id);
    const reply = await call(t.url, { headers: t.headers, body: RPC });
    assert.equal(reply.status, 403);
    assert.deepEqual(JSON.parse(reply.body), { error: 'people only' });
  } finally {
    grantTestPermissions(dbApi, ordinary.id, []);
  }
});

test('GRANT 5 / REQ 6: the account losing the plugin, or its access, is refused at the next call with the same token', async () => {
  // The account's rights are read again at every call.
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-mail']);
  const t = relayTarget('acme-mail-mcp', 'carol', carol.id);
  assert.equal(JSON.parse((await call(t.url, { headers: t.headers, body: RPC })).body).result.mission, carol.id);
  grantTestPermissions(dbApi, ordinary.id, []);
  assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'plugin taken from the account');
  grantTestPermissions(dbApi, ordinary.id, ['plugin:acme-mail']);
  assert.equal((await call(t.url, { headers: t.headers, body: RPC })).status, 200);
  dbApi.setUserStatus(ordinary.id, 'disabled');
  try {
    assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'ordinary account disabled');
  } finally {
    dbApi.setUserStatus(ordinary.id, 'active');
  }
  // The mission's token revoked: so is the relay's identity.
  const ended = mission('carol', ordinary.id);
  const e = relayTarget('acme-mail-mcp', 'carol', ended.id);
  assert.equal((await call(e.url, { headers: e.headers, body: RPC })).status, 200);
  dbApi.revokeApiTokensForMission(ended.id);
  assertNotConnected(await call(e.url, { headers: e.headers, body: RPC }), 'no live token');
  grantTestPermissions(dbApi, ordinary.id, []);
  // A superadmin's account disabled, under a plain licence.
  const a = relayTarget('acme-mail-mcp', 'alice', alice.id);
  await asPlainLicense(async () => {
    assert.equal((await call(a.url, { headers: a.headers, body: RPC })).status, 200);
    dbApi.setUserStatus(owner.id, 'disabled');
    try {
      assertNotConnected(await call(a.url, { headers: a.headers, body: RPC }), 'superadmin account disabled');
    } finally {
      dbApi.setUserStatus(owner.id, 'active');
    }
  });
});

test('a plugin unloaded: left out of launches, the relay answers not connected', async () => {
  const t = relayTarget('acme-mail-mcp', 'alice', alice.id);
  assert.equal(pluginServesRoutes('acme-mail'), true);
  await fiber.fiber.dispose();
  assert.equal(pluginServesRoutes('acme-mail'), false);
  assert.deepEqual(await resolveLaunchServers(['acme-mail-mcp'], (s) => mcpRelayLaunchTarget(s, { agent: 'alice', missionId: alice.id }, { port })), []);
  received.length = 0;
  assertNotConnected(await call(t.url, { headers: t.headers, body: RPC }), 'unloaded');
  assert.equal(received.length, 0);
  // Its declaration stays, as a person may still want it back; deleting it is a gesture of its own.
  assert.ok(getMcp('acme-mail-mcp'));
  deleteMcp('acme-mail-mcp');
});

test('REQ 1: neither a mission api token nor a relay token was ever logged', () => {
  const all = logged.join('\n');
  for (const secret of [alice.token, alice2.token, bob.token, carol.token, dave.token, DAEMON_TOKEN]) {
    assert.ok(!all.includes(secret), 'a token reached the logs');
  }
  assert.ok(!/m-[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}/.test(all), 'a relay token reached the logs');
});

test.after(async () => {
  server.close();
  await otherFiber.fiber.dispose();
  await root.fiber.dispose();
});
