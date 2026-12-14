/**
 * `/api/projects/:slug/card-timeout` (issue #79): anonymous callers are refused
 * on every verb, the daemon token reads and writes, and a write changes the
 * delay a card of the project waits. Real auth middleware, isolated TIMON_HOME,
 * witness on :0.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-project-card-timeout-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerProjectCardTimeoutRoutes } = await import('./card-timeout-routes.js');
const { createProject } = await import('../../projects.js');
const { projectCardTimeoutMs } = await import('../../project-card-timeout.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerProjectCardTimeoutRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

createProject('lib', { name: 'Library' });
const ROUTE = '/api/projects/lib/card-timeout';
const MIN = 60_000;

async function call(method: string, path: string, body?: unknown, bearer?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

test('an anonymous caller is refused on every verb', async () => {
  assert.equal((await call('GET', ROUTE)).status, 401);
  assert.equal((await call('PUT', ROUTE, { card_timeout_ms: MIN })).status, 401);
  assert.equal((await call('DELETE', ROUTE)).status, 401);
  assert.equal((await call('PUT', ROUTE, { card_timeout_ms: MIN }, 'wrong')).status, 401);
  assert.equal(projectCardTimeoutMs('lib'), null);
});

test('set, read and clear the project delay', async () => {
  let r = await call('GET', ROUTE, undefined, TOKEN);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { project: 'lib', card_timeout_ms: null, effective_ms: 5 * MIN });

  r = await call('PUT', ROUTE, { card_timeout_ms: 20 * MIN }, TOKEN);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { project: 'lib', card_timeout_ms: 20 * MIN, effective_ms: 20 * MIN });
  assert.equal(projectCardTimeoutMs('lib'), 20 * MIN);

  // The hard clamp still applies: 80 % of the 45-minute reaper.
  r = await call('PUT', ROUTE, { card_timeout_ms: 300 * MIN }, TOKEN);
  assert.equal(r.json.effective_ms, 36 * MIN);

  r = await call('DELETE', ROUTE, undefined, TOKEN);
  assert.deepEqual(r.json, { project: 'lib', card_timeout_ms: null, effective_ms: 5 * MIN });
});

test('a bad value or an unknown project is refused', async () => {
  assert.equal((await call('PUT', ROUTE, { card_timeout_ms: -1 }, TOKEN)).status, 400);
  assert.equal((await call('PUT', ROUTE, { card_timeout_ms: 'soon' }, TOKEN)).status, 400);
  assert.equal((await call('PUT', ROUTE, { card_timeout_ms: MIN, extra: 1 }, TOKEN)).status, 400);
  assert.equal((await call('PUT', '/api/projects/nope/card-timeout', { card_timeout_ms: MIN }, TOKEN)).status, 404);
});
