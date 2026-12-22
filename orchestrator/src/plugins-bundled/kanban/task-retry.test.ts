/**
 * #282 — `POST /api/tasks/:id/retry` runs a BLOCKED task again now: the quota
 * wait is cleared, the chain is kept, the optional agent / backend + model
 * overrides are applied, and anything not BLOCKED is refused.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import express from 'express';
import { backendCatalog } from '../../backends/index.js';
import { dbApi } from '../../db.js';
import { runVerificationChain, VERIFICATION_MAX_ITERATIONS } from '../../verification-loop.js';
import { registerRoutes } from './routes.js';
await import('../../../tests/helpers/claude-provider.js');

const OWNER = randomUUID();
const ACTORS: Record<string, { actor: string; permissions: string[] }> = {
  writer: { actor: OWNER, permissions: ['kanban:read', 'kanban:write'] },
  reader: { actor: OWNER, permissions: ['kanban:read'] },
};

const app = express();
app.use((req, _res, next) => {
  const who = ACTORS[req.header('x-test-as') ?? ''];
  if (who) req.auth = { kind: 'api-token', isSuperadmin: false, actorId: who.actor, permissions: who.permissions };
  next();
});
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function retry(id: string, as: string | null, body: unknown = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as) headers['x-test-as'] = as;
  return fetch(`${base}/api/tasks/${id}/retry`, { method: 'POST', headers, body: JSON.stringify(body) });
}

/** A review round blocked by a usage limit, with a chain behind it. */
function seedQuotaBlocked(): string {
  const id = randomUUID();
  dbApi.createTask(id, 'Review witness', 'witness', { ownerUserId: OWNER, type: 'review', groupId: 'g-282', baseBranch: 'feat/x' });
  dbApi.setTaskVerificationMeta(id, 2, 'root-282');
  assert.equal(dbApi.setTaskInterrupted(id, 'rate_limit', 'Quota reached', Date.now() + 3_600_000), 'blocked');
  return id;
}

const claude = backendCatalog().find((b) => b.id === 'claude');
const model = claude?.models[0]?.slug;

test('retry: PENDING at once, quota wait cleared, chain fields kept', async () => {
  const id = seedQuotaBlocked();
  const before = dbApi.getTask(id);
  assert.ok(before?.quota_resets_at);
  const res = await retry(id, 'writer');
  assert.equal(res.status, 200, await res.clone().text());
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'PENDING');
  assert.equal(task?.quota_resets_at, null);
  assert.equal(task?.interrupted_reason, null);
  assert.equal(task?.blocked_reason, null);
  assert.equal(task?.iteration, 2);
  assert.equal(task?.verification_root_id, 'root-282');
  assert.equal(task?.group_id, 'g-282');
  assert.equal(task?.base_branch, 'feat/x');
  assert.equal(task?.agent_name, 'witness');
});

