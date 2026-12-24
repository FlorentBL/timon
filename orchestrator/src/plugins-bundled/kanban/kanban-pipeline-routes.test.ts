/**
 * The routes of the Kanban pipelines (`kanban-pipeline-routes.ts`), behind the
 * real authentication middleware: anonymous 401 on every route, a mission
 * token reads but never writes (a superadmin's mission included), an account
 * without `kanban-pipelines:manage` reads but never writes, the rights come
 * before the body, the built-ins are read-only, someone else's pipeline is a
 * 404, and a refused definition names the step and the field without
 * repeating what was sent.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-pipeline-routes-'));
await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { MISSION_TOKEN_PERMISSIONS } = await import('../../users/permissions.js');
const { registerKanbanPipelineRoutes, KANBAN_PIPELINES_MANAGE } = await import('./kanban-pipeline-routes.js');

const boss = createTestAccount(dbApi, { email: 'boss@example.test', name: 'Boss', passwordHash: 'x', isSuperadmin: true });
const editor = createTestAccount(dbApi, { email: 'editor@example.test', name: 'Editor', passwordHash: 'x' });
const reader = createTestAccount(dbApi, { email: 'reader@example.test', name: 'Reader', passwordHash: 'x' });
const stranger = createTestAccount(dbApi, { email: 'stranger@example.test', name: 'Stranger', passwordHash: 'x' });
grantTestPermissions(dbApi, editor.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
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
  reader: { cookie: sessionOf(reader.id) },
  // An account with no grant at all: not even `kanban:read`.
  stranger: { cookie: sessionOf(stranger.id) },
  // A superadmin's mission: the widest a mission token gets.
  bossMission: { authorization: `Bearer ${missionTokenOf(boss.id)}` },
  editorMission: { authorization: `Bearer ${missionTokenOf(editor.id)}` },
};
type Caller = keyof typeof CALLERS;

const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerKanbanPipelineRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & {
  pipeline?: Record<string, unknown>; pipelines?: Record<string, unknown>[];
  code?: string; error?: string; permission?: unknown; issues?: { path: unknown[]; message: string; step?: string }[];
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

/** code → review (2 rounds) → merge, no doc. */
function steps(): unknown[] {
  return [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    {
      id: 'review', kind: 'review', role: 'review', maxIterations: 2,
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      on: { pass: 'merge', fail: 'code' },
    },
    {
      id: 'merge', kind: 'merge', role: 'merge', terminal: true,
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    },
  ];
}

/** A user pipeline the editor owns, created straight through the route. */
async function seed(name = `Flow ${randomUUID().slice(0, 8)}`): Promise<string> {
  const r = await call('POST', '/api/kanban/pipelines', 'editor', { name, steps: steps() });
  assert.equal(r.status, 201, r.text);
  return String(r.json.pipeline?.id);
}

const stored = (id: string) => dbApi.getKanbanPipeline(id);

/** Every route, with a body that would succeed for the editor. */
function routes(id: string) {
  return [
    { name: 'list', method: 'GET', path: '/api/kanban/pipelines', body: undefined, write: false },
    { name: 'get', method: 'GET', path: `/api/kanban/pipelines/${id}`, body: undefined, write: false },
    { name: 'create', method: 'POST', path: '/api/kanban/pipelines', body: { name: 'Refused flow', steps: steps() }, write: true },
    { name: 'update', method: 'PATCH', path: `/api/kanban/pipelines/${id}`, body: { name: 'Renamed' }, write: true },
    { name: 'duplicate', method: 'POST', path: `/api/kanban/pipelines/${id}/duplicate`, body: { name: 'Copied' }, write: true },
    { name: 'delete', method: 'DELETE', path: `/api/kanban/pipelines/${id}`, body: undefined, write: true },
  ] as const;
}

const ROUTE_NAMES = routes('x').map((r) => r.name);

