/**
 * Default series plan — GET / PUT /api/prefs/series-plan-default (issue #203).
 * Anonymous is refused, a daemon-token without an account reads null and cannot
 * write, and one account never reads or overwrites another's default.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createTestAccount } from '../../../tests/helpers/accounts.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-default-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { SESSION_COOKIE, hashSessionToken, issueSessionToken } = await import('../../users/session.js');

const TOKEN = 'witness-series-plan-default-daemon-token';
const PATH = '/api/prefs/series-plan-default';

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: false }));
app.use(express.json());
registerRoutes(app, { setupPolicy: 'free' });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
assert.notEqual(port, 3000, 'the witness must not take the production port');
test.after(() => { server.close(); });

function sessionFor(userId: string): string {
  const raw = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 60_000 });
  return raw;
}

async function call(method: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`http://127.0.0.1:${port}${PATH}`, {
    method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  return { status: res.status, json: await res.json() as { value?: unknown } };
}

const DEFAULT = { mode: 'kanban-full', primaryPresetId: 'p-night', skipDialog: true };

test('anonymous is refused, a daemon-token without an account reads null and cannot write', async () => {
  assert.equal(dbApi.countUsers(), 0);
  assert.equal((await call('GET')).status, 401);
  assert.equal((await call('PUT', { body: { value: DEFAULT } })).status, 401);
  const get = await call('GET', { bearer: TOKEN });
  assert.equal(get.status, 200);
  assert.equal(get.json.value, null);
  assert.equal((await call('PUT', { bearer: TOKEN, body: { value: DEFAULT } })).status, 403);
});

test('each account keeps its own default; the body is strict; null forgets it', async () => {
  const ada = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: 'x', isSuperadmin: false });
  const bob = createTestAccount(dbApi, { email: 'bob@example.com', name: 'Bob', passwordHash: 'x', isSuperadmin: false });
  const adaCookie = sessionFor(ada.id);
  const bobCookie = sessionFor(bob.id);

  const put = await call('PUT', { cookie: adaCookie, body: { value: DEFAULT } });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.value, { mode: 'kanban-full', primaryPresetId: 'p-night', fallbackPresetId: null, skipDialog: true });
  assert.equal((await call('GET', { cookie: bobCookie })).json.value, null);

  assert.equal((await call('PUT', { cookie: adaCookie, body: { value: { mode: 'nope' } } })).status, 400);
  assert.equal((await call('PUT', { cookie: adaCookie, body: { value: { ...DEFAULT, extra: 1 } } })).status, 400);
  assert.deepEqual((await call('GET', { cookie: adaCookie })).json.value, put.json.value, 'a refused write changes nothing');

  assert.equal((await call('PUT', { cookie: adaCookie, body: { value: null } })).status, 200);
  assert.equal((await call('GET', { cookie: adaCookie })).json.value, null);
});
