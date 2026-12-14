/**
 * Levels → scopes: least privilege, declared scopes only, and a partial grant
 * read as a lower level rather than an error.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  completeLevels, grantedLevels, levelsCovered, NO_LEVELS, parseGrantedScopes, scopesForLevels, serviceScopes,
} from './scopes.js';

const A = 'https://www.googleapis.com/auth/';

test('each level asks the scopes of the levels below it, and the identity always', () => {
  assert.deepEqual(scopesForLevels({ gmail: 'read', calendar: 'none', drive: 'none' }),
    ['openid', `${A}userinfo.email`, `${A}gmail.readonly`]);
  assert.deepEqual(serviceScopes('gmail', 'organize'), [`${A}gmail.readonly`, `${A}gmail.compose`, `${A}gmail.modify`]);
  assert.deepEqual(serviceScopes('calendar', 'draft'), serviceScopes('calendar', 'organize'), 'Calendar has two effective levels');
  assert.deepEqual(serviceScopes('drive', 'organize'), [`${A}drive.readonly`, `${A}drive.file`]);
  assert.deepEqual(serviceScopes('gmail', 'none'), []);
});

test('never a scope beyond the consent screen', () => {
  const all = scopesForLevels({ gmail: 'organize', calendar: 'organize', drive: 'organize' });
  for (const forbidden of ['https://mail.google.com/', `${A}gmail.settings.basic`, `${A}drive`, `${A}calendar`, `${A}gmail.send`]) {
    assert.equal(all.includes(forbidden), false, forbidden);
  }
  assert.equal(all.length, new Set(all).size, 'no duplicate');
});

test('granted scopes: short spellings normalised, partial grants read as a lower level', () => {
  const granted = parseGrantedScopes(`email openid ${A}gmail.readonly ${A}calendar.events.readonly ${A}drive.readonly ${A}drive.file`);
  assert.ok(granted.includes(`${A}userinfo.email`));
  assert.deepEqual(grantedLevels(granted), { gmail: 'read', calendar: 'none', drive: 'organize' },
    'Calendar read needs its three scopes; Drive draft and organize ask the same');
  assert.deepEqual(grantedLevels([]), NO_LEVELS);
  assert.equal(levelsCovered({ gmail: 'read', calendar: 'none', drive: 'draft' }, granted), true);
  assert.equal(levelsCovered({ gmail: 'draft', calendar: 'none', drive: 'none' }, granted), false);
  assert.deepEqual(completeLevels({ gmail: 'draft' }), { gmail: 'draft', calendar: 'none', drive: 'none' });
});
