/**
 * Lot 4 — what a mission sees of the vault: the opening card, the message when a
 * secret opens during a run, `secret exec`, and the refusals that say what to do.
 * Isolated TIMON_HOME, witness on 127.0.0.1:0.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-secrets-agent-path-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerSecretRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { createSecret, grantSecret, readSecretValue } = await import('../../secrets/store.js');
const { afterSecretChange, receiversOf, openedNotice } = await import('./agent-path.js');

const TOKEN = 'witness-daemon-token';
const VALUE = 'agent-path-value-that-must-stay-in-exec';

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

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, text, res };
}

function sessionCookie(res: Response): string {
  const lines = res.headers.getSetCookie();
  for (const line of lines) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  throw new Error('no session cookie');
}

const setup = await call('POST', '/api/auth/setup', { body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' } });
assert.equal(setup.status, 201);
const adminCookie = sessionCookie(setup.res);
const adminId = dbApi.getUserByEmail('admin@example.com')!.id;

/** A running mission of `agent`, on `project` when given, with its own token. */
function mission(id: string, agent: string, project?: string): string {
  if (project) dbApi.createTask(`t-${id}`, id, agent, { project });
  dbApi.createMission(id, agent, id, undefined, adminId);
  if (project) dbApi.setMissionLineage(id, { taskId: `t-${id}` });
  return issueMissionApiToken(id);
}

type EventPayload = Record<string, unknown>;
function events(missionId: string, type: string): EventPayload[] {
  return dbApi.listEvents(missionId).filter((e) => e.type === type).map((e) => JSON.parse(e.payload) as EventPayload);
}

const alphaToken = mission('m-ap-alpha', 'ap.coder', 'alpha');
const loneToken = mission('m-ap-lone', 'ap.lone');

test('a mission that deposits a secret gets an opening card, and never the value', async () => {
  const r = await call('POST', '/api/secrets/provision', { bearer: alphaToken, body: { name: 'AP_CREATED', generate: {} } });
  assert.equal(r.status, 201, r.text);
  const cards = events('m-ap-alpha', 'secret_opening').filter((c) => c.name === 'AP_CREATED');
  assert.equal(cards.length, 1);
  const card = cards[0]!;
  assert.deepEqual([card.agent, card.project, card.status, card.missionId], ['ap.coder', 'alpha', 'pending', 'm-ap-alpha']);
  const value = readSecretValue((r.json as { secret: { id: string } }).secret.id);
  assert.ok(!JSON.stringify(card).includes(value), 'the card carries the value');

  const lone = await call('POST', '/api/secrets/provision', { bearer: loneToken, body: { name: 'AP_LONE', generate: {} } });
  assert.equal(lone.status, 201);
  assert.equal(events('m-ap-lone', 'secret_opening')[0]!.project, null, 'no project, no "to the project" button');
});

test('opening is a superadmin session gesture; the card closes once a recipient exists', async () => {
  const [card] = events('m-ap-alpha', 'secret_opening').filter((c) => c.name === 'AP_CREATED');
  const secretId = card!.secretId as string;
  const path = `/api/secrets/${secretId}/open`;
  const body = { missionId: 'm-ap-alpha', to: 'agent' };

  assert.equal((await call('POST', path, { body })).status, 401);
  const asMission = await call('POST', path, { bearer: alphaToken, body });
  assert.equal(asMission.status, 403, 'an agent does not open its own secrets');
  const asDaemon = await call('POST', path, { bearer: TOKEN, body });
  assert.equal(asDaemon.status, 403, 'a token is not a session');
  assert.equal(dbApi.getSecret(secretId)!.grants.length, 0);
  assert.equal(events('m-ap-alpha', 'secret_opening_resolved').length, 0);

  assert.equal((await call('POST', path, { cookie: adminCookie, body: { missionId: 'm-ap-alpha', to: 'someone-else' } })).status, 400);
  const opened = await call('POST', path, { cookie: adminCookie, body });
  assert.equal(opened.status, 200, opened.text);
  // The recipient is the mission's agent — from the row, not from the body.
  assert.deepEqual(dbApi.getSecret(secretId)!.grants.map((g) => [g.scope_kind, g.scope_ref]), [['agent', 'ap.coder']]);
  const resolved = events('m-ap-alpha', 'secret_opening_resolved');
  assert.deepEqual(resolved.map((r) => [r.id, r.status]), [[card!.id, 'opened']]);
});

