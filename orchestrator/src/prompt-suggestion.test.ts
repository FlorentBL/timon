import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_SUGGESTION, suggestionText } from './prompt-suggestion.js';

test('the suggestion text is read off the payload, trimmed; anything else is none', () => {
  assert.equal(PROMPT_SUGGESTION, 'prompt_suggestion');
  assert.equal(suggestionText({ suggestion: ' fix it ' }), 'fix it');
  assert.equal(suggestionText({ suggestion: '' }), null);
  assert.equal(suggestionText({ suggestion: 1 }), null);
  assert.equal(suggestionText(null), null);
  assert.equal(suggestionText('text'), null);
});