for (const name of ROUTE_NAMES) {
  test(`${name}: an anonymous request is refused with 401, nothing written`, async () => {
    const id = await seed();
    const before = { row: stored(id), count: dbApi.listKanbanPipelines().length };
    const route = routes(id).find((r) => r.name === name)!;
    const r = await call(route.method, route.path, 'anonymous', route.body);
    assert.equal(r.status, 401);
    assert.equal(r.text.includes('steps'), false, 'nothing of the pipeline answers an anonymous caller');
    assert.deepEqual({ row: stored(id), count: dbApi.listKanbanPipelines().length }, before);
  });
}

for (const name of ROUTE_NAMES.filter((n) => routes('x').find((r) => r.name === n)!.write)) {
  test(`${name}: a mission token cannot write, not even a superadmin's mission`, async () => {
    const id = await seed();
    const before = { row: stored(id), count: dbApi.listKanbanPipelines().length };
    const route = routes(id).find((r) => r.name === name)!;
    for (const as of ['bossMission', 'editorMission'] as const) {
      const r = await call(route.method, route.path, as, route.body);
      assert.equal(r.status, 403, `${as}: ${r.text}`);
      assert.equal(r.json.permission, KANBAN_PIPELINES_MANAGE);
    }
    assert.deepEqual({ row: stored(id), count: dbApi.listKanbanPipelines().length }, before);
  });

  test(`${name}: an account without ${KANBAN_PIPELINES_MANAGE} cannot write, and learns nothing of the body`, async () => {
    const id = await seed();
    const before = { row: stored(id), count: dbApi.listKanbanPipelines().length };
    const route = routes(id).find((r) => r.name === name)!;
    const r = await call(route.method, route.path, 'reader', route.body);
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.permission, KANBAN_PIPELINES_MANAGE);
    if (route.body !== undefined) {
      // The rights come before the shape: a stray field is still a 403.
      const stray = await call(route.method, route.path, 'reader', { ...route.body, escalate: true });
      assert.equal(stray.status, 403);
    }
    assert.deepEqual({ row: stored(id), count: dbApi.listKanbanPipelines().length }, before);
  });
}

test('reading needs kanban:read: an account without it gets 403 on list and get', async () => {
  const id = await seed();
  for (const route of routes(id).filter((r) => !r.write)) {
    const r = await call(route.method, route.path, 'stranger', route.body);
    assert.equal(r.status, 403, `${route.name}: ${r.text}`);
    assert.equal(r.json.permission, 'kanban:read');
    assert.equal(r.text.includes('steps'), false);
  }
});

test('the permission is outside the mission token cap', () => {
  assert.equal((MISSION_TOKEN_PERMISSIONS as readonly string[]).includes(KANBAN_PIPELINES_MANAGE), false);
});

test('a mission token and a reader read the built-ins and what their account owns', async () => {
  const id = await seed();
  for (const as of ['bossMission', 'editorMission', 'reader', 'daemon'] as const) {
    const list = await call('GET', '/api/kanban/pipelines', as);
    assert.equal(list.status, 200, `${as}: ${list.text}`);
    assert.deepEqual(list.json.pipelines!.slice(0, 3).map((p) => p.id), ['full', 'code-self', 'code-group']);
    assert.equal(list.json.pipelines![0]!.builtin, true);
    const one = await call('GET', '/api/kanban/pipelines/full', as);
    assert.equal(one.status, 200);
    assert.equal(one.json.pipeline?.id, 'full');
  }
  // The editor's mission reads the editor's pipeline; the reader does not see it.
  assert.equal((await call('GET', `/api/kanban/pipelines/${id}`, 'editorMission')).status, 200);
  const hidden = await call('GET', `/api/kanban/pipelines/${id}`, 'reader');
  assert.equal(hidden.status, 404);
  assert.equal(hidden.json.code, 'kanban_pipeline_not_found');
  const readerList = await call('GET', '/api/kanban/pipelines', 'reader');
  assert.equal(readerList.json.pipelines!.some((p) => p.id === id), false);
});

