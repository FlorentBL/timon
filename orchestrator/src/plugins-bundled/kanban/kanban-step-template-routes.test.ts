/**
 * The routes of the Kanban step library (`kanban-step-template-routes.ts`),
 * behind the real authentication middleware: anonymous 401 on every route, a
 * mission token reads but never writes (a superadmin's mission included), an
 * account without `kanban-pipelines:manage` reads but never writes, the
 * built-ins are read-only, someone else's template is a 404, a refused
 * template names its field without repeating what was sent, and a template a
 * pipeline uses cannot be deleted.
 *
 * `npm test -- src/plugins-bundled/kanban/kanban-step-template-routes.test.ts`
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-step-template-routes-'));
await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { registerKanbanPipelineRoutes, KANBAN_PIPELINES_MANAGE } = await import('./kanban-pipeline-routes.js');
const { registerKanbanStepTemplateRoutes } = await import('./kanban-step-template-routes.js');

const boss = createTestAccount(dbApi, { email: 'boss@example.test', name: 'Boss', passwordHash: 'x', isSuperadmin: true });
const editor = createTestAccount(dbApi, { email: 'editor@example.test', name: 'Editor', passwordHash: 'x' });
const other = createTestAccount(dbApi, { email: 'other@example.test', name: 'Other', passwordHash: 'x' });
const reader = createTestAccount(dbApi, { email: 'reader@example.test', name: 'Reader', passwordHash: 'x' });
const stranger = createTestAccount(dbApi, { email: 'stranger@example.test', name: 'Stranger', passwordHash: 'x' });
grantTestPermissions(dbApi, editor.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
grantTestPermissions(dbApi, other.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
grantTestPermissions(dbApi, reader.id, ['kanban:read', 'kanban:write']);

function sessionOf(userId: string): string {
  const raw = randomBytes(32).toString('hex');
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `${SESSION_COOKIE}=${encodeURIComponent(raw)}`;
}

function missionTokenOf(userId: string): string {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'witness.agent', 'brief', undefined, userId);
  return issueMissionApiToken(missionId);
}

const daemonToken = ensureDaemonToken();
const CALLERS = {
  anonymous: {} as Record<string, string>,
  daemon: { authorization: `Bearer ${daemonToken}` },
  boss: { cookie: sessionOf(boss.id) },
  editor: { cookie: sessionOf(editor.id) },
  other: { cookie: sessionOf(other.id) },
  reader: { cookie: sessionOf(reader.id) },
  stranger: { cookie: sessionOf(stranger.id) },
  bossMission: { authorization: `Bearer ${missionTokenOf(boss.id)}` },
  editorMission: { authorization: `Bearer ${missionTokenOf(editor.id)}` },
};
type Caller = keyof typeof CALLERS;

const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerKanbanPipelineRoutes(app);
registerKanbanStepTemplateRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & {
  template?: Record<string, unknown>; templates?: Record<string, unknown>[];
  code?: string; permission?: unknown; issues?: { path: unknown[]; message: string }[];
};

async function call(method: string, path: string, as: Caller, body?: unknown): Promise<{ status: number; json: Json; text: string }> {
  const headers: Record<string, string> = { ...CALLERS[as] };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* a non-JSON answer keeps an empty body */ }
  return { status: r.status, json, text };
}

/** A template that would be accepted, with no model (no catalogue here). */
function body(name = `Audit ${randomUUID().slice(0, 8)}`): Record<string, unknown> {
  return {
    name, executor: 'agent', kind: 'review', instructions: 'Look for secrets.',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  };
}

async function seed(): Promise<string> {
  const r = await call('POST', '/api/kanban/steps', 'editor', body());
  assert.equal(r.status, 201, r.text);
  return String(r.json.template?.id);
}

const stored = (id: string) => dbApi.getKanbanStepTemplate(id);

function routes(id: string) {
  return [
    { name: 'list', method: 'GET', path: '/api/kanban/steps', body: undefined, write: false },
    { name: 'get', method: 'GET', path: `/api/kanban/steps/${id}`, body: undefined, write: false },
    { name: 'create', method: 'POST', path: '/api/kanban/steps', body: body('Refused'), write: true },
    { name: 'update', method: 'PATCH', path: `/api/kanban/steps/${id}`, body: { name: 'Renamed' }, write: true },
    { name: 'duplicate', method: 'POST', path: `/api/kanban/steps/${id}/duplicate`, body: { name: 'Copied' }, write: true },
    { name: 'delete', method: 'DELETE', path: `/api/kanban/steps/${id}`, body: undefined, write: true },
  ] as const;
}
const ROUTE_NAMES = routes('x').map((r) => r.name);

const snapshot = (id: string) => ({ row: stored(id), count: dbApi.listKanbanStepTemplates().length });

for (const name of ROUTE_NAMES) {
  test(`${name}: an anonymous request is refused with 401, nothing written`, async () => {
    const id = await seed();
    const before = snapshot(id);
    const route = routes(id).find((r) => r.name === name)!;
    const r = await call(route.method, route.path, 'anonymous', route.body);
    assert.equal(r.status, 401);
    assert.equal(r.text.includes('instructions'), false, 'nothing of a template answers an anonymous caller');
    assert.deepEqual(snapshot(id), before);
  });
}