test('"to the project" opens to the mission\'s project, and is refused without one', async () => {
  const created = await call('POST', '/api/secrets/provision', { bearer: alphaToken, body: { name: 'AP_FOR_PROJECT', generate: {} } });
  const id = (created.json as { secret: { id: string } }).secret.id;
  const none = await call('POST', `/api/secrets/${id}/open`, { cookie: adminCookie, body: { missionId: 'm-ap-lone', to: 'project' } });
  assert.equal(none.status, 400);
  const ok = await call('POST', `/api/secrets/${id}/open`, { cookie: adminCookie, body: { missionId: 'm-ap-alpha', to: 'project' } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(dbApi.getSecret(id)!.grants.map((g) => [g.scope_kind, g.scope_ref]), [['project', 'alpha']]);
});

test('the card also closes when the secret is granted from the Secrets page, or deleted', async () => {
  const a = await call('POST', '/api/secrets/provision', { bearer: alphaToken, body: { name: 'AP_GRANTED_ELSEWHERE', generate: {} } });
  const aId = (a.json as { secret: { id: string } }).secret.id;
  const cardA = events('m-ap-alpha', 'secret_opening').find((c) => c.name === 'AP_GRANTED_ELSEWHERE')!;
  assert.equal((await call('POST', `/api/secrets/${aId}/grants`, { cookie: adminCookie, body: { scope: 'everyone' } })).status, 200);
  assert.ok(events('m-ap-alpha', 'secret_opening_resolved').some((r) => r.id === cardA.id && r.status === 'opened'));

  const b = await call('POST', '/api/secrets/provision', { bearer: alphaToken, body: { name: 'AP_DELETED', generate: {} } });
  const bId = (b.json as { secret: { id: string } }).secret.id;
  const cardB = events('m-ap-alpha', 'secret_opening').find((c) => c.name === 'AP_DELETED')!;
  assert.equal((await call('DELETE', `/api/secrets/${bId}`, { cookie: adminCookie })).status, 200);
  assert.ok(events('m-ap-alpha', 'secret_opening_resolved').some((r) => r.id === cardB.id && r.status === 'deleted'));
});

test('a running mission is told once when a secret becomes received, and never the value', () => {
  const row = createSecret({ name: 'AP_NOTICE', value: VALUE });
  const before = receiversOf(row.id);
  assert.equal(before.size, 0);
  grantSecret(row.id, 'project:alpha');

  const sent: [string, string][] = [];
  const deliver = (missionId: string, text: string): void => { sent.push([missionId, text]); };
  afterSecretChange(row.id, before, deliver);
  assert.deepEqual(sent.map(([id]) => id), ['m-ap-alpha'], 'only the mission of project alpha receives it');
  assert.equal(sent[0]![1], openedNotice('AP_NOTICE'));
  assert.match(sent[0]![1], /timon secret exec AP_NOTICE -- <command>/);
  assert.match(sent[0]![1], /next launch/);
  assert.ok(!sent[0]![1].includes(VALUE));

  // The same secret changing again (or granted to the agent as well) says nothing more.
  grantSecret(row.id, 'agent:ap.coder');
  afterSecretChange(row.id, before, deliver);
  afterSecretChange(row.id, new Set(), deliver);
  assert.equal(sent.length, 1, 'one message per secret and mission');

  // A mission that already had it at launch (it is in `before`) is not told.
  const later = createSecret({ name: 'AP_ALREADY', value: VALUE, grants: ['project:alpha'] });
  const had = receiversOf(later.id);
  assert.ok(had.has('m-ap-alpha'));
  afterSecretChange(later.id, had, deliver);
  assert.equal(sent.length, 1);
});

test('exec resolves the rights at the call: granted, not granted, expired, brokered', async () => {
  const mk = (name: string, extra: Record<string, unknown> = {}) => createSecret({ name, value: VALUE, ...extra } as Parameters<typeof createSecret>[0]);
  mk('AP_EXEC_OK', { grants: ['project:alpha'] });
  mk('AP_EXEC_OTHER_PROJECT', { grants: ['project:beta'] });
  mk('AP_EXEC_NOT_OPEN', { grants: ['agent:someone.else'] });
  mk('AP_EXEC_LAPSED', { grants: ['project:alpha'], conditions: [{ kind: 'expires_at', ref: String(Date.now() - 1000) }] });
  mk('AP_EXEC_BROKER', {
    grants: ['project:alpha'], mode: 'broker',
    broker_spec: { type: 'http', hosts: ['api.example.com'], inject: { kind: 'header', name: 'Authorization', template: 'Bearer {{value}}' } },
  });

  const ok = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_OK'] } });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { env: { AP_EXEC_OK: VALUE } });
  assert.equal(ok.res.headers.get('cache-control'), 'no-store');
  const okRow = dbApi.getSecretsByName('AP_EXEC_OK')[0]!;
  const journal = dbApi.listSecretAccess(okRow.id, 10).filter((l) => l.kind === 'exec');
  assert.deepEqual(journal.map((l) => [l.outcome, l.mission_id, l.agent]), [['ok', 'm-ap-alpha', 'ap.coder']]);
  assert.ok(!JSON.stringify(journal).includes(VALUE));

  const lapsed = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_LAPSED'] } });
  assert.equal(lapsed.status, 403);
  assert.equal((lapsed.json as { code: string }).code, 'secret_expired');
  const lapsedRow = dbApi.getSecretsByName('AP_EXEC_LAPSED')[0]!;
  assert.deepEqual(dbApi.listSecretAccess(lapsedRow.id, 10).filter((l) => l.kind === 'exec').map((l) => [l.outcome, l.detail]), [['denied', 'secret_expired']]);

  const broker = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_BROKER'] } });
  assert.equal(broker.status, 403);
  assert.equal((broker.json as { code: string }).code, 'secret_broker_only');
  assert.match((broker.json as { error: string }).error, /timon_http_call/);
  assert.ok(!broker.text.includes(VALUE));

  const notOpen = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_NOT_OPEN'] } });
  assert.equal(notOpen.status, 403);
  assert.equal((notOpen.json as { code: string }).code, 'secret_not_granted');
  const other = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_OTHER_PROJECT'] } });
  const nonexistent = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_NO_SUCH'] } });
  // Another project's secret answers like a name that does not exist: no oracle.
  assert.equal((other.json as { error: string }).error.replace('AP_EXEC_OTHER_PROJECT', 'X'), (nonexistent.json as { error: string }).error.replace('AP_EXEC_NO_SUCH', 'X'));
  assert.equal((other.json as { code: string }).code, 'secret_not_granted');

  // All or nothing: one refusal and no value comes back.
  const mixed = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_OK', 'AP_EXEC_NOT_OPEN'] } });
  assert.equal(mixed.status, 403);
  assert.ok(!mixed.text.includes(VALUE));
  assert.deepEqual((mixed.json as { denied: { name: string }[] }).denied.map((d) => d.name), ['AP_EXEC_NOT_OPEN']);

  // Rights are read again at each call: opening it makes the next call work.
  grantSecret(dbApi.getSecretsByName('AP_EXEC_NOT_OPEN')[0]!.id, 'agent:ap.coder');
  const nowOpen = await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_NOT_OPEN'] } });
  assert.equal(nowOpen.status, 200);
});

test('exec is for a mission token only, with names it can validate', async () => {
  assert.equal((await call('POST', '/api/secrets/exec', { body: { names: ['AP_EXEC_OK'] } })).status, 401);
  const daemon = await call('POST', '/api/secrets/exec', { bearer: TOKEN, body: { names: ['AP_EXEC_OK'] } });
  assert.equal(daemon.status, 403);
  assert.ok(!daemon.text.includes(VALUE));
  const session = await call('POST', '/api/secrets/exec', { cookie: adminCookie, body: { names: ['AP_EXEC_OK'] } });
  assert.equal(session.status, 403);
  assert.equal((await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: [] } })).status, 400);
  assert.equal((await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['lower case'] } })).status, 400);
  assert.equal((await call('POST', '/api/secrets/exec', { bearer: alphaToken, body: { names: ['AP_EXEC_OK'], extra: 1 } })).status, 400);
  // Not in the URL either: a GET carries nothing and is no route.
  assert.notEqual((await call('GET', '/api/secrets/exec?names=AP_EXEC_OK', { bearer: alphaToken })).status, 200);
});