test('an account holding the permission creates, updates, duplicates and deletes its pipeline', async () => {
  const created = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Review twice', steps: steps() });
  assert.equal(created.status, 201, created.text);
  const id = String(created.json.pipeline?.id);
  assert.equal(id, 'review-twice');
  assert.equal(created.json.pipeline?.version, 1);
  assert.equal(created.json.pipeline?.builtin, false);
  assert.equal(created.json.pipeline?.owner_user_id, editor.id);

  const renamed = await call('PATCH', `/api/kanban/pipelines/${id}`, 'editor', { name: 'Review twice, renamed', version: 1 });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json.pipeline?.version, 2);
  assert.equal(renamed.json.pipeline?.name, 'Review twice, renamed');
  const stale = await call('PATCH', `/api/kanban/pipelines/${id}`, 'editor', { name: 'Late', version: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'kanban_pipeline_conflict');

  const copy = await call('POST', `/api/kanban/pipelines/${id}/duplicate`, 'editor', { id: 'review-copy' });
  assert.equal(copy.status, 201, copy.text);
  assert.equal(copy.json.pipeline?.id, 'review-copy');
  assert.equal(copy.json.pipeline?.version, 1);

  const gone = await call('DELETE', `/api/kanban/pipelines/${id}`, 'editor');
  assert.equal(gone.status, 200);
  assert.equal(stored(id), undefined);
  assert.equal((await call('GET', `/api/kanban/pipelines/${id}`, 'editor')).status, 404);
});

test('the daemon token is the operator: it writes', async () => {
  const created = await call('POST', '/api/kanban/pipelines', 'daemon', { name: 'Operator flow', steps: steps() });
  assert.equal(created.status, 201, created.text);
  assert.equal((await call('DELETE', `/api/kanban/pipelines/${String(created.json.pipeline?.id)}`, 'daemon')).status, 200);
});

test('a built-in is read-only: duplicate it to start from it', async () => {
  for (const [method, path, body] of [
    ['PATCH', '/api/kanban/pipelines/full', { name: 'Mine' }],
    ['DELETE', '/api/kanban/pipelines/code-self', undefined],
  ] as const) {
    const r = await call(method, path, 'boss', body);
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.code, 'kanban_pipeline_read_only');
  }
  const copy = await call('POST', '/api/kanban/pipelines/full/duplicate', 'editor', {});
  assert.equal(copy.status, 201, copy.text);
  assert.equal(copy.json.pipeline?.id, 'full-copy');
  assert.equal(copy.json.pipeline?.builtin, false);
  const claimed = await call('POST', '/api/kanban/pipelines', 'editor', { id: 'full', name: 'Fake', steps: steps() });
  assert.equal(claimed.status, 400);
  assert.equal(claimed.json.code, 'kanban_pipeline_invalid');
});

