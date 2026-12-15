/**
 * What a pro licence sells, held as non-regression: who keeps access when it
 * goes, that access comes back unchanged with it, that the quota counts every
 * way a place is taken, and that a plugin cannot hand out what Free withholds.
 * The admission of Free itself is `free-tier.test.ts`, the creation quota
 * `license-user-quota.test.ts`, the downgrade rule `license/downgrade.test.ts`.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { LicenseState } from './license/license.js';
import { createTestAccount, serveTestAccounts, stopServingTestAccounts } from '../tests/helpers/accounts.js';

const { dbApi } = await import('./db.js');
const { setLicenseState } = await import('./license/runtime.js');
const { unlicensed } = await import('./license/license.js');
const { paidTestLicense } = await import('../tests/helpers/paid-license.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('./plugins-bundled/users/routes.js');
const { issueSessionToken, hashSessionToken, SESSION_COOKIE } = await import('./users/session.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { freeAccountAllowed } = await import('./users/free-access.js');
const { LicenseCapabilityError, licenseCurrentlyValid, assertLicensedExecution } = await import('./license/capabilities.js');
const { createAccountProviderFacade, AccountProviderError } = await import('./plugins/account-provider-facade.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'guarantees-daemon-token', required: false }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
app.get('/api/probe', (req, res) => { res.json({ user: req.auth?.user?.id ?? null }); });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

// Created in this order, on purpose: the recovery account is the earliest
// active superadmin.
const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Owner', passwordHash: 'x', isSuperadmin: true, createdAt: 1_000 });
const deputy = createTestAccount(dbApi, { email: 'deputy@example.test', name: 'Deputy', passwordHash: 'x', isSuperadmin: true, createdAt: 2_000 });
const member = createTestAccount(dbApi, { email: 'member@example.test', name: 'Member', passwordHash: 'x', createdAt: 3_000 });

function sessionOf(userId: string): string {
  const raw = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return raw;
}
const asCookie = (raw: string): Record<string, string> => ({ cookie: `${SESSION_COOKIE}=${raw}` });
const asBearer = (raw: string): Record<string, string> => ({ authorization: `Bearer ${raw}` });

async function probe(headers: Record<string, string>): Promise<{ status: number; body: { user?: string | null; code?: string } }> {
  const res = await fetch(`${base}/api/probe`, { headers });
  return { status: res.status, body: await res.json() as { user?: string | null; code?: string } };
}

/** What a downgrade must leave alone: the rows, not their access. */
const accountsSnapshot = () => dbApi.listUsers().map((u) => ({ id: u.id, status: u.status, superadmin: u.is_superadmin }));

const losses: Array<[string, () => void]> = [
  ['the Multi-user plugin removed', () => { stopServingTestAccounts(); }],
  ['the licence back to Free', () => { setLicenseState(unlicensed('expired')); }],
  ['both at once', () => { stopServingTestAccounts(); setLicenseState(unlicensed('deactivated')); }],
];
function restorePro(): void {
  setLicenseState(paidTestLicense());
  serveTestAccounts();
}

test('access a downgrade suspends comes back unchanged, with the same credentials', async () => {
  restorePro();
  const memberCookie = asCookie(sessionOf(member.id));
  const ownerCookie = asCookie(sessionOf(owner.id));
  dbApi.createMission('guarantee-mission', 'test-agent', 'kept across plans', undefined, member.id);
  const memberBearer = asBearer(issueMissionApiToken('guarantee-mission'));
  assert.equal((await probe(memberCookie)).body.user, member.id);
  assert.equal((await probe(memberBearer)).status, 200);
  const before = accountsSnapshot();

  for (const [label, lose] of losses) {
    lose();
    for (const headers of [memberCookie, memberBearer]) {
      const refused = await probe(headers);
      assert.equal(refused.status, 403, label);
      assert.equal(refused.body.code, 'free_account_restricted', label);
    }
    const recovery = await probe(ownerCookie);
    assert.equal(recovery.status, 200, `${label}: the owner keeps access`);
    assert.equal(recovery.body.user, owner.id);
    assert.deepEqual(accountsSnapshot(), before, `${label}: no account was disabled, demoted or removed`);

    restorePro();
    const back = await probe(memberCookie);
    assert.equal(back.status, 200, `${label}: the same session works again`);
    assert.equal(back.body.user, member.id);
    assert.equal((await probe(memberBearer)).status, 200, `${label}: the same mission token works again`);
    assert.equal(dbApi.getMission('guarantee-mission')?.owner_user_id, member.id, `${label}: the mission is still the member's`);
  }
});

test('a suspended account can still sign out', async () => {
  restorePro();
  const raw = sessionOf(member.id);
  setLicenseState(unlicensed('expired'));
  try {
    assert.equal((await probe(asCookie(raw))).status, 403);
    const res = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: asCookie(raw) });
    assert.equal(res.status, 200, 'signing out is never what a suspension refuses');
    assert.equal(dbApi.getSessionByTokenHash(hashSessionToken(raw)), undefined, 'the session is gone');
  } finally {
    restorePro();
  }
});

