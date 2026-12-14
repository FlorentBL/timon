import './test-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMissionCwd, type MissionCwdDeps } from './mission-cwd.js';

const deps = (folders: Record<string, string>, usable = true): MissionCwdDeps => ({
  projectCwd: (slug) => folders[slug] ?? null,
  usable: () => usable,
});

test('mission override wins over agent and project', () => {
  assert.equal(resolveMissionCwd({ cwdOverride: '/wt', agentCwd: '/agent', taskProject: 'p' }, deps({ p: '/proj' })), '/wt');
});

test('agent cwd wins over project', () => {
  assert.equal(resolveMissionCwd({ agentCwd: '/agent', agentProject: 'p' }, deps({ p: '/proj' })), '/agent');
});

test('project cwd is used when neither has one; task project before agent project', () => {
  const d = deps({ a: '/a', b: '/b' });
  assert.equal(resolveMissionCwd({ agentProject: 'a' }, d), '/a');
  assert.equal(resolveMissionCwd({ taskProject: 'b', agentProject: 'a' }, d), '/b');
});

test('falls back to nothing without a project, without a folder, or when it is unusable', () => {
  assert.equal(resolveMissionCwd({}, deps({})), null);
  assert.equal(resolveMissionCwd({ agentProject: 'x' }, deps({})), null);
  assert.equal(resolveMissionCwd({ agentProject: 'p' }, deps({ p: '/gone' }, false)), null);
  assert.equal(resolveMissionCwd({ cwdOverride: '  ', agentCwd: '', agentProject: 'p' }, deps({ p: '/proj' })), '/proj');
});
