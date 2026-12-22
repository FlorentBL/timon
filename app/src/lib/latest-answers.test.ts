import assert from 'node:assert/strict';
import test from 'node:test';
import { latestAnswers } from './latest-answers';

test('an older answer is dropped once a newer one filled the list', () => {
  const answers = latestAnswers();
  const older = answers.next();
  const newer = answers.next();
  assert.equal(answers.take('roles', newer), true);
  assert.equal(answers.take('roles', older), false, 'the slow older answer would overwrite the newer list');
});

test('a newer read that fails leaves the older answer free to fill the list', () => {
  const answers = latestAnswers();
  const older = answers.next();
  answers.next(); // the newer read fails: it never claims its number
  assert.equal(answers.take('mcp', older), true, 'the list is filled rather than left empty');
});

test('each list keeps its own newest answer', () => {
  const answers = latestAnswers();
  const opening = answers.next();
  const afterRoleCreated = answers.next();
  assert.equal(answers.take('roles', afterRoleCreated), true);
  assert.equal(answers.take('roles', opening), false, 'the opening read of the roles no longer overwrites them');
  assert.equal(answers.take('projects', opening), true, 'another list still takes the opening answer');
  assert.equal(answers.take('projects', opening), true, 'the same answer may be applied again');
});