test('a mission that tries to manage the vault is told what to use instead', async () => {
  for (const [method, path] of [['GET', '/api/secrets'], ['DELETE', `/api/secrets/${dbApi.getSecretsByName('AP_EXEC_OK')[0]!.id}`]] as const) {
    const r = await call(method, path, { bearer: alphaToken });
    assert.equal(r.status, 403);
    const body = r.json as { code: string; error: string; reason: string; hint: string };
    assert.equal(body.error, 'forbidden');
    assert.match(body.reason, /does not manage the vault/);
    assert.match(body.hint, /secret_request/);
    assert.match(body.hint, /secret_create/);
  }
  assert.ok(dbApi.getSecretsByName('AP_EXEC_OK').length === 1, 'nothing was deleted');
});

test('the mission view (what secret_list shows) holds its secrets and its project\'s, never another project\'s', async () => {
  createSecret({ name: 'AP_VIEW_MINE', value: VALUE, grants: ['project:alpha'] } as Parameters<typeof createSecret>[0]);
  createSecret({ name: 'AP_VIEW_PROJECT_ONLY', value: VALUE, grants: ['project:alpha'], conditions: [{ kind: 'backend', ref: 'opencode' }] } as Parameters<typeof createSecret>[0]);
  createSecret({ name: 'AP_VIEW_BETA', value: VALUE, grants: ['project:beta'] } as Parameters<typeof createSecret>[0]);
  const r = await call('GET', '/api/secrets/effective', { bearer: alphaToken });
  assert.equal(r.status, 200);
  const body = r.json as { effective: { name: string }[]; not_received: { name: string; reason: string }[] };
  assert.ok(body.effective.some((e) => e.name === 'AP_VIEW_MINE'));
  assert.deepEqual(body.not_received.filter((n) => n.name.startsWith('AP_VIEW_')).map((n) => [n.name, n.reason]), [['AP_VIEW_PROJECT_ONLY', 'backend_condition']]);
  assert.ok(!r.text.includes('AP_VIEW_BETA'), 'another project\'s secret is named');
  assert.ok(!r.text.includes(VALUE), 'a value came back');
});
