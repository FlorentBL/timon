/**
 * `no_account_connectors` through the agent routes: a boolean written by the config PATCH and the
 * full upsert for whoever holds `agents:manage`, refused when it is not a boolean, never written by
 * an anonymous caller or a read-only account, and read back in the agent sheet.
 * Isolated TIMON_HOME, witness on 127.0.0.1:0.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-agents-no-account-connectors-'));
process.env.TIMON_HOME = HOME;
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { agentConfig } = await import('../../paths.js');
const { SESSION_COOKIE } = await import('../../users/session.js');

const TOKEN = 'witness-daemon-token';

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgentRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

function sessionCookie(res: Response): string | undefined {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return undefined;
}

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string } = {},
): Promise<{ status: number; json: unknown; res: Response }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, res };
}

async function login(email: string, password: string, name: string, permissions: string[]): Promise<string> {
  const created = await postTestAccount(dbApi, { email, name, password });
  assert.equal(created.status, 201);
  const userId = (created.json as { user: { id: string } }).user.id;
  grantTestPermissions(dbApi, userId, permissions);
  const res = await call('POST', '/api/auth/login', { body: { email, password } });
  const cookie = sessionCookie(res.res);
  assert.ok(cookie);
  return cookie;
}

const setup = await call('POST', '/api/auth/setup', {
  body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' },
});
assert.equal(setup.status, 201);
const manager = await login('manager@example.com', 'manager-secret', 'Manager', ['agents:manage', 'agents:read']);
const reader = await login('reader@example.com', 'reader-secret', 'Reader', ['agents:read']);

const cwd = mkdtempSync(join(tmpdir(), 'timon-no-account-connectors-cwd-'));
dbApi.upsertProject('connectors-witness', { cwd });
const AGENT = 'connectors.target';
const created = await call('POST', '/api/agents', { bearer: TOKEN, body: { name: AGENT, system_prompt: 'witness', config: { cwd } } });
assert.equal(created.status, 200);

const stored = (): unknown => (JSON.parse(readFileSync(agentConfig(AGENT), 'utf8')) as { no_account_connectors?: unknown }).no_account_connectors;
const patch = (cookie: string | undefined, value: unknown) =>
  call('PATCH', `/api/agents/${AGENT}/config`, { ...(cookie ? { cookie } : {}), body: { no_account_connectors: value } });

test('a fresh agent has the switch off', async () => {
  assert.equal(stored(), undefined);
  const sheet = await call('GET', `/api/agents/${AGENT}`, { cookie: manager });
  assert.equal((sheet.json as { no_account_connectors?: unknown }).no_account_connectors, false);
});

test('an anonymous caller is refused and nothing is written', async () => {
  assert.equal((await patch(undefined, true)).status, 401);
  assert.equal(stored(), undefined);
});

test('an account without agents:manage gets a 403 and nothing is written', async () => {
  assert.equal((await patch(reader, true)).status, 403);
  const rewrite = await call('POST', '/api/agents', { cookie: reader, body: { name: AGENT, system_prompt: 'x', config: { cwd, no_account_connectors: true } } });
  assert.equal(rewrite.status, 403);
  assert.equal(stored(), undefined);
});

test('a value that is not a boolean is refused by both routes and nothing is written', async () => {
  for (const bad of ['yes', 1, null, ['true']]) {
    const r = await patch(manager, bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal((r.json as { code?: string }).code, 'agent_no_account_connectors_refused');
    const rewrite = await call('POST', '/api/agents', { cookie: manager, body: { name: AGENT, system_prompt: 'x', config: { cwd, no_account_connectors: bad } } });
    assert.equal(rewrite.status, 400, JSON.stringify(bad));
  }
  assert.equal(stored(), undefined);
});

test('a manager turns it on and off; the sheet reads it back', async () => {
  const on = await patch(manager, true);
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal(stored(), true);
  const sheet = await call('GET', `/api/agents/${AGENT}`, { cookie: manager });
  assert.equal((sheet.json as { no_account_connectors?: unknown }).no_account_connectors, true);
  assert.equal((await patch(manager, false)).status, 200);
  assert.equal(stored(), false);
});
