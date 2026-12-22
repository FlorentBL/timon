import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-db-child-task-test-'));
const { db, dbApi } = await import('./db.js');

type ChildType = 'review' | 'merge';

function legacyHasChildTask(taskId: string, type: ChildType): boolean {
  for (const task of dbApi.listTasks()) {
    if (task.type !== type) continue;
    let deps: string[];
    try { deps = JSON.parse(task.deps) as string[]; } catch { continue; }
    if (deps.includes(taskId)) return true;
  }
  return false;
}

test('matches the legacy lookup for dependency arrays and exact task types', () => {
  dbApi.createTask('code-root', 'Code', 'p.coder', { type: 'code' });
  dbApi.createTask('review-child', 'Review', 'p.reviewer', {
    type: 'review',
    deps: ['unrelated', 'code-root', 'another-dependency'],
  });
  dbApi.updateTaskStatus('review-child', 'BLOCKED');
  dbApi.createTask('merge-child', 'Merge', 'p.merger', {
    type: 'merge',
    deps: ['review-child'],
  });

  const cases: [string, ChildType, boolean][] = [
    ['code-root', 'review', true],
    ['review-child', 'merge', true],
    ['code-root', 'merge', false],
    ['review-child', 'review', false],
    ['missing', 'review', false],
    ['code', 'review', false],
    ['CODE-ROOT', 'review', false],
  ];
  for (const [taskId, type, expected] of cases) {
    assert.equal(legacyHasChildTask(taskId, type), expected, `legacy ${type} for ${taskId}`);
    assert.equal(dbApi.hasChildTask(taskId, type), expected, `SQL ${type} for ${taskId}`);
  }
});

test('a run boundary excludes only completed reviews created before the run', () => {
  dbApi.createTask('review-run', 'Review', 'p.reviewer', { type: 'review', deps: ['rerun'] });
  const created = dbApi.getTask('review-run')!.created_at;
  for (const status of ['PENDING', 'IN_PROGRESS', 'BLOCKED'] as const) {
    dbApi.updateTaskStatus('review-run', status);
    assert.equal(dbApi.hasChildTask('rerun', 'review', created + 1), true, status);
  }
  dbApi.updateTaskStatus('review-run', 'DONE', { doneComment: 'verdict: changes_requested' });
  assert.equal(dbApi.hasChildTask('rerun', 'review', created + 1), false);
  assert.equal(dbApi.hasChildTask('rerun', 'review', created), true);
  assert.equal(dbApi.hasChildTask('rerun', 'review'), true);
});

test('ignores empty, invalid and non-array JSON dependencies', () => {
  dbApi.createTask('invalid-child', 'Review with invalid dependencies', 'p.reviewer', { type: 'review' });
  const setDeps = db.prepare('UPDATE tasks SET deps = ? WHERE id = ?');
  const cases = [
    { deps: '[]', legacy: false },
    { deps: '', legacy: false },
    { deps: '["parent"', legacy: false },
    { deps: '{"id":"parent"}', legacy: TypeError },
    { deps: '42', legacy: TypeError },
    { deps: 'null', legacy: TypeError },
    { deps: '"parent"', legacy: true },
  ];
  for (const { deps, legacy } of cases) {
    setDeps.run(deps, 'invalid-child');
    if (legacy === TypeError) {
      assert.throws(() => legacyHasChildTask('parent', 'review'), TypeError);
    } else {
      assert.equal(legacyHasChildTask('parent', 'review'), legacy);
    }
    assert.equal(dbApi.hasChildTask('parent', 'review'), false, JSON.stringify(deps));
  }
});

test('ignores SQL NULL dependencies', () => {
  // The current schema forbids NULL, so give the prepared statements a nullable fixture.
  db.exec('CREATE TEMP TABLE tasks AS SELECT * FROM main.tasks WHERE 0');
  try {
    db.prepare('INSERT INTO temp.tasks (type, deps) VALUES (?, ?)').run('review', null);
    assert.throws(() => legacyHasChildTask('parent', 'review'), TypeError);
    assert.equal(dbApi.hasChildTask('parent', 'review'), false);
  } finally {
    db.exec('DROP TABLE temp.tasks');
  }
});
