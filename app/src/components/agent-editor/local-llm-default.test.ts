import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalBackend, localLlmAfterPick } from './local-llm-default';

test('Pi is a local backend, the others are not', () => {
  assert.equal(isLocalBackend('pi'), true);
  assert.equal(isLocalBackend('claude'), false);
  assert.equal(isLocalBackend(undefined), false);
});

test('a new agent picking Pi turns the mode on, and leaving Pi turns it off', () => {
  assert.equal(localLlmAfterPick(false, true, 'claude', 'pi'), true);
  assert.equal(localLlmAfterPick(true, true, 'pi', 'claude'), false);
});

test('an existing agent is never flipped by a backend change', () => {
  assert.equal(localLlmAfterPick(false, false, 'claude', 'pi'), false);
  assert.equal(localLlmAfterPick(true, false, 'pi', 'claude'), true);
});

test('picking another model on the same backend keeps the switch', () => {
  assert.equal(localLlmAfterPick(false, true, 'pi', 'pi'), false);
});