test('Free keeps exactly one recovery account, and it follows the earliest active superadmin', () => {
  const recoveryAccounts = () => dbApi.listUsers().filter((u) => u.status === 'active' && freeAccountAllowed(u.id)).map((u) => u.id);
  try {
    setLicenseState(unlicensed('missing'));
    assert.deepEqual(recoveryAccounts(), [owner.id], 'a second superadmin is suspended too');

    // The owner leaves while the licence is paid: Free must not lock the
    // install out, the deputy takes the recovery place.
    restorePro();
    dbApi.setUserStatus(owner.id, 'disabled');
    setLicenseState(unlicensed('missing'));
    assert.deepEqual(recoveryAccounts(), [deputy.id]);
    // Free does not let the owner come back as a second account…
    assert.throws(() => dbApi.setUserStatus(owner.id, 'active'), LicenseCapabilityError);

    // …a paid licence does, and the place goes back to the earliest one.
    restorePro();
    dbApi.setUserStatus(owner.id, 'active');
    setLicenseState(unlicensed('missing'));
    assert.deepEqual(recoveryAccounts(), [owner.id]);
  } finally {
    restorePro();
  }
});

test('a disabled account coming back takes a place again, whoever turns it on', () => {
  restorePro();
  const dormant = createTestAccount(dbApi, { email: 'dormant@example.test', name: 'Dormant', passwordHash: 'x', status: 'disabled' });
  const full = (): void => setLicenseState({ ...paidTestLicense(), users: dbApi.countUsersInUse() });
  // The plugin holds the seam here, as on a real install.
  stopServingTestAccounts();
  const disposers: Array<() => void> = [];
  const provider = createAccountProviderFacade({
    pluginId: 'team-plugin', assertPermission: () => {}, trusted: true, onUnload: (fn) => { disposers.push(fn); },
  });
  try {
    full();
    assert.throws(() => dbApi.setUserStatus(dormant.id, 'active'),
      (err: unknown) => err instanceof LicenseCapabilityError && err.code === 'user_limit');
    assert.throws(() => provider.update(dormant.id, { status: 'active' }),
      (err: unknown) => err instanceof AccountProviderError && err.code === 'refused');
    assert.equal(dbApi.getUserById(dormant.id)?.status, 'disabled', 'a refused reactivation changes nothing');

    // A place freed, under the same quota: the reactivation goes through.
    dbApi.setUserStatus(member.id, 'disabled');
    assert.equal(provider.update(dormant.id, { status: 'active' }).status, 'active');
    assert.throws(() => provider.update(member.id, { status: 'active' }),
      (err: unknown) => err instanceof AccountProviderError && err.code === 'refused', 'and the place is taken again');
  } finally {
    for (const fn of disposers.splice(0)) fn();
    restorePro();
    dbApi.setUserStatus(dormant.id, 'disabled');
    dbApi.setUserStatus(member.id, 'active');
  }
});

test('a plugin holding the account seam adds nobody under Free', () => {
  stopServingTestAccounts();
  const disposers: Array<() => void> = [];
  const provider = createAccountProviderFacade({
    pluginId: 'team-plugin', assertPermission: () => {}, trusted: true, onUnload: (fn) => { disposers.push(fn); },
  });
  try {
    setLicenseState(unlicensed('missing'));
    for (const status of ['active', 'invited'] as const) {
      assert.throws(() => provider.provision({ email: `free-${status}@example.test`, name: 'Extra', password: 'long-enough', status }),
        (err: unknown) => err instanceof AccountProviderError && err.code === 'refused', status);
      assert.equal(dbApi.getUserByEmail(`free-${status}@example.test`), undefined);
    }
    assert.equal(freeAccountAllowed(member.id), false, 'holding the seam serves nobody without a pro licence');
  } finally {
    for (const fn of disposers.splice(0)) fn();
    restorePro();
  }
});

test('only an expired fixed-composition licence stops agent turns', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const at = (offsetMs: number): string => new Date(now + offsetMs).toISOString();
  const fixed = (patch: Partial<LicenseState> = {}): LicenseState => ({
    ...paidTestLicense(), capabilities: { version: 1, plugins: 'fixed', accounts: 'standard' }, ...patch,
  });
  const runs: Array<[string, LicenseState, boolean]> = [
    ['Free', unlicensed('missing'), true],
    ['a paid licence that lapsed into Free', unlicensed('expired'), true],
    ['an open paid licence, even past its token', { ...paidTestLicense(), expiresAt: at(-3_600_000) }, true],
    ['a fixed composition in date', fixed({ expiresAt: at(600_000) }), true],
    ['a fixed composition within its minute of skew', fixed({ expiresAt: at(-30_000) }), true],
    ['a fixed composition past its token', fixed({ expiresAt: at(-120_000) }), false],
    ['a fixed composition with no end date', fixed({ expiresAt: null }), false],
  ];
  for (const [label, state, allowed] of runs) {
    assert.equal(licenseCurrentlyValid(state, now), allowed, label);
  }
  // The guard reads the wall clock: a far-past end is refused whatever it is.
  assert.throws(() => assertLicensedExecution(fixed({ expiresAt: '2000-01-01T00:00:00Z' })),
    (err: unknown) => err instanceof LicenseCapabilityError && err.code === 'license_required');
  assert.doesNotThrow(() => assertLicensedExecution(unlicensed('expired')));
});