for (const name of ROUTE_NAMES.filter((n) => routes('x').find((r) => r.name === n)!.write)) {
  test(`${name}: a mission token cannot write, not even a superadmin's mission`, async () => {
    const id = await seed();
    const before = snapshot(id);
    const route = routes(id).find((r) => r.name === name)!;
    for (const as of ['bossMission', 'editorMission'] as const) {
      const r = await call(route.method, route.path, as, route.body);
      assert.equal(r.status, 403, `${as}: ${r.text}`);
      assert.equal(r.json.permission, KANBAN_PIPELINES_MANAGE);
      assert.match(r.text, /a mission never writes a Kanban step template/);
    }
    assert.deepEqual(snapshot(id), before);
  });

  test(`${name}: an account without kanban-pipelines:manage cannot write, the rights come before the body`, async () => {
    const id = await seed();
    const before = snapshot(id);
    const route = routes(id).find((r) => r.name === name)!;
    const r = await call(route.method, route.path, 'reader', route.method === 'DELETE' ? undefined : { junk: true });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.permission, KANBAN_PIPELINES_MANAGE);
    assert.deepEqual(snapshot(id), before);
  });
}

test('reading: a mission token and a reader read; an account without kanban:read does not', async () => {
  const id = await seed();
  for (const as of ['editorMission', 'reader'] as const) {
    assert.equal((await call('GET', '/api/kanban/steps', as)).status, 200, as);
  }
  assert.equal((await call('GET', `/api/kanban/steps/${id}`, 'editorMission')).status, 200);
  assert.equal((await call('GET', '/api/kanban/steps', 'stranger')).status, 403);
});

test('the list starts with the read-only built-ins; another account\'s template is a 404', async () => {
  const id = await seed();
  const list = await call('GET', '/api/kanban/steps', 'editor');
  assert.deepEqual(list.json.templates!.slice(0, 4).map((t) => [t.id, t.builtin]), [['code', true], ['review', true], ['merge', true], ['doc', true]]);
  assert.ok(list.json.templates!.some((t) => t.id === id));
  assert.equal((await call('GET', `/api/kanban/steps/${id}`, 'other')).status, 404);
  assert.equal((await call('PATCH', `/api/kanban/steps/${id}`, 'other', { name: 'Mine' })).status, 404);
  assert.equal((await call('GET', `/api/kanban/steps/${id}`, 'boss')).status, 200);
  const builtin = await call('PATCH', '/api/kanban/steps/review', 'boss', { name: 'x' });
  assert.equal(builtin.status, 403);
  assert.equal(builtin.json.code, 'kanban_step_template_read_only');
  const copy = await call('POST', '/api/kanban/steps/review/duplicate', 'other', {});
  assert.equal(copy.status, 201, copy.text);
  assert.equal(copy.json.template?.owner_user_id, other.id);
});

test('versions: a change answers the new version; ?version= reads an earlier one; a stale version is 409', async () => {
  const id = await seed();
  const v2 = await call('PATCH', `/api/kanban/steps/${id}`, 'editor', { instructions: 'Second.', version: 1 });
  assert.equal(v2.status, 200, v2.text);
  assert.equal(v2.json.template?.version, 2);
  assert.equal((await call('GET', `/api/kanban/steps/${id}?version=1`, 'editor')).json.template?.instructions, 'Look for secrets.');
  assert.equal((await call('GET', `/api/kanban/steps/${id}`, 'editor')).json.template?.instructions, 'Second.');
  const stale = await call('PATCH', `/api/kanban/steps/${id}`, 'editor', { instructions: 'Third.', version: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'kanban_step_template_conflict');
});

test('a refused template answers 400 with its issues, never repeating a key or a value', async () => {
  const r = await call('POST', '/api/kanban/steps', 'editor', { ...body(), kind: 'wizard', 'sk-live-secret': 'sk-live-secret-value' });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.json.code, 'kanban_step_template_invalid');
  assert.ok(r.json.issues!.length > 0);
  assert.doesNotMatch(r.text, /sk-live-secret/);
});

test('delete: refused with 409 while a pipeline uses the template, then allowed', async () => {
  const id = await seed();
  const flow = await call('POST', '/api/kanban/pipelines', 'editor', {
    name: `Uses ${id}`,
    steps: [
      { id: 'code', template: 'code@1', on: { pass: 'audit' } },
      { id: 'audit', template: `${id}@1`, on: { pass: 'merge', fail: 'code' } },
      { id: 'merge', template: 'merge@1', terminal: true },
    ],
  });
  assert.equal(flow.status, 201, flow.text);
  const refused = await call('DELETE', `/api/kanban/steps/${id}`, 'editor');
  assert.equal(refused.status, 409);
  assert.match(refused.text, new RegExp(`used by pipeline \\\\"${String(flow.json.pipeline?.id)}\\\\"`));
  assert.ok(stored(id));
  assert.equal((await call('DELETE', `/api/kanban/pipelines/${String(flow.json.pipeline?.id)}`, 'editor')).status, 200);
  const ok = await call('DELETE', `/api/kanban/steps/${id}`, 'editor');
  assert.equal(ok.status, 200, ok.text);
  assert.equal(stored(id), undefined);
});

test('the daemon token writes as the operator', async () => {
  const r = await call('POST', '/api/kanban/steps', 'daemon', body());
  assert.equal(r.status, 201, r.text);
});