test('retry and requeue refuse a capped root without changing its report or review history', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'Initial code', 'witness', { ownerUserId: OWNER, type: 'code', pipeline: 'full' });
  let codeId = id;
  for (let iteration = 1; iteration <= VERIFICATION_MAX_ITERATIONS; iteration++) {
    dbApi.updateTaskStatus(codeId, 'DONE', { doneComment: `report ${iteration}` });
    const review = randomUUID();
    dbApi.createTask(review, 'Review', 'witness', { ownerUserId: OWNER, type: 'review', deps: [codeId] });
    dbApi.setTaskVerificationMeta(review, iteration, id);
    dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: changes_requested' });
    await runVerificationChain(dbApi.getTask(review)!);
    if (iteration < VERIFICATION_MAX_ITERATIONS) {
      const repair = dbApi.listTasksByVerificationRoot(id).find((t) => t.type === 'code' && t.iteration === iteration + 1);
      assert.ok(repair);
      codeId = repair.id;
    }
  }
  const root = dbApi.getTask(id);
  assert.equal(root?.status, 'BLOCKED');
  const history = dbApi.listTasksByVerificationRoot(id);
  for (const res of [
    await retry(id, 'writer'),
    await fetch(`${base}/api/tasks/${id}`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-as': 'writer' },
      body: JSON.stringify({ status: 'PENDING' }),
    }),
  ]) {
    assert.equal(res.status, 409);
    const body = await res.json() as { code: string; error: string };
    assert.equal(body.code, 'verification_cap_held');
    assert.match(body.error, /mark the chain's first task as merged with the merge commit/);
    assert.match(body.error, /create a new coding task/);
  }
  assert.deepEqual(dbApi.getTask(id), root);
  assert.deepEqual(dbApi.listTasksByVerificationRoot(id), history);

  // The card says the same, and never sends the reader to a refused gesture (#602).
  assert.match(root?.blocked_reason ?? '', /mark the chain's first task as merged with the merge commit/);
  assert.doesNotMatch(root?.blocked_reason ?? '', /unblock manually/i);

  // A round of the chain is refused with the same way out.
  const round = await fetch(`${base}/api/tasks/${codeId}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-as': 'writer' },
    body: JSON.stringify({ status: 'PENDING' }),
  });
  assert.equal(round.status, 409);
  assert.match((await round.json() as { error: string }).error, /mark the chain's first task as merged/);

  // The advertised way out is accepted as it stands.
  const merged = await fetch(`${base}/api/tasks/${id}/mark-merged`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': 'writer' },
    body: JSON.stringify({ sha: 'a'.repeat(40) }),
  });
  assert.equal(merged.status, 200, await merged.clone().text());
  assert.equal(dbApi.getTask(id)?.status, 'DONE');
  assert.equal(dbApi.getTask(id)?.merged_commit_sha, 'a'.repeat(40));
});

test('retry: an initial code task blocked by quota can still run', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'Initial code', 'witness', { ownerUserId: OWNER, type: 'code' });
  assert.equal(dbApi.setTaskInterrupted(id, 'rate_limit', 'Quota reached', Date.now() + 3_600_000), 'blocked');
  assert.equal((await retry(id, 'writer')).status, 200);
  assert.equal(dbApi.getTask(id)?.status, 'PENDING');
});

test('retry: backend and model are applied as a pair', { skip: !model }, async () => {
  const id = seedQuotaBlocked();
  const res = await retry(id, 'writer', { backend_override: 'claude', model_override: model });
  assert.equal(res.status, 200, await res.clone().text());
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'PENDING');
  assert.equal(task?.backend_override, 'claude');
  assert.equal(task?.model_override, model);
});

test('retry: a backend without its model, an unknown backend or a foreign model is refused and changes nothing', async () => {
  const id = seedQuotaBlocked();
  for (const body of [
    { backend_override: 'claude' },
    { model_override: 'm' },
    { backend_override: 'nope', model_override: 'm' },
    { backend_override: 'claude', model_override: 'not-a-model-of-claude' },
  ]) {
    const res = await retry(id, 'writer', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(dbApi.getTask(id)?.status, 'BLOCKED');
    assert.equal(dbApi.getTask(id)?.backend_override, null);
  }
});

test('retry: refused with 409 on a task that is not BLOCKED', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'Pending witness', 'witness', { ownerUserId: OWNER, type: 'research' });
  const res = await retry(id, 'writer');
  assert.equal(res.status, 409);
  assert.match(JSON.stringify(await res.json()), /only a BLOCKED task can be retried/);
  assert.equal(dbApi.getTask(id)?.status, 'PENDING');
});

test('retry: anonymous 401, read-only 403, unknown task 404', async () => {
  const id = seedQuotaBlocked();
  assert.equal((await retry(id, null)).status, 401);
  assert.equal((await retry(id, 'reader')).status, 403);
  assert.equal(dbApi.getTask(id)?.status, 'BLOCKED');
  assert.equal((await retry(randomUUID(), 'writer')).status, 404);
});
