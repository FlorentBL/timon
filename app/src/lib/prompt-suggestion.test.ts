import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routePromptSuggestion, visiblePromptSuggestion } from './prompt-suggestion.js';

const MISSION = 'mission-0001';
const frame = (over: Record<string, unknown> = {}) => ({
  type: 'prompt_suggestion', missionId: MISSION, payload: { suggestion: 'run the tests' }, ...over,
});

test('a suggestion of the open mission is accepted', () => {
  assert.equal(routePromptSuggestion(frame(), MISSION), 'run the tests');
});

test('the text is trimmed, and an empty one is dropped', () => {
  assert.equal(routePromptSuggestion(frame({ payload: { suggestion: '  fix it \n' } }), MISSION), 'fix it');
  assert.equal(routePromptSuggestion(frame({ payload: { suggestion: '   ' } }), MISSION), null);
});

test('another mission, no open mission, another type or a bad payload are ignored', () => {
  assert.equal(routePromptSuggestion(frame({ missionId: 'other' }), MISSION), null);
  assert.equal(routePromptSuggestion(frame(), null), null);
  assert.equal(routePromptSuggestion(frame({ type: 'assistant_delta' }), MISSION), null);
  assert.equal(routePromptSuggestion(frame({ payload: { suggestion: 4 } }), MISSION), null);
  assert.equal(routePromptSuggestion(frame({ payload: null }), MISSION), null);
  assert.equal(routePromptSuggestion('nope', MISSION), null);
  assert.equal(routePromptSuggestion(null, MISSION), null);
});

test('the suggestion shows only in an empty field once the turn is over', () => {
  const base = { suggestion: 'run the tests', input: '', turnActive: false };
  assert.equal(visiblePromptSuggestion(base), 'run the tests');
  assert.equal(visiblePromptSuggestion({ ...base, input: 'a' }), null);
  assert.equal(visiblePromptSuggestion({ ...base, turnActive: true }), null);
  assert.equal(visiblePromptSuggestion({ ...base, suggestion: null }), null);
});
