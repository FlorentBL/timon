/**
 * `PermissionStrategy.fenceUnixSockets`: a provider the release ships may open Unix sockets to its
 * next launch (a keychain behind the D-Bus session bus), read at each launch; a third-party one is
 * never heard, and a provider that throws gets no.
 */
import '../test-home.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const { registerDialect, registerProfile } = await import('./registry.js');
const { fenceUnixSocketsOf } = await import('./capabilities.js');
const { echoDialect } = await import('../../tests/helpers/example-dialects.js');

const OWNER = 'fence-unix-sockets-test';
let asked = false;
const disposers = [
  registerDialect(OWNER, 'sockets-asked', { ...echoDialect, id: 'sockets-asked', fenceUnixSockets: () => asked }),
  registerDialect(OWNER, 'sockets-throws', { ...echoDialect, id: 'sockets-throws', fenceUnixSockets: () => { throw new Error('setting unreadable'); } }),
  registerDialect(OWNER, 'sockets-silent', { ...echoDialect, id: 'sockets-silent' }),
];
for (const id of ['sockets-asked', 'sockets-throws', 'sockets-silent']) {
  disposers.push(registerProfile(OWNER, { id, dialect: id, label: id, defaultModel: null, models: [], env: {} }));
}
after(() => { for (const dispose of disposers.reverse()) dispose(); });

test('a trusted provider is asked at each launch, a third-party one never', () => {
  asked = false;
  assert.equal(fenceUnixSocketsOf('sockets-asked', true), false, 'switch off');
  asked = true;
  assert.equal(fenceUnixSocketsOf('sockets-asked', true), true, 'read again: the switch acts at the next launch');
  assert.equal(fenceUnixSocketsOf('sockets-asked', false), false, 'a third-party provider would open Docker to its missions');
});

test('a provider that throws, declares nothing, or is unknown opens nothing', () => {
  assert.equal(fenceUnixSocketsOf('sockets-throws', true), false);
  assert.equal(fenceUnixSocketsOf('sockets-silent', true), false);
  assert.equal(fenceUnixSocketsOf('nobody-answers', true), false);
  assert.equal(fenceUnixSocketsOf(null, true), false);
});
