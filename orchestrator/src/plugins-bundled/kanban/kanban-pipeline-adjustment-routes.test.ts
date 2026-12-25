/**
 * The routes of a project's pipeline adjustments
 * (`kanban-pipeline-adjustment-routes.ts`), behind the real authentication
 * middleware: anonymous 401 on every route; a mission token reads but never
 * writes (a superadmin's mission included); writing needs
 * `kanban-pipelines:manage` AND `projects:manage`; a refusal names its field
 * without repeating what was sent; a pipeline read with `?project=` shows the
 * project's adjustment; a pipeline change reports the adjustments it no
 * longer fits.
 *
 * `npm test -- src/plugins-bundled/kanban/kanban-pipeline-adjustment-routes.test.ts`
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-pipeline-adjustment-routes-'));
await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { mkAgent } = await import('../../../tests/helpers/kanban-chain.js');
const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { createKanbanPipeline } = await import('../../kanban-pipelines.js');
const { registerKanbanPipelineRoutes, KANBAN_PIPELINES_MANAGE } = await import('./kanban-pipeline-routes.js');
const { registerKanbanPipelineAdjustmentRoutes } = await import('./kanban-pipeline-adjustment-routes.js');

const boss = createTestAccount(dbApi, { email: 'boss@example.test', name: 'Boss', passwordHash: 'x', isSuperadmin: true });
const editor = createTestAccount(dbApi, { email: 'editor@example.test', name: 'Editor', passwordHash: 'x' });
const designer = createTestAccount(dbApi, { email: 'designer@example.test', name: 'Designer', passwordHash: 'x' });
const reader = createTestAccount(dbApi, { email: 'reader@example.test', name: 'Reader', passwordHash: 'x' });
grantTestPermissions(dbApi, editor.id, ['kanban:read', KANBAN_PIPELINES_MANAGE, 'projects:manage']);
// The pipelines' right without the project's.
grantTestPermissions(dbApi, designer.id, ['kanban:read', KANBAN_PIPELINES_MANAGE]);
grantTestPermissions(dbApi, reader.id, ['kanban:read', 'projects:manage']);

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
  designer: { cookie: sessionOf(designer.id) },
  reader: { cookie: sessionOf(reader.id) },
  bossMission: { authorization: `Bearer ${missionTokenOf(boss.id)}` },
  editorMission: { authorization: `Bearer ${missionTokenOf(editor.id)}` },
};
type Caller = keyof typeof CALLERS;

const SHOP = 'shop';
const DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-adjust-routes-shop-')));
dbApi.upsertProject(SHOP, { cwd: DIR });
mkAgent('shop.coder', DIR, 'coder', SHOP);
mkAgent('shop.writer', DIR, 'research', SHOP);
// Owned by the editor: the boss sees it too.
const FLOW = createKanbanPipeline({
  id: 'flow', name: 'Flow',
  steps: [
    { id: 'write', agentType: 'coder', repository: 'writes_worktree', instructions: 'Write it.', on: { pass: 'note' } },
    { id: 'note', agentType: 'research', repository: 'none', instructions: 'Note it.', terminal: true },
  ],
}, { id: editor.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(editor.id) }, { checkModels: () => [] }).definition;

const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerKanbanPipelineRoutes(app);
registerKanbanPipelineAdjustmentRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & {
  adjustment?: { steps: Record<string, Record<string, unknown>>; issues: unknown[] };
  adjustments?: unknown[]; effective?: { steps: { instructions: string }[] } | null;
  issues?: { path: unknown[]; message: string }[]; adjustments_unfit?: { project: string }[];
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

const one = `/api/kanban/projects/${SHOP}/pipeline-adjustments/${FLOW.id}`;
const ROUTES = [
  { name: 'list', method: 'GET', path: `/api/kanban/projects/${SHOP}/pipeline-adjustments`, body: undefined, write: false },
  { name: 'get', method: 'GET', path: one, body: undefined, write: false },
  { name: 'put', method: 'PUT', path: one, body: { steps: { write: { instructions: 'Refused.' } } }, write: true },
  { name: 'delete', method: 'DELETE', path: one, body: undefined, write: true },
] as const;

const stored = () => dbApi.getKanbanPipelineAdjustment(SHOP, FLOW.id);

async function seed(): Promise<void> {
  const r = await call('PUT', one, 'editor', { steps: { write: { instructions: 'Seeded.' } } });
  assert.equal(r.status, 200, r.text);
}

for (const route of ROUTES) {
  test(`${route.name}: an anonymous request is refused with 401, nothing written`, async () => {
    await seed();
    const before = stored();
    const r = await call(route.method, route.path, 'anonymous', route.body);
    assert.equal(r.status, 401);
    assert.equal(r.text.includes('Seeded'), false);
    assert.deepEqual(stored(), before);
  });
}

for (const route of ROUTES.filter((r) => r.write)) {
  test(`${route.name}: a mission token never writes, not even a superadmin's mission`, async () => {
    await seed();
    const before = stored();
    for (const as of ['bossMission', 'editorMission'] as const) {
      const r = await call(route.method, route.path, as, route.body);
      assert.equal(r.status, 403, `${as}: ${r.text}`);
    }
    assert.deepEqual(stored(), before);
  });

  test(`${route.name}: the pipelines' right alone, or the project's alone, is refused`, async () => {
    await seed();
    const before = stored();
    for (const as of ['designer', 'reader'] as const) {
      const r = await call(route.method, route.path, as, route.body);
      assert.equal(r.status, 403, `${as}: ${r.text}`);
    }
    assert.deepEqual(stored(), before);
  });
}

test('a mission reads the adjustment its chain would run with', async () => {
  await seed();
  const r = await call('GET', one, 'editorMission');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.adjustment?.steps, { write: { instructions: 'Seeded.' } });
  assert.equal(r.json.effective?.steps[0]?.instructions, 'Seeded.');
  const list = await call('GET', `/api/kanban/projects/${SHOP}/pipeline-adjustments`, 'editorMission');
  assert.equal(list.json.adjustments?.length, 1);
});

test('a person with both rights, the boss and the operator write; an unknown project is a 404', async () => {
  for (const as of ['editor', 'boss', 'daemon'] as const) {
    const r = await call('PUT', one, as, { steps: { note: { instructions: `By ${as}.` } } });
    assert.equal(r.status, 200, `${as}: ${r.text}`);
    assert.deepEqual(r.json.adjustment?.steps, { note: { instructions: `By ${as}.` } });
  }
  assert.equal((await call('PUT', '/api/kanban/projects/nowhere/pipeline-adjustments/flow', 'editor', { steps: {} })).status, 404);
  assert.equal((await call('GET', '/api/kanban/projects/shop/pipeline-adjustments/unknown', 'editor')).status, 404);
  const reset = await call('DELETE', one, 'editor');
  assert.equal(reset.status, 200, reset.text);
  assert.equal(stored(), undefined);
});

test('a refusal names the field, never what was sent', async () => {
  const arrows = await call('PUT', one, 'editor', { steps: { write: { on: { pass: 'sk_live_arrow' } } } });
  assert.equal(arrows.status, 400, arrows.text);
  assert.deepEqual(arrows.json.issues?.[0]?.path, ['steps', 'write', 'on']);
  assert.doesNotMatch(arrows.text, /sk_live_arrow/);
  const type = await call('PUT', one, 'editor', { steps: { write: { agentType: 'research' } } });
  assert.equal(type.status, 400);
  assert.deepEqual(type.json.issues?.[0]?.path, ['steps', 'write', 'agentType']);
  const key = await call('PUT', one, 'editor', { steps: { write: { sk_live_key: 1 } } });
  assert.equal(key.status, 400);
  assert.doesNotMatch(key.text, /sk_live_key/);
  const builtin = await call('PUT', `/api/kanban/projects/${SHOP}/pipeline-adjustments/full`, 'editor', { steps: {} });
  assert.equal(builtin.status, 403);
  const landing = await call('PUT', one, 'editor', { steps: {}, landing: { branch: 'job', finish: 'sk_live_finish' } });
  assert.equal(landing.status, 400, landing.text);
  assert.deepEqual(landing.json.issues?.[0]?.path, ['landing']);
  assert.match(landing.text, /not adjusted per project/);
  assert.doesNotMatch(landing.text, /sk_live_finish/);
});

test('a pipeline read for a project shows its adjustment; a change it no longer fits is reported', async () => {
  await seed();
  const read = await call('GET', `/api/kanban/pipelines/${FLOW.id}?project=${SHOP}`, 'editor');
  assert.equal(read.status, 200, read.text);
  assert.deepEqual(read.json.adjustment?.steps, { write: { instructions: 'Seeded.' } });
  assert.equal(read.json.effective?.steps[0]?.instructions, 'Seeded.');
  const plain = await call('GET', `/api/kanban/pipelines/${FLOW.id}`, 'editor');
  assert.equal(plain.json.adjustment, undefined);

  await call('PUT', one, 'editor', { steps: { note: { instructions: 'Shop notes.' } } });
  const changed = await call('PATCH', `/api/kanban/pipelines/${FLOW.id}`, 'editor', {
    steps: [{ id: 'write', agentType: 'coder', repository: 'writes_worktree', instructions: 'Write it.', terminal: true }],
  });
  assert.equal(changed.status, 200, changed.text);
  assert.deepEqual(changed.json.adjustments_unfit?.map((a) => a.project), [SHOP]);
  // Kept, and its issues listed.
  const kept = await call('GET', one, 'editor');
  assert.deepEqual(kept.json.adjustment?.steps, { note: { instructions: 'Shop notes.' } });
  assert.equal(kept.json.adjustment?.issues.length, 1);
  assert.equal(kept.json.effective, null);
});
