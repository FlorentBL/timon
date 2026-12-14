import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveAgentIdentifier } from './agent-identifier';
import { AGENT_NAME_MAX_BYTES, agentNameBytes, isValidAgentName } from './agent-name-rule';

test('a free name gives a valid identifier: spaces, punctuation and emoji become one dash', () => {
  assert.equal(deriveAgentIdentifier('Ada Lovelace', []), 'Ada-Lovelace');
  assert.equal(deriveAgentIdentifier('  The Builder (v2) 🚀  ', []), 'The-Builder-v2');
  assert.equal(deriveAgentIdentifier('Zoë & Co.', []), 'Zoë-Co'); // french-ok: an accented name is the case under test
  assert.equal(deriveAgentIdentifier('马斯克 #1', []), '马斯克-1');
});

test('a name with nothing a folder can hold falls back to `agent`', () => {
  assert.equal(deriveAgentIdentifier('🚀🚀', []), 'agent');
  assert.equal(deriveAgentIdentifier('', []), 'agent');
  assert.equal(deriveAgentIdentifier('🚀', ['agent']), 'agent-2');
});

test('a taken identifier gets the first free suffix, whatever the case or the normalisation', () => {
  assert.equal(deriveAgentIdentifier('Ada', ['Ada']), 'Ada-2');
  assert.equal(deriveAgentIdentifier('Ada', ['ada', 'ADA-2']), 'Ada-3');
  // NFD on disk, NFC typed: the same folder on macOS.
  assert.equal(deriveAgentIdentifier('Zoë', [`Zoe${String.fromCodePoint(0x308)}`]), 'Zoë-2'); // french-ok: an accented name is the case under test
});

test('the suffix fits the byte limit', () => {
  const long = '马'.repeat(40);
  const first = deriveAgentIdentifier(long, []);
  assert.ok(isValidAgentName(first));
  const second = deriveAgentIdentifier(long, [first]);
  assert.ok(isValidAgentName(second), second);
  assert.ok(agentNameBytes(second) <= AGENT_NAME_MAX_BYTES);
  assert.match(second, /-2$/);
});
