import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountLinkStatusText, isAccountLink, isLiveAccountLink, notificationAccountLinkId, sortAccountLinks, type AccountLink,
} from './plugin-account-links';

const link: AccountLink = {
  id: '39a3c2a8-a550-43cb-bede-3de654aeaaf7', pluginId: 'relay-fixture', userId: 'bob', subject: 'desk-2 / ada',
  actions: ['missions.kill'], status: 'pending', days: 7, reason: 'Stop from the other desk', requestedBy: 'root',
  requestedAt: 10, acceptedBy: null, acceptedAt: null, expiresAt: Date.UTC(2026, 11, 20), revokedAt: null,
  reasonCode: null, remote: null, limits: { spawnsPerHour: 20, sendsPerHour: 60, runningMissions: 3 },
};
const card = { type: 'action_required', anchor: `plugin-account-link:${link.id}`, dismissed_at: null };

test('a request card names its link; any other card, a dismissed one or a malformed id names none', () => {
  assert.equal(notificationAccountLinkId(card), link.id);
  assert.equal(notificationAccountLinkId({ ...card, dismissed_at: 5 }), null);
  assert.equal(notificationAccountLinkId({ ...card, type: 'report' }), null);
  assert.equal(notificationAccountLinkId({ ...card, anchor: `plugin-permission:${link.id}` }), null);
  assert.equal(notificationAccountLinkId({ ...card, anchor: 'plugin-account-link:not-an-id' }), null);
  assert.equal(notificationAccountLinkId({ ...card, anchor: `plugin-account-link:${link.id}:x` }), null);
});

test('only a link as the core describes it is kept: an unknown action or status is dropped', () => {
  assert.ok(isAccountLink(link));
  assert.ok(isAccountLink({ ...link, remote: { machine: 'desk-2' }, reasonCode: 'plugin_inactive', status: 'suspended' }));
  assert.equal(isAccountLink({ ...link, actions: ['agents.delete'] }), false, 'the list is closed');
  assert.equal(isAccountLink({ ...link, actions: [] }), false);
  assert.equal(isAccountLink({ ...link, status: 'granted' }), false);
  assert.equal(isAccountLink({ ...link, limits: { spawnsPerHour: 20 } }), false);
  assert.equal(isAccountLink({ ...link, id: 'x' }), false);
  assert.equal(isAccountLink(null), false);
  assert.ok(isAccountLink({ ...link, actions: ['messages.send'], agents: ['acme.support'] }));
  for (const agents of [undefined, [], [''], 'acme.support']) {
    assert.equal(isAccountLink({ ...link, actions: ['messages.send'], agents }), false, 'never shown without the agents it writes to');
  }
});

test('requests come first, then links in force, then the ended ones', () => {
  const sorted = sortAccountLinks([
    { ...link, id: 'a', status: 'revoked', requestedAt: 50 },
    { ...link, id: 'b', status: 'active', requestedAt: 40 },
    { ...link, id: 'c', status: 'pending', requestedAt: 1 },
    { ...link, id: 'd', status: 'active', requestedAt: 45 },
  ]);
  assert.deepEqual(sorted.map(({ id }) => id), ['c', 'd', 'b', 'a']);
  assert.deepEqual(['pending', 'active', 'suspended', 'expired', 'revoked'].map((status) => isLiveAccountLink({ status } as AccountLink)),
    [true, true, true, false, false]);
});

test('the status line says the state, the date that matters and why a link stopped', () => {
  assert.match(accountLinkStatusText(link), /^Waiting for an answer until .*2026/);
  assert.match(accountLinkStatusText({ ...link, status: 'active' }), /^Active until .*2026/);
  assert.equal(accountLinkStatusText({ ...link, status: 'suspended', reasonCode: 'plugin_inactive' }), 'Suspended: the plugin is turned off');
  assert.match(accountLinkStatusText({ ...link, status: 'revoked', revokedAt: 20, reasonCode: 'declined' }), /^Ended on .*: refused$/);
});
