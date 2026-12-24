/**
 * Who may give an MCP server to all of Timon: the strictest of what attaching it
 * to each agent by hand asks. Real auth middleware, isolated TIMON_HOME.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mcp-scope-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { mountOfficialProviders } = await import('../../../tests/helpers/official-providers.js');
await mountOfficialProviders();
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { SESSION_COOKIE, hashSessionToken, issueSessionToken } = await import('../../users/session.js');
const { getMcp, refreshToolsCacheFromInit, setMcpScope } = await import('../../mcp.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgentRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

type Caller = { bearer: string } | { cookie: string } | null;
type Result = { status: number; json: Record<string, unknown> };

async function call(method: string, path: string, caller: Caller, body?: unknown): Promise<Result> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (caller && 'bearer' in caller) headers.authorization = `Bearer ${caller.bearer}`;
  if (caller && 'cookie' in caller) headers.cookie = caller.cookie;
  const res = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

function refused(r: Result, needle: RegExp): void {
  assert.equal(r.status, 403, JSON.stringify(r.json));
  assert.match(String(r.json.reason), needle);
}

function sessionOf(userId: string): Caller {
  const token = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(token), userId, expiresAt: Date.now() + 3_600_000, userAgent: null, createdAt: Date.now() });
  return { cookie: `${SESSION_COOKIE}=${token}` };
}

const setup = await call('POST', '/api/auth/setup', null, { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' });
assert.equal(setup.status, 201);
const adminId = (setup.json as { user: { id: string } }).user.id;

function member(name: string, permissions: string[]): Caller {
  const created = postTestAccount(dbApi, { email: `${name}@example.com`, name, password: `${name}-secret` });
  assert.equal(created.status, 201);
  grantTestPermissions(dbApi, created.json.user!.id, permissions);
  return sessionOf(created.json.user!.id);
}
const MANAGES = ['agents:manage', 'mcp:manage', 'missions:read'];
const eve = member('eve', MANAGES);
const frank = member('frank', [...MANAGES, 'agents:privileged-config']);
const vic = member('vic', ['agents:manage', 'agents:privileged-config']);
const operator: Caller = { bearer: TOKEN };

const URL = 'https://mcp.example.com/mcp';
const declare = (caller: Caller, id: string, scope?: string) =>
  call('POST', '/api/mcp', caller, { id, transport: { type: 'http', url: URL }, ...(scope === undefined ? {} : { scope }) });
const scopeOf = (caller: Caller, id: string, scope: unknown) => call('PUT', `/api/mcp/${id}/scope`, caller, { scope });

function missionOf(mode: string): Caller {
  const id = randomUUID();
  dbApi.createMission(id, `pilot.${mode}`, 'work', undefined, adminId);
  return { bearer: issueMissionApiToken(id) };
}
for (const mode of ['bypassPermissions', 'auto']) {
  const made = await call('POST', '/api/agents', operator, { name: `pilot.${mode}`, system_prompt: 'p', config: { backend: 'claude', permission_mode: mode } });
  assert.equal(made.status, 200, JSON.stringify(made.json));
}

assert.equal((await declare(operator, 'everyone', 'all')).status, 200);
assert.equal((await declare(operator, 'one')).status, 200);

test('nobody: refused before anything is read', async () => {
  assert.equal((await scopeOf(null, 'one', 'all')).status, 401);
  assert.equal((await declare(null, 'one', 'all')).status, 401);
  assert.equal(getMcp('one')?.scope, undefined);
});

test('the operator sets it, and the list and the read say it', async () => {
  const listed = (await call('GET', '/api/mcp', operator)).json.servers as Array<{ id: string; scope?: string }>;
  assert.equal(listed.find((s) => s.id === 'everyone')?.scope, 'all');
  assert.equal((await call('GET', '/api/mcp/everyone', operator)).json.scope, 'all');
  const set = await scopeOf(operator, 'one', 'all');
  assert.equal(set.status, 200);
  assert.equal(set.json.scope, 'all');
  assert.equal((await scopeOf(operator, 'one', 'agents')).json.scope, undefined);
});

test('a scope that is neither all nor agents, an unknown server, a connector', async () => {
  for (const r of [await scopeOf(operator, 'one', 'everybody'), await declare(operator, 'one', 'everybody')]) {
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'mcp_scope_invalid');
  }
  assert.equal((await call('PUT', '/api/mcp/one/scope', operator, { scope: 'all', url: URL })).status, 400);
  assert.equal((await scopeOf(operator, 'nope', 'all')).json.code, 'mcp_not_found');
  refreshToolsCacheFromInit({ tools: [], mcp_servers: [{ name: 'my-own-server', status: 'connected' }] });
  const external = await scopeOf(operator, 'ext-my-own-server', 'all');
  assert.equal(external.status, 409, JSON.stringify(external.json));
  assert.equal(external.json.code, 'mcp_scope_unsupported');
});

test('a member needs what attaching it to every agent would need', async () => {
  refused(await scopeOf(eve, 'one', 'all'), /agents:privileged-config/);
  refused(await declare(eve, 'one', 'all'), /agents:privileged-config/);
  // Rewriting a server every agent has changes what they all talk to.
  refused(await declare(eve, 'everyone'), /agents:privileged-config/);
  assert.equal((await scopeOf(vic, 'one', 'all')).status, 403, 'mcp:manage is needed as for any write');
  assert.equal(getMcp('one')?.scope, undefined);

  assert.equal((await scopeOf(frank, 'one', 'all')).status, 200);
  // Taking it back grants nothing: the usual right to manage servers is enough.
  assert.equal((await scopeOf(eve, 'one', 'agents')).status, 200);
});

test('an agent\'s token never does it outside bypassPermissions', async () => {
  const auto = missionOf('auto');
  refused(await scopeOf(auto, 'one', 'all'), /bypassPermissions/);
  refused(await declare(auto, 'one', 'all'), /bypassPermissions/);
  refused(await declare(auto, 'everyone'), /bypassPermissions/);
  assert.equal(getMcp('one')?.scope, undefined);
  assert.equal((await scopeOf(missionOf('bypassPermissions'), 'one', 'all')).status, 200);
  setMcpScope('one', 'agents');
});

// Last: the install goes members-only for good.
test('a member who does not see every project cannot reach them all', async () => {
  registerProjectMembershipSource('mcp-scope-test', () => new Map());
  refused(await scopeOf(frank, 'one', 'all'), /projects you cannot see/);
  assert.equal((await scopeOf(operator, 'one', 'all')).status, 200);
});
