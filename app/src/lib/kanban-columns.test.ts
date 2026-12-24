import assert from 'node:assert/strict';
import test from 'node:test';
import { columnStatus, groupByColumn, splitBoard } from './kanban-columns';

test('what waits for a person is taken out of its status column, the nearest deadline first', () => {
  const person = (canAnswer: boolean, deadline: number | null = null) => ({ can_answer: canAnswer, deadline_at: deadline });
  const tasks = [
    { id: 'approve', status: 'DONE', created_at: 1, awaiting_approval: { can_resolve: false, requested_at: 20 } },
    { id: 'step', status: 'PENDING', created_at: 10, awaiting_person: person(false) },
    { id: 'urgent', status: 'PENDING', created_at: 30, awaiting_person: person(false, 500) },
    // Its assignee is gone: nothing to answer, its reason stays in Blocked.
    { id: 'blocked', status: 'BLOCKED', created_at: 1, awaiting_person: person(true) },
    { id: 'queued', status: 'PENDING', created_at: 1 },
  ];
  const steps = [
    { task_id: 'step', deadline_at: null, opened_at: 10 },
    { task_id: 'unread', deadline_at: 900, opened_at: 40 },
  ];
  const { needsYou, byColumn } = splitBoard(tasks, tasks, steps);
  assert.deepEqual(needsYou.map((e) => (e.kind === 'task' ? e.task.id : e.step.task_id)), ['urgent', 'unread', 'step', 'approve']);
  assert.deepEqual(byColumn.PENDING.map((t) => t.id), ['queued']);
  assert.deepEqual(byColumn.BLOCKED.map((t) => t.id), ['blocked']);
  assert.equal(byColumn.DONE.length, 0);
});

test('a filter narrows what waits for others, never what the viewer has to answer', () => {
  const tasks = [
    { id: 'mine', status: 'PENDING', created_at: 1, awaiting_person: { can_answer: true, deadline_at: null } },
    { id: 'decide', status: 'DONE', created_at: 2, awaiting_approval: { can_resolve: true, requested_at: 2 } },
    { id: 'theirs', status: 'PENDING', created_at: 3, awaiting_person: { can_answer: false, deadline_at: null } },
  ];
  const { needsYou } = splitBoard(tasks, [], []);
  assert.deepEqual(needsYou.map((e) => e.kind === 'task' && e.task.id), ['mine', 'decide']);
});

test('known statuses keep their own column', () => {
  const byCol = groupByColumn([
    { id: 'p', status: 'PENDING' },
    { id: 'i', status: 'IN_PROGRESS' },
    { id: 'd', status: 'DONE' },
    { id: 'b', status: 'BLOCKED' },
  ]);
  assert.deepEqual(byCol.PENDING.map((t) => t.id), ['p']);
  assert.deepEqual(byCol.IN_PROGRESS.map((t) => t.id), ['i']);
  assert.deepEqual(byCol.DONE.map((t) => t.id), ['d']);
  assert.deepEqual(byCol.BLOCKED.map((t) => t.id), ['b']);
});

test('TIM-0101: an unknown status such as CANCELLED does not throw and joins DONE', () => {
  const tasks = [
    { id: 'r', status: 'CANCELLED' },
    { id: 'x', status: 'whatever' },
    { id: 'p', status: 'PENDING' },
  ];
  let byCol: ReturnType<typeof groupByColumn<(typeof tasks)[number]>> | undefined;
  assert.doesNotThrow(() => { byCol = groupByColumn(tasks); });
  assert.deepEqual(byCol?.DONE.map((t) => t.id), ['r', 'x']);
  assert.deepEqual(byCol?.PENDING.map((t) => t.id), ['p']);
  assert.equal(byCol?.BLOCKED.length, 0);
  assert.equal(columnStatus('CANCELLED'), 'DONE');
});
