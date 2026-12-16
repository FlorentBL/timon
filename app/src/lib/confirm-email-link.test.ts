import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmEmailLink, confirmEmailTokenFrom } from './confirm-email-link';

const TOKEN = 'witness-token-a/b?c#d';

test('the link carries the token after #, where no server reads it', () => {
  const link = new URL(confirmEmailLink('https://timon.example', TOKEN));
  assert.equal(link.pathname, '/confirm-email');
  assert.equal(link.search, '');
  assert.ok(!`${link.origin}${link.pathname}${link.search}`.includes('witness'), 'the token is not in what a request sends');
  assert.equal(confirmEmailTokenFrom({ pathname: link.pathname, hash: link.hash }), TOKEN);
});

test('a link made before, with the token in the path, still confirms', () => {
  const pathname = `/confirm-email/${encodeURIComponent(TOKEN)}`;
  assert.equal(confirmEmailTokenFrom({ pathname, hash: '' }), TOKEN);
});

test('an address without a token, or with a broken one, reads as no token', () => {
  assert.equal(confirmEmailTokenFrom({ pathname: '/confirm-email', hash: '' }), '');
  assert.equal(confirmEmailTokenFrom({ pathname: '/confirm-email', hash: '#section' }), '');
  assert.equal(confirmEmailTokenFrom({ pathname: '/confirm-email/%E0%A4%A', hash: '' }), '');
  assert.equal(confirmEmailTokenFrom({ pathname: '/login', hash: '' }), '');
});
