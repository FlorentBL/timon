/**
 * One card per wave of plugin updates, whatever its size (CDC F-UPD-1), with
 * a code the notification centre translates.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pluginUpdatesNotification } from './notification.js';

test('three updates make one notification that names them all', () => {
  const notification = pluginUpdatesNotification({
    available: [
      { id: 'acme-board', from: '2.0.0', to: '2.1.0', consent: 'none' },
      { id: 'acme-notes', from: '1.0.0', to: '1.1.0', consent: 'required' },
    ],
    applied: [{ id: 'acme-quiet', from: '1.0.0', to: '1.0.1' }],
  });
  assert.equal(notification.type, 'report');
  assert.equal(notification.title, '3 plugin updates are available');
  assert.equal(notification.message.code, 'plugin_updates');
  assert.equal(notification.message.params.count, 3);
  assert.match(notification.body, /acme-quiet 1\.0\.0 → 1\.0\.1 \(updated\)/);
  assert.match(notification.body, /acme-notes 1\.0\.0 → 1\.1\.0 \(asks for new permissions\)/);
  assert.match(notification.body, /acme-board 2\.0\.0 → 2\.1\.0$/m);
});

test('a wave of automatic updates only says they were applied', () => {
  const notification = pluginUpdatesNotification({ available: [], applied: [{ id: 'acme-quiet', from: '1.0.0', to: '1.0.1' }] });
  assert.equal(notification.title, 'A plugin was updated');
  assert.equal(notification.message.code, 'plugin_updates_applied');
});
