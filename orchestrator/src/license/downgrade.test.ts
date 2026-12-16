/**
 * Which replacement token needs `force: true` (SECU-LICENCES L-3): every axis a
 * paid licence grants on, one at a time. The install routes are covered in
 * `license.test.ts`; this is the rule itself.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDowngrade } from './downgrade.js';
import { unlicensed, type LicenseState } from './license.js';

const paid = (patch: Partial<LicenseState> = {}): LicenseState => ({
  status: 'valid', reason: null, edition: 'expert', plan: 'Team', planId: 'team', lifetime: false,
  modules: '*', plugins: '*', features: ['whitelabel'], users: 10,
  capabilities: { version: 1, plugins: 'extensible', accounts: 'standard' },
  expiresAt: null, subscriptionExpiresAt: null, paymentStatus: 'active', offlineSince: null,
  ...patch,
});

test('the same rights under another plan name are not a downgrade', () => {
  assert.equal(isDowngrade(paid(), paid()), false);
  assert.equal(isDowngrade(paid(), paid({ plan: 'Starter', planId: 'starter' })), false);
  assert.equal(isDowngrade(paid({ lifetime: true }), paid({ lifetime: false })), false, 'lifetime qualifies billing, not rights');
});

test('every narrower axis is a downgrade', () => {
  const cases: Array<[string, Partial<LicenseState>]> = [
    ['fewer accounts', { users: 3 }],
    ['lower edition', { edition: 'lite' }],
    ['a module less', { modules: ['@timon/db'] }],
    ['a plugin less', { plugins: ['acme-crm'] }],
    ['White Label dropped', { features: [] }],
    ['White Label absent from the claim', { features: undefined }],
    ['fixed plugin composition', { capabilities: { version: 1, plugins: 'fixed', accounts: 'standard' } }],
    ['single superadmin', { capabilities: { version: 1, plugins: 'extensible', accounts: 'single-superadmin' } }],
  ];
  for (const [label, patch] of cases) assert.equal(isDowngrade(paid(), paid(patch)), true, label);
});

test('a feature claim the daemon does not honour is not a right to lose', () => {
  const rich = paid({ features: ['whitelabel', 'multichat', 'browser'] });
  assert.equal(isDowngrade(rich, paid({ features: ['whitelabel'] })), false);
  assert.equal(isDowngrade(rich, paid({ features: ['multichat', 'browser'] })), true, 'White Label is');
});

test('an unlimited licence replaced by any quota is a downgrade, the reverse is not', () => {
  assert.equal(isDowngrade(paid({ users: null }), paid({ users: 50 })), true);
  assert.equal(isDowngrade(paid({ users: 50 }), paid({ users: null })), false);
  assert.equal(isDowngrade(paid({ users: 3 }), paid({ users: 10 })), false);
});

test('going up on every axis asks for nothing', () => {
  const small = paid({
    edition: 'lite', modules: ['@timon/db'], plugins: [], features: [], users: 1,
    capabilities: { version: 1, plugins: 'fixed', accounts: 'single-superadmin' },
  });
  assert.equal(isDowngrade(small, paid()), false);
  assert.equal(isDowngrade(paid({ features: [] }), paid()), false, 'gaining White Label');
});

test('no valid licence on either side never blocks an install', () => {
  // Free, an expired or a revoked token: nothing paid to protect, so the next
  // key goes in without a confirmation.
  for (const current of [unlicensed('missing'), unlicensed('expired'), unlicensed('deactivated')]) {
    assert.equal(isDowngrade(current, paid({ users: 1, features: [] })), false, current.reason ?? '');
  }
  // A token that does not verify is refused upstream, never "confirmed".
  assert.equal(isDowngrade(paid(), unlicensed('invalid:signature')), false);
});
