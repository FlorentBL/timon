/**
 * Who may answer an MCP elicitation over HTTP. An `accept` is the user's
 * confirmation sent to the MCP server: only a person gives it. Everything real
 * but the click: the daemon auth middleware, a mission token issued like at
 * spawn, a browser session cookie, the elicitation store.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-elicitation-routes-'));
await import('../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('./db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('./plugins-bundled/http/auth.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { SESSION_COOKIE, hashSessionToken, issueSessionToken } = await import('./users/session.js');
const { registerRoutes } = await import('./plugins-bundled/missions/routes.js');
const { listElicitations, routeHostRequest, withdrawHostRequest } = await import('./elicitations.js');
const { missionHasPendingPermission } = await import('./agent.js');
type Answer = import('./backends/types.js').HostRequestAnswer;

const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Owner', passwordHash: 'x' });
const stranger = createTestAccount(dbApi, { email: 'stranger@example.test', name: 'Stranger', passwordHash: 'x' });
dbApi.createMission('m-self', 'timon.coder', 'work', undefined, owner.id);
const missionToken = issueMissionApiToken('m-self');

function sessionFor(userId: string): string {
  const token = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(token), userId, expiresAt: Date.now() + 3_600_000, userAgent: null, createdAt: Date.now() });
  return `${SESSION_COOKIE}=${token}`;
}
const ownerCookie = sessionFor(owner.id);
const strangerCookie = sessionFor(stranger.id);

const app = express();
app.use(createDaemonAuthMiddleware({ token: ensureDaemonToken(), required: false }));
app.use(express.json());
registerRoutes(app);
const server = createServer(app);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Caller = { bearer: string } | { cookie: string } | null;
const mission: Caller = { bearer: missionToken };
const ownerBrowser: Caller = { cookie: ownerCookie };
const strangerBrowser: Caller = { cookie: strangerCookie };

function headers(caller: Caller): Record<string, string> {
  if (caller === null) return {};
  return 'bearer' in caller ? { authorization: `Bearer ${caller.bearer}` } : { cookie: caller.cookie };
}

function answer(id: string, caller: Caller, body: unknown): Promise<Response> {
  return fetch(`${base}/api/elicitations/${id}/answer`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers(caller) }, body: JSON.stringify(body),
  });
}

let seq = 0;
function ask() {
  const heard: Answer[] = [];
  routeHostRequest({
    missionId: 'm-self', agent: 'timon.coder', unattended: false,
    payload: {
      type: 'host_request', kind: 'elicitation', requestId: `req-${++seq}`, serverName: 'calendarmcp',
      message: 'Create this event?', mode: 'form',
      requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean' } }, required: ['confirm'] },
    },
    answer: (_requestId, a) => { heard.push(a); },
  });
  const card = listElicitations('m-self').at(-1);
  assert.ok(card);
  return { card, heard };
}

test.describe('answering an elicitation', { concurrency: false }, () => {
  test('an anonymous caller is refused with 401, list and answer alike', async () => {
    const { card, heard } = ask();
    assert.equal((await fetch(`${base}/api/elicitations`)).status, 401);
    assert.equal((await answer(card.id, null, { action: 'accept', content: { confirm: true } })).status, 401);
    assert.equal((await answer(card.id, null, { action: 'decline' })).status, 401);
    assert.equal(heard.length, 0);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'cancel' })).status, 200);
  });

  test('the owner lists it, a stranger does not see it', async () => {
    const { card } = ask();
    const mine = await (await fetch(`${base}/api/elicitations?mission_id=m-self`, { headers: headers(ownerBrowser) })).json() as { pending: Array<{ id: string; fields: unknown[] }> };
    assert.ok(mine.pending.some((e) => e.id === card.id));
    const theirs = await (await fetch(`${base}/api/elicitations`, { headers: headers(strangerBrowser) })).json() as { pending: unknown[] };
    assert.deepEqual(theirs.pending, []);
    assert.equal((await answer(card.id, strangerBrowser, { action: 'decline' })).status, 404);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'cancel' })).status, 200);
  });

  test('a mission token cannot accept, but may decline', async () => {
    const { card, heard } = ask();
    assert.equal((await answer(card.id, mission, { action: 'accept', content: { confirm: true } })).status, 403);
    assert.equal(heard.length, 0);
    assert.equal((await answer(card.id, mission, { action: 'decline' })).status, 200);
    assert.deepEqual(heard, [{ action: 'decline' }]);
  });

  test("the owner's browser accepts, and the content reaches the process", async () => {
    const { card, heard } = ask();
    assert.ok(missionHasPendingPermission('m-self'), 'the reaper spares a turn waiting on it');
    const res = await answer(card.id, ownerBrowser, { action: 'accept', content: { confirm: true } });
    assert.equal(res.status, 200);
    assert.deepEqual(heard, [{ action: 'accept', content: { confirm: true } }]);
    assert.equal(missionHasPendingPermission('m-self'), false);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'decline' })).status, 404, 'answered once');
  });

  test('TODO #1310: an answer to a card the agent gave up is a 409 that says so, to its readers only', async () => {
    const { card, heard } = ask();
    assert.equal(withdrawHostRequest('m-self', { type: 'host_request_cancelled', requestId: `req-${seq}` }), true);
    const late = await answer(card.id, ownerBrowser, { action: 'accept', content: { confirm: true } });
    assert.equal(late.status, 409);
    const body = await late.json() as { code?: string };
    assert.equal(body.code, 'elicitation_withdrawn');
    assert.equal((await answer(card.id, mission, { action: 'decline' })).status, 409);
    // A caller who cannot read the mission learns nothing more than before.
    assert.equal((await answer(card.id, strangerBrowser, { action: 'decline' })).status, 404);
    assert.equal(heard.length, 0);
  });

  test('a malformed body or content off the form is a 400, and the card stays', async () => {
    const { card, heard } = ask();
    assert.equal((await answer(card.id, ownerBrowser, { action: 'maybe' })).status, 400);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'accept', content: { confirm: { nested: true } } })).status, 400);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'accept', content: { confirm: 'yes' } })).status, 400);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'accept', extra: 1 })).status, 400);
    assert.equal(heard.length, 0);
    assert.equal((await answer(card.id, ownerBrowser, { action: 'cancel' })).status, 200);
  });
});
