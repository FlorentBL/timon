/**
 * The inventory of holders and the deletion of `secrets.env` (secrets refonte
 * 5/6). Isolated TIMON_HOME, witness on 127.0.0.1:0.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { existsSync, writeFileSync } from 'node:fs';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-secrets-holders-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerSecretRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { SETUP_ROLE_PRESETS } = await import('../../../tests/helpers/presets.js');
const { callerFromRequest } = await import('./caller.js');

const TOKEN = 'witness-daemon-token';

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerSecretRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
assert.notEqual(port, 3000, 'the witness must not take the production port');
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

function sessionCookie(res: Response): string | undefined {
  const lines = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')!] : []);
  for (const line of lines) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return undefined;
}

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string } = {},
): Promise<{ status: number; json: unknown; text: string; res: Response }> {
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
  return { status: res.status, json, text, res };
}

/** A right-check 403 keeps `error: 'forbidden'` and now carries a stable `code`. */
function assertForbidden(json: unknown): void {
  const body = json as { error?: unknown; code?: unknown };
  assert.equal(body.error, 'forbidden');
  assert.equal(typeof body.code, 'string');
}

const setup = await call('POST', '/api/auth/setup', {
  body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' },
});
assert.equal(setup.status, 201);
const adminCookie = sessionCookie(setup.res)!;
assert.ok(adminCookie);

const created = await postTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', password: 'ada-secret' });
assert.equal(created.status, 201);
const adaId = (created.json as { user: { id: string } }).user.id;
const employeePreset = SETUP_ROLE_PRESETS.find((p) => p.key === 'employee');
assert.ok(employeePreset);
grantTestPermissions(dbApi, adaId, [...employeePreset.permissions]);
const adaLogin = await call('POST', '/api/auth/login', {
  body: { email: 'ada@example.com', password: 'ada-secret' },
});
const adaCookie = sessionCookie(adaLogin.res)!;
assert.ok(adaCookie);

const managerCreated = await postTestAccount(dbApi, { email: 'vault@example.com', name: 'Vault', password: 'vault-secret' });
assert.equal(managerCreated.status, 201);
const managerId = (managerCreated.json as { user: { id: string } }).user.id;
grantTestPermissions(dbApi, managerId, ['secrets:manage']);
const managerLogin = await call('POST', '/api/auth/login', {
  body: { email: 'vault@example.com', password: 'vault-secret' },
});
const managerCookie = sessionCookie(managerLogin.res)!;
assert.ok(managerCookie);

// A caller who may only BROKER secrets — the narrow permission the mission cap
// carries — not read/create/delete the vault.
const brokerCreated = await postTestAccount(dbApi, { email: 'broker@example.com', name: 'Broker', password: 'broker-secret' });
assert.equal(brokerCreated.status, 201);
const brokerId = (brokerCreated.json as { user: { id: string } }).user.id;
grantTestPermissions(dbApi, brokerId, ['secrets:broker']);
const brokerLogin = await call('POST', '/api/auth/login', {
  body: { email: 'broker@example.com', password: 'broker-secret' },
});
const brokerCookie = sessionCookie(brokerLogin.res)!;
assert.ok(brokerCookie);


const SOURCE_FILE = join(process.env.TIMON_HOME!, 'secrets.env');

test('the inventory needs secrets:manage, and a session or the daemon token reads it', async () => {
  assert.equal((await call('GET', '/api/secrets/holders')).status, 401);
  const employee = await call('GET', '/api/secrets/holders', { cookie: adaCookie });
  assert.equal(employee.status, 403);
  assertForbidden(employee.json);
  assert.equal((await call('GET', '/api/secrets/holders', { cookie: managerCookie })).status, 200);
  assert.equal((await call('GET', '/api/secrets/holders', { bearer: TOKEN })).status, 200);
});