test('someone else\'s pipeline answers 404 to a writer, and stays as it was', async () => {
  const id = await seed();
  grantTestPermissions(dbApi, reader.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
  try {
    const before = stored(id);
    for (const [method, path, body] of [
      ['PATCH', `/api/kanban/pipelines/${id}`, { name: 'Taken' }],
      ['POST', `/api/kanban/pipelines/${id}/duplicate`, {}],
      ['DELETE', `/api/kanban/pipelines/${id}`, undefined],
    ] as const) {
      assert.equal((await call(method, path, 'reader', body)).status, 404);
    }
    assert.deepEqual(stored(id), before);
  } finally {
    grantTestPermissions(dbApi, reader.id, ['kanban:read', 'kanban:write']);
  }
});

test('a refused body names the faulty step and field', async () => {
  const stray = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Stray', steps: steps(), owner: 'someone' });
  assert.equal(stray.status, 400);
  assert.equal(stray.json.code, 'kanban_pipeline_invalid');
  // A key the schema does not declare is counted, not repeated.
  assert.match(String(stray.json.error), /unknown field: one other/);
  assert.equal(stray.text.includes('someone'), false);

  const bad = steps() as Record<string, unknown>[];
  bad[1] = { ...bad[1], maxIterations: 99 };
  const r = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Too many rounds', steps: bad });
  assert.equal(r.status, 400, r.text);
  const issue = r.json.issues!.find((i) => i.path.join('.') === 'steps.1.maxIterations');
  assert.ok(issue, r.text);
  assert.equal(issue.step, 'review');
  assert.match(String(r.json.error), /step "review" \(steps\.1\.maxIterations\)/);
  assert.equal(dbApi.listKanbanPipelines().some((p) => p.name === 'Too many rounds'), false);

  const patch = await call('PATCH', `/api/kanban/pipelines/${await seed()}`, 'editor', { steps: bad });
  assert.equal(patch.status, 400);
  assert.equal(patch.json.issues!.some((i) => i.step === 'review'), true);
});

test('a refusal never repeats a value pasted into a model field', async () => {
  const secret = 'sk-live-0123456789abcdefSECRET';
  const leaky = steps() as Record<string, unknown>[];
  leaky[0] = { ...leaky[0], backend: secret, model: secret };
  const r = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Leaky', steps: leaky });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.text.includes(secret), false, r.text);
  assert.equal(r.json.issues!.some((i) => i.step === 'code' && i.path.join('.') === 'steps.0.backend'), true, r.text);
});

test('a refusal never repeats a refused value or an unusual key, and still names the step and field', async () => {
  // Synthetic sentinels, one fault per request: the schema stops at the first
  // layer that fails, so each check must be the only one to refuse.
  const slugLike = 'sentinelzq7x9k2wrole';
  const verdictLike = 'sentinel_qz8v3m1equals';
  const targetLike = 'sentinelzq7x9k2wtarget';
  const keyLike = 'SENTINEL_KEY_0123456789abcdefghijklmnop';
  const cases: { label: string; edit: (s: Record<string, unknown>[]) => unknown; sentinel: string; path: string; step?: string }[] = [
    { label: 'role', sentinel: slugLike, path: 'steps.1.role', step: 'review',
      edit: (s) => { s[1] = { ...s[1], role: slugLike }; return s; } },
    { label: 'proof.equals', sentinel: verdictLike, path: 'steps.1.proof.0.equals', step: 'review',
      edit: (s) => { s[1] = { ...s[1], proof: [{ id: 'review_verdict', field: 'verdict', equals: verdictLike }] }; return s; } },
    { label: 'transition target', sentinel: targetLike, path: 'steps.0.on.pass', step: 'code',
      edit: (s) => { s[0] = { ...s[0], on: { pass: targetLike } }; return s; } },
    { label: 'output key', sentinel: keyLike, path: 'steps.2.output', step: 'merge',
      edit: (s) => { s[2] = { ...s[2], output: { ...(s[2]!.output as object), [keyLike]: { type: 'text' } } }; return s; } },
    { label: 'unknown step field', sentinel: keyLike, path: 'steps.0', step: 'code',
      edit: (s) => { s[0] = { ...s[0], [keyLike]: true }; return s; } },
  ];
  for (const c of cases) {
    const r = await call('POST', '/api/kanban/pipelines', 'editor', { name: `Sentinel ${c.label}`, steps: c.edit(steps() as Record<string, unknown>[]) });
    assert.equal(r.status, 400, `${c.label}: ${r.text}`);
    assert.equal(r.text.includes(c.sentinel), false, `${c.label} leaked: ${r.text}`);
    const issue = r.json.issues!.find((i) => i.path.join('.').startsWith(c.path));
    assert.ok(issue, `${c.label}: no issue at ${c.path}: ${r.text}`);
    assert.equal(issue.step, c.step, `${c.label}: ${r.text}`);
  }
  // A field the pipeline answers with, sent back unchanged, is still named.
  const named = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Named', steps: steps(), owner_user_id: keyLike });
  assert.match(String(named.json.error), /unknown field: owner_user_id/);
  assert.equal(named.text.includes(keyLike), false);
});

test('a short key the caller chose never travels back, even when it reads as a field name', async () => {
  // Short enough, and with the characters, of a real field name: only the
  // schema's own field names are repeated, never a key the caller made up.
  const short = 'sk_zq7x9k';
  const cases: { label: string; body: Record<string, unknown>; path: string; step?: string }[] = [
    { label: 'unknown top-level field', path: '', body: { name: 'Short', steps: steps(), [short]: 1 } },
    { label: 'unknown step field', path: 'steps.0', step: 'code',
      body: { name: 'Short', steps: steps().map((s, i) => (i === 0 ? { ...(s as object), [short]: 1 } : s)) } },
    { label: 'output key with a bad type', path: 'steps.2.output', step: 'merge',
      body: { name: 'Short', steps: steps().map((s, i) => (i === 2
        ? { ...(s as object), output: { merged_sha: { type: 'git_sha' }, [short]: { type: 'nope' } } } : s)) } },
  ];
  for (const c of cases) {
    const r = await call('POST', '/api/kanban/pipelines', 'editor', c.body);
    assert.equal(r.status, 400, `${c.label}: ${r.text}`);
    assert.equal(r.text.includes(short), false, `${c.label} leaked: ${r.text}`);
    const issue = r.json.issues!.find((i) => i.path.join('.').startsWith(c.path));
    assert.ok(issue, `${c.label}: no issue at ${c.path}: ${r.text}`);
    assert.equal(issue.step, c.step, `${c.label}: ${r.text}`);
  }
  // A refused step id is located by its index, never repeated as the step.
  const dup = steps() as Record<string, unknown>[];
  dup[2] = { ...dup[2], id: 'review' };
  const r = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Dup', steps: dup });
  assert.equal(r.status, 400, r.text);
  const idIssue = r.json.issues!.find((i) => i.path.join('.') === 'steps.2.id');
  assert.ok(idIssue, r.text);
  assert.equal(idIssue.step, undefined, r.text);
  assert.doesNotMatch(idIssue.message, /review/);
});

test('pipeline-extensions: anonymous 401, an account without kanban:read 403, a reader gets the declarations only', async () => {
  const { registerPluginStepKind, registerPluginProof } = await import('../../kanban-step-registry.js');
  const kind = registerPluginStepKind('acme-notes', '1.0.0', {
    id: 'post_summary', label: 'Post a summary', scope: 'job',
    configFields: { title: { type: 'text' } }, outputFields: { posted: { type: 'boolean' } },
  }, () => ({ outcome: 'pass' }));
  const proof = registerPluginProof('acme-notes', '1.0.0', { id: 'is_true', label: 'Is true', fieldType: 'boolean' }, () => true);
  try {
    assert.equal((await call('GET', '/api/kanban/pipeline-extensions', 'anonymous')).status, 401);
    assert.equal((await call('GET', '/api/kanban/pipeline-extensions', 'stranger')).status, 403);
    const r = await call('GET', '/api/kanban/pipeline-extensions', 'reader');
    assert.equal(r.status, 200, r.text);
    const body = r.json as unknown as {
      kinds: { kind: string; label: string; config_fields: object; writes_remote: boolean; run?: unknown }[];
      proofs: { proof: string; field_type: string }[];
    };
    assert.deepEqual(body.kinds.map((k) => [k.kind, k.label, k.writes_remote]), [['acme-notes:post_summary', 'Post a summary', false]]);
    assert.deepEqual(body.kinds[0]!.config_fields, { title: { type: 'text', required: true } });
    assert.equal('run' in body.kinds[0]!, false);
    assert.deepEqual(body.proofs.map((p) => [p.proof, p.field_type]), [['acme-notes:is_true', 'boolean']]);
  } finally {
    kind.dispose();
    proof.dispose();
  }
});

test('the list says, for a project it is asked about, which pipelines cannot run there and why', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { agentDir, agentConfig } = await import('../../paths.js');
  const { execFileSync } = await import('node:child_process');
  // A named agent runs only in its project's Git repository: both projects share one.
  const repo = join(process.env.TIMON_HOME!, 'routes-repo');
  execFileSync('git', ['init', '-q', repo]);
  mkdirSync(agentDir('routes.tester'), { recursive: true });
  writeFileSync(agentConfig('routes.tester'), JSON.stringify({ name: 'routes.tester', project: 'routesacme', cwd: repo }));
  for (const slug of ['routesacme', 'routesother']) dbApi.upsertProject(slug, { cwd: repo });
  const named = steps().map((s) => (s.id === 'review' ? { ...s, agent: 'routes.tester' } : s));
  const created = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Named reviewer', steps: named });
  assert.equal(created.status, 201, created.text);
  const id = String(created.json.pipeline?.id);
  const listed = async (query: string) => {
    const r = await call('GET', `/api/kanban/pipelines${query}`, 'editor');
    assert.equal(r.status, 200, r.text);
    return (r.json.pipelines as Array<{ id: string; unavailable?: unknown }>).find((p) => p.id === id)!;
  };
  assert.equal('unavailable' in await listed(''), false, 'no project asked: nothing judged');
  assert.equal('unavailable' in await listed('?project=routesacme'), false);
  assert.deepEqual((await listed('?project=routesother')).unavailable,
    { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'routes.tester' });
  // A project the daemon does not know, or a malformed one, reads as none.
  assert.equal('unavailable' in await listed('?project=no-such-project'), false);
  assert.equal('unavailable' in await listed('?project=%20bad%20'), false);
  assert.equal((await call('GET', '/api/kanban/pipelines?project=routesother', 'anonymous')).status, 401);
});

