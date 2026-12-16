/**
 * `/api/plugins/-/account-links`: a person answers a plugin's request to act
 * for their account. Every route needs a browser session of this machine: an
 * anonymous caller, the daemon token, a mission's token and a paired device
 * are refused, and nothing changes. Only the holder accepts or declines, an
 * administrator included; the holder or a superadmin revokes.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createTestAccount, grantTestPermissions } from '../../../tests/helpers/accounts.js';
import { paidTestLicense } from '../../../tests/helpers/paid-license.js';
import { dbApi } from '../../db.js';
import { setLicenseState } from '../../license/runtime.js';
import { accountLinkCardAnchor, accountLinkCardsSettled } from '../../plugins/account-link-cards.js';
import { getAccountLinkRow, insertAccountLinkRequest } from '../../plugins/account-links-store.js';
import { hashSessionToken, issueSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerAccountLinkRoutes } from './account-links-routes.js';

const PLUGIN = 'relay-fixture';
const TOKEN = 'daemon-account-links-test-token';
const MISSION_TOKEN = 'mission-account-links-test-token';
const BASE = '/api/plugins/-/account-links';

setLicenseState(paidTestLicense());

function person(name: string, isSuperadmin: boolean) {
  const user = createTestAccount(dbApi, { email: `${name}@example.test`, name, passwordHash: 'hash', isSuperadmin, status: 'active' });
  if (!isSuperadmin) grantTestPermissions(dbApi, user.id, [`plugin:${PLUGIN}`]);
  const secret = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(secret), userId: user.id, expiresAt: Date.now() + 600_000 });
  return { user, headers: { cookie: `${SESSION_COOKIE}=${secret}`, 'sec-fetch-site': 'same-origin' } };
}
const root = person('root', true);
const bob = person('bob', false);
const ada = person('ada', false);
// Own holder for the cross-site test: an account holds at most 3 pending requests, and Bob's are used by the others.
const eve = person('eve', false);
dbApi.createApiToken({ tokenHash: hashSessionToken(MISSION_TOKEN), userId: bob.user.id, scope: 'mission', label: 'test' });

const daemonAuth = createDaemonAuthMiddleware({ token: TOKEN, required: true });
const app = express();
// A paired device relays a person from another machine: the core reads it as a person, never as a session here.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.headers['x-test-device'] === bob.user.id) {
    req.auth = { kind: 'device', user: bob.user, isSuperadmin: false, deviceId: 'device-test' } as Request['auth'];
    next();
    return;
  }
  daemonAuth(req, res, next);
});
app.use(express.json());
registerAccountLinkRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => {
  server.closeAllConnections();
  server.close();
});

function call(path: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: unknown) {
  return fetch(`${base}${path}`, method === 'GET' ? { headers } : {
    method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  });
}
const request = (userId: string, subject = randomUUID()) => insertAccountLinkRequest({
  pluginId: PLUGIN, userId, subject, actions: ['missions.kill'], days: 7, reason: 'Stop from the other desk', requestedBy: root.user.id,
});

test('every route refuses an anonymous caller, the daemon token, a mission\'s token and a paired device', async () => {
  const link = request(bob.user.id);
  for (const [headers, status, who] of [
    [{}, 401, 'anonymous'],
    [{ authorization: `Bearer ${TOKEN}` }, 403, 'daemon token'],
    [{ authorization: `Bearer ${MISSION_TOKEN}` }, 403, 'mission token'],
    [{ 'x-test-device': bob.user.id }, 403, 'paired device'],
  ] as const) {
    assert.equal((await call(BASE, 'GET', headers)).status, status, `list, ${who}`);
    assert.equal((await call(`${BASE}?scope=all`, 'GET', headers)).status, status, `list all, ${who}`);
    for (const action of ['accept', 'decline', 'revoke']) {
      assert.equal((await call(`${BASE}/${link.id}/${action}`, 'POST', headers)).status, status, `${action}, ${who}`);
    }
  }
  assert.equal(getAccountLinkRow(link.id)?.state, 'pending', 'nothing changed');
});

test('a page of another site cannot answer or end a link with the holder\'s cookie', async () => {
  const link = request(eve.user.id);
  const crossSite = { ...eve.headers, 'sec-fetch-site': 'cross-site' };
  // No Sec-Fetch-Site: the Origin is compared to the host the request reached (127.0.0.1 here).
  const foreignOrigin = { cookie: eve.headers.cookie, origin: 'https://evil.example' };
  for (const headers of [crossSite, foreignOrigin]) {
    for (const action of ['accept', 'decline', 'revoke']) {
      const res = await call(`${BASE}/${link.id}/${action}`, 'POST', headers);
      assert.equal(res.status, 403, action);
      assert.equal(((await res.json()) as { code?: string }).code, 'cross_site_refused', action);
    }
  }
  assert.equal(getAccountLinkRow(link.id)?.state, 'pending', 'the consent stays with a click on this machine');
});

test('a person lists their own links; only a superadmin lists everyone\'s', async () => {
  const bobs = request(bob.user.id);
  const adas = request(ada.user.id);
  const own = (await (await call(BASE, 'GET', bob.headers)).json()) as { links: Array<{ id: string; pluginId: string; status: string; reason: string }> };
  assert.ok(own.links.some((l) => l.id === bobs.id && l.pluginId === PLUGIN && l.status === 'pending' && l.reason === 'Stop from the other desk'));
  assert.ok(!own.links.some((l) => l.id === adas.id));
  assert.equal((await call(`${BASE}?scope=all`, 'GET', bob.headers)).status, 403);
  const all = (await (await call(`${BASE}?scope=all&plugin=${PLUGIN}`, 'GET', root.headers)).json()) as { links: Array<{ id: string }> };
  assert.ok(all.links.some((l) => l.id === bobs.id) && all.links.some((l) => l.id === adas.id));
  assert.equal((await call(`${BASE}?scope=everything`, 'GET', root.headers)).status, 400);
  assert.equal((await call(`${BASE}?userId=${bob.user.id}`, 'GET', root.headers)).status, 400, 'an unknown filter');
});

test('the superadmin who asked cannot accept for Bob; Bob accepts, then revokes', async () => {
  const link = request(bob.user.id);
  assert.equal((await call(`${BASE}/${link.id}/accept`, 'POST', root.headers)).status, 404, 'not theirs to answer');
  assert.equal((await call(`${BASE}/${link.id}/decline`, 'POST', root.headers)).status, 404);
  assert.equal((await call(`${BASE}/${link.id}/accept`, 'POST', ada.headers)).status, 404);
  assert.equal(getAccountLinkRow(link.id)?.state, 'pending');
  assert.equal((await call(`${BASE}/${link.id}/accept`, 'POST', bob.headers, { actions: ['missions.spawn'] })).status, 400, 'the holder changes nothing of the request');

  const accepted = await call(`${BASE}/${link.id}/accept`, 'POST', bob.headers);
  assert.equal(accepted.status, 200);
  const body = (await accepted.json()) as { link: { status: string; acceptedBy: string; actions: string[] } };
  assert.equal(body.link.status, 'active');
  assert.equal(body.link.acceptedBy, bob.user.id);
  assert.deepEqual(body.link.actions, ['missions.kill']);
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.accept' && r.user_id === bob.user.id));
  assert.equal((await call(`${BASE}/${link.id}/accept`, 'POST', bob.headers)).status, 409, 'answered once');

  assert.equal((await call(`${BASE}/${link.id}/revoke`, 'POST', ada.headers)).status, 404, 'another account');
  const revoked = (await (await call(`${BASE}/${link.id}/revoke`, 'POST', bob.headers)).json()) as { revoked: boolean; link: { status: string; reasonCode: string } };
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.link.status, 'revoked');
  assert.equal(revoked.link.reasonCode, 'holder');
  const again = (await (await call(`${BASE}/${link.id}/revoke`, 'POST', bob.headers)).json()) as { revoked: boolean };
  assert.equal(again.revoked, false);
});

test('Bob declines; a superadmin revokes anyone\'s link as superadmin', async () => {
  const declined = request(bob.user.id);
  const res = await call(`${BASE}/${declined.id}/decline`, 'POST', bob.headers);
  assert.equal(res.status, 200);
  assert.equal(getAccountLinkRow(declined.id)?.end_reason, 'declined');
  assert.equal((await call(`${BASE}/${declined.id}/accept`, 'POST', bob.headers)).status, 409, 'a declined request stays declined');

  const held = request(ada.user.id);
  assert.equal((await call(`${BASE}/${held.id}/revoke`, 'POST', root.headers)).status, 200);
  assert.equal(getAccountLinkRow(held.id)?.end_reason, 'superadmin');
});

test('a request raises a card for its holder only, which closes once it is answered or withdrawn', async () => {
  const card = (id: string) => dbApi.listActiveNotifications('action_required').find(({ anchor }) => anchor === accountLinkCardAnchor(id));
  for (const [answer, headers] of [['accept', bob.headers], ['decline', bob.headers], ['revoke', root.headers]] as const) {
    const link = request(bob.user.id);
    await accountLinkCardsSettled();
    const raised = card(link.id);
    assert.ok(raised, `a card for the request answered by ${answer}`);
    assert.equal(raised.owner_user_id, bob.user.id, 'the holder\'s card, not the requester\'s');
    assert.equal(raised.source, `plugin:${PLUGIN}`);
    assert.equal(raised.expires_at, link.expires_at, 'it lapses with the request');
    assert.equal((await call(`${BASE}/${link.id}/${answer}`, 'POST', headers)).status, 200);
    await accountLinkCardsSettled();
    assert.equal(card(link.id), undefined, `${answer} closes the card`);
  }
});

test('an unknown or malformed link id reads as not found', async () => {
  for (const id of [randomUUID(), 'not-a-uuid']) {
    for (const action of ['accept', 'decline', 'revoke']) {
      assert.equal((await call(`${BASE}/${id}/${action}`, 'POST', bob.headers)).status, 404, `${action} ${id}`);
    }
  }
});
