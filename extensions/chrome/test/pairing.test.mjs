import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairFailureKey, normalizeBaseUrl, parseExternalPairing, checkExternalPairing, acceptExternalPairing } from '../src/pairing.js';

const token = 'a'.repeat(32);

test('normalizeBaseUrl accepts only loopback http origins', () => {
  assert.equal(normalizeBaseUrl('127.0.0.1:3000/x'), 'http://127.0.0.1:3000');
  assert.equal(normalizeBaseUrl('http://localhost:3100'), 'http://localhost:3100');
  assert.equal(normalizeBaseUrl('https://localhost'), null);
  assert.equal(normalizeBaseUrl('http://evil.example'), null);
  assert.equal(normalizeBaseUrl('http://127.0.0.1.evil.example'), null);
  assert.equal(normalizeBaseUrl(''), null);
});

test('parseExternalPairing accepts a loopback sender', () => {
  const out = parseExternalPairing({ type: 'timon-pair', token }, { origin: 'http://127.0.0.1:3000' });
  assert.deepEqual(out, { token, baseUrl: 'http://127.0.0.1:3000' });
});

test('parseExternalPairing reads the app\'s message exactly as API.md documents it (base_url)', () => {
  const sender = { origin: 'http://127.0.0.1:3000' };
  assert.deepEqual(parseExternalPairing({ type: 'timon-pair', token, base_url: 'http://127.0.0.1:3000' }, sender), { token, baseUrl: 'http://127.0.0.1:3000' });
  assert.equal(parseExternalPairing({ type: 'timon-pair', token, base_url: 'https://evil.example' }, sender), null);
});

test('parseExternalPairing refuses a foreign origin, a mismatched daemon and weak tokens', () => {
  assert.equal(parseExternalPairing({ type: 'timon-pair', token }, { origin: 'https://evil.example' }), null);
  assert.equal(parseExternalPairing({ type: 'timon-pair', token, baseUrl: 'http://evil.example:9' }, { origin: 'http://127.0.0.1:3000' }), null);
  assert.equal(parseExternalPairing({ type: 'timon-pair', token: 'short' }, { origin: 'http://127.0.0.1:3000' }), null);
  assert.equal(parseExternalPairing({ type: 'other', token }, { origin: 'http://127.0.0.1:3000' }), null);
  assert.equal(parseExternalPairing(null, {}), null);
});

test('canReplaceConnection refuses to repoint an existing pairing', async () => {
  const { canReplaceConnection } = await import('../src/pairing.js');
  const p = { token, baseUrl: 'http://127.0.0.1:3000' };
  assert.equal(canReplaceConnection(null, p), true);
  assert.equal(canReplaceConnection({ token: 'x', baseUrl: 'http://127.0.0.1:3000' }, p), true);
  assert.equal(canReplaceConnection({ token: 'x', baseUrl: 'http://127.0.0.1:4000' }, p), false);
});

import { parseExternalAutopair } from '../src/pairing.js';

test('parseExternalAutopair takes a one-time code from the daemon\'s own loopback page only', () => {
  const sender = { origin: 'http://127.0.0.1:3100' };
  assert.deepEqual(parseExternalAutopair({ type: 'timon-autopair', code: 'ABCDE-FGHJK', base_url: 'http://127.0.0.1:3100' }, sender), { code: 'ABCDE-FGHJK', baseUrl: 'http://127.0.0.1:3100' });
  assert.deepEqual(parseExternalAutopair({ type: 'timon-autopair', code: 'ABCDEFGHJK' }, sender), { code: 'ABCDEFGHJK', baseUrl: 'http://127.0.0.1:3100' });
  // The code is redeemed at the origin that served the page: a page cannot point the extension at another daemon.
  assert.equal(parseExternalAutopair({ type: 'timon-autopair', code: 'ABCDE-FGHJK', base_url: 'http://127.0.0.1:9' }, sender), null);
  assert.equal(parseExternalAutopair({ type: 'timon-autopair', code: 'ABCDE-FGHJK' }, { origin: 'https://evil.example' }), null);
  assert.equal(parseExternalAutopair({ type: 'timon-autopair', code: 'short' }, sender), null);
  assert.equal(parseExternalAutopair({ type: 'timon-autopair', code: 'ABCDE-FGHJK; DROP' }, sender), null);
  assert.equal(parseExternalAutopair({ type: 'timon-pair', code: 'ABCDE-FGHJK' }, sender), null);
});

test('the app and the daemon are on two loopback ports: the daemon address is kept, not the page origin', () => {
  const sender = { origin: 'http://127.0.0.1:3100' };
  assert.deepEqual(parseExternalPairing({ type: 'timon-pair', token, base_url: 'http://127.0.0.1:3000' }, sender), { token, baseUrl: 'http://127.0.0.1:3000' });
  assert.deepEqual(parseExternalPairing({ type: 'timon-pair', token, base_url: 'http://localhost:3000' }, sender), { token, baseUrl: 'http://localhost:3000' });
});

test('checkExternalPairing says why it refuses', () => {
  const sender = { origin: 'http://127.0.0.1:3100' };
  assert.deepEqual(checkExternalPairing({ type: 'timon-pair', token }, { origin: 'https://evil.example' }), { reason: 'origin' });
  assert.deepEqual(checkExternalPairing({ type: 'timon-pair', token, base_url: 'http://10.0.0.5:3000' }, sender), { reason: 'base_url' });
  assert.deepEqual(checkExternalPairing({ type: 'timon-pair', token: 'short' }, sender), { reason: 'token' });
  assert.equal(checkExternalPairing({ type: 'other' }, sender), null);
});