test('asked for an agent, the list judges as the task creation does, with no project as well', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { agentDir, agentConfig } = await import('../../paths.js');
  // The repository the previous test made both projects' own.
  const repo = join(process.env.TIMON_HOME!, 'routes-repo');
  const agents: Array<[string, Record<string, unknown>]> = [
    ['routes.acmeworker', { project: 'routesacme', cwd: repo }],
    ['routes.builder', { project: 'routesacme', cwd: repo }],
    // No project, no folder: nothing to read a project from.
    ['routes.loner', {}],
    // No project either, but its folder is the projects' repository.
    ['routes.repoloner', { cwd: repo }],
  ];
  for (const [name, config] of agents) {
    mkdirSync(agentDir(name), { recursive: true });
    writeFileSync(agentConfig(name), JSON.stringify({ name, ...config }));
  }
  const review = steps().map((s) => (s.id === 'review' ? { ...s, agent: 'routes.tester' } : s));
  const both = review.map((s) => (s.id === 'code' ? { ...s, agent: 'routes.builder' } : s));
  const onlyReview = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Agent reviewer', steps: review });
  const withCode = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Agent coder and reviewer', steps: both });
  assert.equal(onlyReview.status, 201, onlyReview.text);
  assert.equal(withCode.status, 201, withCode.text);
  const listed = async (query: string, id: string) => {
    const r = await call('GET', `/api/kanban/pipelines${query}`, 'editor');
    assert.equal(r.status, 200, r.text);
    return (r.json.pipelines as Array<{ id: string; unavailable?: unknown }>).find((p) => p.id === id)!;
  };
  const reviewId = String(onlyReview.json.pipeline?.id);
  const codeId = String(withCode.json.pipeline?.id);
  // The agent's own project: available.
  assert.equal('unavailable' in await listed('?agent=routes.acmeworker', reviewId), false);
  // No project at all: a named reviewer has none to run in, refused as the creation refuses it.
  assert.deepEqual((await listed('?agent=routes.loner', reviewId)).unavailable,
    { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'routes.tester' });
  // No project, but the code step's agent decides it: available, as the creation infers it.
  assert.equal('unavailable' in await listed('?agent=routes.repoloner', codeId), false);
  // ... as long as the task's own agent works in that project's repository:
  // the vacant merge post would fall to it. Never named back.
  assert.deepEqual((await listed('?agent=routes.loner', codeId)).unavailable,
    { step: 'merge', kind: 'merge', reason: 'runner_other_repo' });
  // A project the task names wins over the agent's.
  assert.equal('unavailable' in await listed('?agent=routes.repoloner&project=routesacme', reviewId), false);
  assert.ok('unavailable' in await listed('?agent=routes.acmeworker&project=routesother', reviewId));
  // A malformed agent name is not read.
  assert.equal('unavailable' in await listed('?agent=%2E%2E%2Fx', reviewId), false);
});