test('the inventory lists every holder with counts and never a value', async () => {
  await call('POST', '/api/secrets', { bearer: TOKEN, body: { name: 'HOLDERS_PLAIN', value: 'inventory-value-must-not-leak' } });
  const { status, json, text } = await call('GET', '/api/secrets/holders', { bearer: TOKEN });
  assert.equal(status, 200);
  assert.ok(!text.includes('inventory-value-must-not-leak'));
  const body = json as { holders: { id: string; count: number | null; rotates: boolean; manage: string | null }[] };
  const ids = body.holders.map((h) => h.id);
  for (const id of ['vault', 'mcp', 'plugin-settings', 'plugin-connections', 'plugin-own', 'machines', 'trigger-incoming', 'trigger-outgoing', 'mcp-oauth-pending', 'browser-native']) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(body.holders.find((h) => h.id === 'vault')!.count, 1);
  const native = body.holders.find((h) => h.id === 'browser-native')!;
  assert.equal(native.rotates, false);
  assert.equal(native.count, null);
  assert.equal(body.holders.find((h) => h.id === 'vault')!.manage, '/secrets');
});

test('the source file is refused to everything but a superadmin session', async () => {
  writeFileSync(SOURCE_FILE, 'FILE_ONLY_KEY=from-file\n');
  assert.equal((await call('DELETE', '/api/secrets/source-file')).status, 401);
  assert.equal((await call('DELETE', '/api/secrets/source-file', { bearer: TOKEN })).status, 403);
  const manager = await call('DELETE', '/api/secrets/source-file', { cookie: managerCookie });
  assert.equal(manager.status, 403);
  assert.equal((await call('DELETE', '/api/secrets/source-file', { cookie: adaCookie })).status, 403);
  assert.ok(existsSync(SOURCE_FILE), 'nothing was deleted');
});

test('the source file stays while the vault misses a key, and goes when it holds all', async () => {
  writeFileSync(SOURCE_FILE, 'SRC_ONE=one-value\nSRC_TWO=two-value\n');
  await call('POST', '/api/secrets', { bearer: TOKEN, body: { name: 'SRC_ONE', value: 'one-value' } });
  // SRC_TWO is in the vault with another value: not the same.
  await call('POST', '/api/secrets', { bearer: TOKEN, body: { name: 'SRC_TWO', value: 'other-value' } });

  const refused = await call('DELETE', '/api/secrets/source-file', { cookie: adminCookie });
  assert.equal(refused.status, 409);
  assert.ok(!refused.text.includes('two-value') && !refused.text.includes('other-value'));
  assert.deepEqual((refused.json as { params: { missing: string } }).params.missing, 'SRC_TWO');
  assert.ok(existsSync(SOURCE_FILE));
  const state = (await call('GET', '/api/secrets/holders', { bearer: TOKEN })).json as { sourceFile: { exists: boolean; missing: string[] } };
  assert.deepEqual(state.sourceFile, { exists: true, keys: ['SRC_ONE', 'SRC_TWO'], missing: ['SRC_TWO'] });

  const two = dbApi.getSecretsByName('SRC_TWO')[0]!;
  await call('PUT', `/api/secrets/${two.id}`, { bearer: TOKEN, body: { value: 'two-value' } });
  const done = await call('DELETE', '/api/secrets/source-file', { cookie: adminCookie });
  assert.equal(done.status, 200);
  assert.deepEqual((done.json as { deleted: boolean }).deleted, true);
  assert.ok(!existsSync(SOURCE_FILE));
});

test('a secret with a recipient does not count as the daemon\u2019s copy', async () => {
  writeFileSync(SOURCE_FILE, 'SRC_SHARED=shared\n');
  await call('POST', '/api/secrets', { bearer: TOKEN, body: { name: 'SRC_SHARED', value: 'shared', grants: ['everyone'] } });
  const refused = await call('DELETE', '/api/secrets/source-file', { cookie: adminCookie });
  assert.equal(refused.status, 409);
  assert.ok(existsSync(SOURCE_FILE));
});
