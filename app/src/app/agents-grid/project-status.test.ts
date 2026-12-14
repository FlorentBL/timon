import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isArchivedProject } from './project-status';

test('only the archived status counts as archived', () => {
  assert.equal(isArchivedProject({ status: 'archived' }), true);
  assert.equal(isArchivedProject({ status: ' Archived ' }), true);
  for (const status of ['active', 'paused', 'done', '', null, undefined]) {
    assert.equal(isArchivedProject({ status }), false, String(status));
  }
});
