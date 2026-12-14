/**
 * A `research` task linked to a TODO or a trigger gets no `doc` follow-up: its
 * report already lives in the TODO. A hand-launched research and the other
 * types are unchanged. A `chore` opened by a routine gets none either: it
 * replays the same job on every tick.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { db, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { agentDir } from './paths.js';
import { maybeCreateDocTask } from './doc-task.js';
await import('../tests/helpers/claude-provider.js');


const PROJECT = 'acme';
writeRoles(PROJECT, { doc: { agent: 'acme.librarian', backend: 'claude', model: 'sonnet' } });
mkdirSync(agentDir('acme.librarian'), { recursive: true });
writeFileSync(join(agentDir('acme.librarian'), 'config.json'), JSON.stringify({ role: 'librarian', project: PROJECT }));
writeFileSync(join(agentDir('acme.librarian'), 'system-prompt.md'), 'librarian');

function ranMission(taskId: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'acme.worker', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
}

async function docFor(type: TaskRow['type'], link: { todoId?: number; triggerId?: string; routineId?: string; noMission?: boolean } = {}): Promise<TaskRow | undefined> {
  const id = randomUUID();
  dbApi.createTask(id, `${type} task`, 'acme.worker', { type, project: PROJECT });
  if (link.todoId !== undefined) dbApi.setTaskTodoId(id, link.todoId);
  if (link.triggerId !== undefined) db.prepare(`UPDATE tasks SET trigger_id = ? WHERE id = ?`).run(link.triggerId, id);
  if (link.routineId !== undefined) dbApi.setTaskRoutine(id, link.routineId);
  // A task that ran has a mission; `noMission` simulates a hand-closed one.
  if (!link.noMission) ranMission(id);
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: type === 'merge' ? `merged ${'a'.repeat(40)}` : 'done' });
  await maybeCreateDocTask(dbApi.getTask(id)!);
  return dbApi.listTasks().find((t) => t.type === 'doc' && t.deps.includes(id));
}

test('research linked to a TODO gets no doc', async () => {
  assert.equal(await docFor('research', { todoId: 42 }), undefined);
});

test('research born from a trigger gets no doc', async () => {
  assert.equal(await docFor('research', { triggerId: 'trg-1' }), undefined);
});

test('a hand-launched research keeps its doc', async () => {
  assert.ok(await docFor('research'));
});

test('code and chore tasks are unchanged', async () => {
  assert.ok(await docFor('code', { todoId: 42 }));
  assert.ok(await docFor('chore'));
});

test('a chore opened by a routine gets no doc', async () => {
  assert.equal(await docFor('chore', { routineId: 'rtn-1' }), undefined);
});

test('a code or research task opened by a routine keeps its doc', async () => {
  assert.ok(await docFor('code', { routineId: 'rtn-1' }));
  assert.ok(await docFor('research', { routineId: 'rtn-1' }));
});

test('#319: a review task gets no doc, a merge and a code-only task do', async () => {
  assert.equal(await docFor('review'), undefined);
  assert.ok(await docFor('merge'));
  const id = randomUUID();
  dbApi.createTask(id, 'code only', 'acme.worker', { type: 'code', project: PROJECT, pipeline: 'code-self' });
  ranMission(id);
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'done' });
  await maybeCreateDocTask(dbApi.getTask(id)!);
  // code-self is the user's explicit fast mode: no doc, as before.
  assert.equal(dbApi.listTasks().find((t) => t.type === 'doc' && t.deps.includes(id)), undefined);
});

test('#319: a chore opened by an event trigger gets no doc', async () => {
  assert.equal(await docFor('chore', { triggerId: 'trg-1' }), undefined);
});

test('#319: a task that never had a mission gets no doc', async () => {
  assert.equal(await docFor('chore', { noMission: true }), undefined);
  assert.equal(await docFor('code', { noMission: true }), undefined);
});
