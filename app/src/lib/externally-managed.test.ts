/** "Managed outside Timon": what the screens offer, and that they never read an unknown as connected. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountGestures } from '@/components/settings/backend-accounts-settings';
import { hasConnection } from '@/plugins-client/backends/provider-connection-section';
import { providerCliStatus } from './provider-clis';
import { statusTone } from './provider-overview';

test('a CLI managed outside Timon that gives no answer is unknown, not available', () => {
  const cli = { path: '/usr/local/bin/cli', signedIn: null, host: null };
  assert.equal(providerCliStatus(cli), 'available');
  assert.equal(providerCliStatus({ ...cli, externallyManaged: true }), 'unknown');
  assert.equal(providerCliStatus({ ...cli, externallyManaged: true, signedIn: true }), 'connected');
  assert.equal(providerCliStatus({ ...cli, externallyManaged: true, signedIn: false }), 'not-connected');
  assert.equal(statusTone('unknown'), 'off');
});

test('its accounts keep every gesture but signing in', () => {
  const options = { canManage: true, panelOpen: false, rename: true, assign: false };
  assert.deepEqual(accountGestures('reauth', { ...options, managedOutside: true }), { primary: null, menu: ['rename', 'delete'] });
  assert.deepEqual(accountGestures('reauth', options), { primary: 'reconnect', menu: ['rename', 'delete'] });
});

test('the Connection section stays, to say who signs it in, when nothing else would show', () => {
  const connection = { signedIn: null, signInCommand: null, signInThen: null, acceptsAccounts: false, accounts: [], host: null };
  assert.equal(hasConnection({ connection, externallyManaged: false }), false);
  assert.equal(hasConnection({ connection, externallyManaged: true }), true);
});