test('acceptExternalPairing stores only when the daemon vouches for the token (/me)', async () => {
  const pairing = { token, baseUrl: 'http://127.0.0.1:3000' };
  const seen = [];
  const ok = await acceptExternalPairing(pairing, { existing: null, verify: async (b, t) => { seen.push([b, t]); } });
  assert.deepEqual(ok, { ok: true });
  assert.deepEqual(seen, [['http://127.0.0.1:3000', token]]);
  const refused = Object.assign(new Error('unauthorized'), { kind: 'unauthorized' });
  assert.deepEqual(await acceptExternalPairing(pairing, { existing: null, verify: async () => { throw refused; } }), { ok: false, reason: 'verify' });
  const down = Object.assign(new Error('unreachable'), { kind: 'unreachable' });
  assert.deepEqual(await acceptExternalPairing(pairing, { existing: null, verify: async () => { throw down; } }), { ok: false, reason: 'unreachable' });
});

test('acceptExternalPairing never repoints an existing pairing, and does not even call the daemon', async () => {
  let called = false;
  const out = await acceptExternalPairing({ token, baseUrl: 'http://127.0.0.1:3000' }, { existing: { token: 'x', baseUrl: 'http://127.0.0.1:4000' }, verify: async () => { called = true; } });
  assert.deepEqual(out, { ok: false, reason: 'existing' });
  assert.equal(called, false);
  assert.deepEqual(await acceptExternalPairing({ token, baseUrl: 'http://127.0.0.1:3000' }, { existing: { token: 'x', baseUrl: 'http://127.0.0.1:3000' }, verify: async () => {} }), { ok: true });
});

import { checkRemoteUrl, normalizeServerUrl, isRemoteBase, originPermission } from '../src/pairing.js';

test('checkRemoteUrl accepts an https address of another computer and refuses everything else', () => {
  assert.deepEqual(checkRemoteUrl('https://machine.tail1234.ts.net'), { baseUrl: 'https://machine.tail1234.ts.net' });
  assert.deepEqual(checkRemoteUrl('machine.tail1234.ts.net'), { baseUrl: 'https://machine.tail1234.ts.net' });
  assert.deepEqual(checkRemoteUrl(' https://timon.example.org:8443/settings?x=1 '), { baseUrl: 'https://timon.example.org:8443' });
  // Plain http from another computer would send the token in the clear.
  assert.deepEqual(checkRemoteUrl('http://machine.tail1234.ts.net'), { error: 'insecure' });
  assert.deepEqual(checkRemoteUrl('http://192.168.1.20:3100'), { error: 'insecure' });
  assert.deepEqual(checkRemoteUrl('https://user:pass@timon.example.org'), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl('https://localhost'), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl('https://127.0.0.1:3100'), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl('ftp://timon.example.org'), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl('https://server'), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl(''), { error: 'invalid' });
  assert.deepEqual(checkRemoteUrl(null), { error: 'invalid' });
});

test('normalizeServerUrl: this computer over http loopback, another one over https, nothing else', () => {
  assert.equal(normalizeServerUrl('127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.equal(normalizeServerUrl('https://timon.example.org'), 'https://timon.example.org');
  assert.equal(normalizeServerUrl('http://timon.example.org'), null);
  // The external messages of a web page still only accept loopback: a page cannot repoint the extension to a remote Timon.
  assert.equal(normalizeBaseUrl('https://timon.example.org'), null);
  assert.equal(parseExternalPairing({ type: 'timon-pair', token, base_url: 'https://timon.example.org' }, { origin: 'http://127.0.0.1:3000' }), null);
  assert.equal(parseExternalPairing({ type: 'timon-pair', token }, { origin: 'https://timon.example.org' }), null);
});

test('isRemoteBase tells a stored address of another computer from this computer\'s', () => {
  assert.equal(isRemoteBase('https://timon.example.org'), true);
  assert.equal(isRemoteBase('http://127.0.0.1:3000'), false);
  assert.equal(isRemoteBase('http://localhost:3100'), false);
  assert.equal(isRemoteBase(undefined), false);
});

test('the optional host permission asked for a remote Timon is that origin only', () => {
  assert.deepEqual(originPermission('https://timon.example.org'), { origins: ['https://timon.example.org/*'] });
});

test('a remote Timon cannot take over an existing pairing either: the origin must not change', async () => {
  const { canReplaceConnection } = await import('../src/pairing.js');
  const remote = { token, baseUrl: 'https://timon.example.org' };
  assert.equal(canReplaceConnection({ token: 'x', baseUrl: 'http://127.0.0.1:3000' }, remote), false);
  assert.equal(canReplaceConnection({ token: 'x', baseUrl: 'https://timon.example.org' }, remote), true);
  assert.equal(canReplaceConnection({ token: 'x', baseUrl: 'https://other.example.org' }, remote), false);
});

test('pairFailureKey tells the pairing failures apart', () => {
  assert.equal(pairFailureKey({ kind: 'unreachable' }), 'pairUnreachable');
  assert.equal(pairFailureKey({ kind: 'unauthorized', status: 401, code: 'invalid_code' }), 'pairCodeRefused');
  assert.equal(pairFailureKey({ kind: 'http', status: 429 }), 'pairTooMany');
  assert.equal(pairFailureKey({ kind: 'http', status: 403, code: 'extension_origin_required' }), 'pairRefused');
  assert.equal(pairFailureKey({ kind: 'http', status: 421, code: 'misdirected_request' }), 'pairRefused');
  assert.equal(pairFailureKey({ kind: 'http', status: 500 }), 'pairingFailed');
  assert.equal(pairFailureKey(undefined), 'pairingFailed');
});
