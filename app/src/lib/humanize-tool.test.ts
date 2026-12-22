import test from 'node:test';
import assert from 'node:assert/strict';

import { humanizeTool } from './humanize-tool';

const testsLabel = humanizeTool('Bash', 'npm test -- some.test.ts');
const searchLabel = humanizeTool('Bash', 'grep -rn foo src');

test('npm test piped into grep is described as a test run, not a search', () => {
  const label = humanizeTool(
    'Bash',
    'cd /repo/orchestrator && for s in 1 2; do NODE_ENV=test npm test -- --test-shard=$s/2 2>&1 | grep -E "^not ok" | cut -c1-230; done',
  );
  assert.equal(label, testsLabel);
  assert.notEqual(label, searchLabel);
});

test('a real search is still described as a search', () => {
  assert.equal(humanizeTool('Bash', 'rg foo src | head -20'), searchLabel);
});

test('a grep that only filters another command does not make it a search', () => {
  assert.notEqual(humanizeTool('Bash', 'git log --oneline | grep fix'), searchLabel);
});

test('words in a filter after a pipe do not pick the label', () => {
  const stopLabel = humanizeTool('Bash', 'pkill -f vite');
  const buildLabel = humanizeTool('Bash', 'npx tsc --noEmit');
  const repoLabel = humanizeTool('Bash', 'git status');
  assert.equal(humanizeTool('Bash', 'npm test 2>&1 | grep -E "kill|rm -rf"'), testsLabel);
  assert.equal(humanizeTool('Bash', 'npm test -- a.test.ts | grep "docker compose up"'), testsLabel);
  assert.equal(humanizeTool('Bash', 'git log --oneline | grep tsc'), repoLabel);
  assert.notEqual(humanizeTool('Bash', 'git log | grep kill'), stopLabel);
  assert.equal(humanizeTool('Bash', 'npx tsc --noEmit 2>&1 | grep -c error'), buildLabel);
});

test('a pipe into xargs kill is still a stop', () => {
  assert.equal(humanizeTool('Bash', 'pgrep -f vite | xargs kill'), humanizeTool('Bash', 'pkill -f vite'));
});
