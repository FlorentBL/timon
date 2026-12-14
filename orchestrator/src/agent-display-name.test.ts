/**
 * The rule of an agent's display name: free text a person reads, where the
 * identifier stays strict. Any script, capitals, spaces and emoji pass; what
 * would break a one-line label or reorder the text around it does not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_DISPLAY_NAME_MAX,
  agentDisplayNameRefusal,
  agentLabel,
  checkAgentDisplayName,
  parseAgentDisplayName,
  readAgentDisplayName,
} from './agent-display-name.js';
import { isValidAgentName } from './agent-name.js';

test('capitals, spaces, punctuation, emoji and every script are accepted', () => {
  for (const name of [
    'Nova',
    'Jean-Pierre, the Reviewer',
    'R&D / Ops (night shift) #2',
    'Zoë 🚀', // french-ok: an accented name is the case under test
    '👩\u200d💻 Ada', // a joined emoji: its zero-width joiner is not bidirectional formatting
    '🏴󠁧󠁢󠁥󠁮󠁧󠁿 Albion',
    '马斯克', // french-ok: a non-Latin name, valid
    'مساعد البحث', // french-ok: a right-to-left name, valid without any formatting mark
    'Нова 2',
    "L'assistant d'Émile", // french-ok: an accented name with apostrophes, valid
  ]) {
    assert.deepEqual(checkAgentDisplayName(name), { ok: true, value: name.normalize('NFC') }, name);
  }
});

test('what the identifier refuses is what the display name is for', () => {
  for (const name of ['Jean-Pierre, the Reviewer', 'Zoë 🚀', 'two words', 'R&D']) { // french-ok: an accented name is the case under test
    assert.equal(isValidAgentName(name), false, name);
    assert.equal(checkAgentDisplayName(name).ok, true, name);
  }
});

test('the value is stored in NFC, without the spaces around it', () => {
  assert.equal(parseAgentDisplayName('  Nova  '), 'Nova');
  assert.equal(parseAgentDisplayName('Zoë'), 'Zoë'); // french-ok: an accented name is the case under test
  assert.equal(parseAgentDisplayName('two  inner   spaces'), 'two  inner   spaces');
});

test('null, undefined and a blank text clear it', () => {
  for (const blank of [null, undefined, '', '   ']) assert.deepEqual(checkAgentDisplayName(blank), { ok: true, value: null });
});

test('control characters and line separators are refused', () => {
  for (const name of ['two\nlines', 'a\tb', 'bell\u0007', 'nul\u0000', 'del\u007f', 'c1\u0085', 'line\u2028sep', 'para\u2029sep']) {
    assert.deepEqual(checkAgentDisplayName(name), { ok: false, reason: 'control' }, JSON.stringify(name));
  }
});

test('bidirectional formatting is refused', () => {
  for (const mark of ['\u061c', '\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069']) {
    assert.deepEqual(checkAgentDisplayName(`evil${mark}name`), { ok: false, reason: 'bidi' }, mark.codePointAt(0)?.toString(16));
  }
});

test('a name nobody can see, a broken character and a non-text value are refused', () => {
  assert.deepEqual(checkAgentDisplayName('\u200d\u200b'), { ok: false, reason: 'invisible' });
  assert.deepEqual(checkAgentDisplayName('half\ud83d'), { ok: false, reason: 'malformed' });
  for (const value of [12, true, {}, ['Nova']]) assert.deepEqual(checkAgentDisplayName(value), { ok: false, reason: 'not_text' });
});

test('the length is counted in code points', () => {
  assert.equal(parseAgentDisplayName('a'.repeat(AGENT_DISPLAY_NAME_MAX)), 'a'.repeat(AGENT_DISPLAY_NAME_MAX));
  assert.equal(parseAgentDisplayName('🚀'.repeat(AGENT_DISPLAY_NAME_MAX)), '🚀'.repeat(AGENT_DISPLAY_NAME_MAX));
  assert.deepEqual(checkAgentDisplayName('a'.repeat(AGENT_DISPLAY_NAME_MAX + 1)), { ok: false, reason: 'too_long' });
  assert.throws(() => parseAgentDisplayName('a'.repeat(AGENT_DISPLAY_NAME_MAX + 1)), new RegExp(`${AGENT_DISPLAY_NAME_MAX} characters at most`));
});

test('every refusal has its sentence', () => {
  for (const reason of ['not_text', 'malformed', 'control', 'bidi', 'invisible', 'too_long'] as const) {
    assert.match(agentDisplayNameRefusal(reason), /^display_name /);
  }
});

test('a stored value that fails the rule reads back as none', () => {
  assert.equal(readAgentDisplayName('Nova'), 'Nova');
  assert.equal(readAgentDisplayName('two\nlines'), null);
  assert.equal(readAgentDisplayName(42), null);
  assert.equal(readAgentDisplayName(undefined), null);
});

test('agentLabel: the display name, else the identifier', () => {
  assert.equal(agentLabel({ name: 'site.coder', display_name: 'Ada, the builder' }), 'Ada, the builder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: null }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder' }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: '   ' }), 'site.coder');
  assert.equal(agentLabel({ name: 'site.coder', display_name: 'bad\u202ename' }), 'site.coder');
});
