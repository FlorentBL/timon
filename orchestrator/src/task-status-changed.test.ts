/**
 * `tasks.status_changed_at` (TODO #589): the board's "blocked for" line and the
 * task dialog's "in this state" row read it. It must move with the status and
 * only with the status: a title or priority edit leaves it alone, which is why
 * `updated_at` could not serve.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-status-changed-test-'));

const { dbApi, db } = await import('./db.js');

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a new task starts its status at its creation', () => {
  const id = randomUUID();
  dbApi.createTask(id, 'fresh', 'tester', { type: 'chore' });
  const task = dbApi.getTask(id);
  assert.equal(task?.status_changed_at, task?.created_at);
});

test('a status change moves it, a title or priority edit does not', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'blocked later', 'tester', { type: 'chore' });
  const created = dbApi.getTask(id)!.status_changed_at!;

  await pause(15);
  dbApi.updateTask(id, { title: 'renamed', priority: 1 });
  const edited = dbApi.getTask(id)!;
  assert.equal(edited.title, 'renamed');
  assert.ok(edited.updated_at > created, 'the edit moved updated_at');
  assert.equal(edited.status_changed_at, created, 'but not the status time');

  await pause(15);
  dbApi.updateTaskStatus(id, 'BLOCKED', { blockedReason: 'waiting on a tool' });
  const blocked = dbApi.getTask(id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.ok(blocked.status_changed_at! > created, 'the block moved it');
  assert.equal(blocked.status_changed_at, blocked.updated_at, 'to the instant the statement wrote');
});

test('every writer of the status is covered, the dispatcher claim included', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'dispatched', 'tester', { type: 'chore' });
  const created = dbApi.getTask(id)!.status_changed_at!;
  await pause(15);
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'task mission');
  dbApi.assignTaskMission(id, missionId);
  assert.equal(dbApi.getTask(id)?.status, 'IN_PROGRESS');
  assert.ok(dbApi.getTask(id)!.status_changed_at! > created);
});

test('a write that leaves the status as it is does not move it', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'same status', 'tester', { type: 'chore' });
  dbApi.updateTaskStatus(id, 'BLOCKED', { blockedReason: 'first' });
  const first = dbApi.getTask(id)!.status_changed_at!;
  await pause(15);
  dbApi.updateTaskStatus(id, 'BLOCKED', { blockedReason: 'second' });
  const again = dbApi.getTask(id)!;
  assert.equal(again.blocked_reason, 'second');
  assert.equal(again.status_changed_at, first, 'still blocked since the first block');
});

test('the migration is idempotent and the trigger is installed once', () => {
  const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'tasks_status_changed_%' ORDER BY name`).all() as Array<{ name: string }>;
  assert.deepEqual(rows.map((r) => r.name), ['tasks_status_changed_ai', 'tasks_status_changed_au']);
  const cols = db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>;
  assert.equal(cols.filter((c) => c.name === 'status_changed_at').length, 1);
});
