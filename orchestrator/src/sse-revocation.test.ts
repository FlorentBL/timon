/**
 * An event stream is authenticated once, when it opens. These tests hold
 * streams open and then take the access away in every way an install can: the
 * account disabled, a session or a mission token revoked, a right withdrawn,
 * the licence lost. The stream must end — at once for a revocation, at the next
 * sweep otherwise — and never take a stream of another account down with it.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';

const { paidTestLicense } = await import('../tests/helpers/paid-license.js');
const { setLicenseState } = await import('./license/runtime.js');
const { unlicensed } = await import('./license/license.js');
const { sseHandler } = await import('./sse.js');
const { bus } = await import('./bus.js');
const { dbApi } = await import('./db.js');
const { hashSessionToken, SESSION_COOKIE } = await import('./users/session.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { liveConnectionCount, sweepLiveConnections } = await import('./users/live-connections.js');
const { reauthenticate } = await import('./plugins-bundled/http/auth.js');
import type { RequestAuth } from './users/identity.js';

const admin = createTestAccount(dbApi, { email: 'admin@example.com', name: 'Admin', passwordHash: 'x', isSuperadmin: true });

function account(email: string, permissions: string[] = ['missions:read']) {
  const user = createTestAccount(dbApi, { email, name: email, passwordHash: 'x' });
  grantTestPermissions(dbApi, user.id, permissions);
  const raw = `cookie-${randomUUID()}`;
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId: user.id, expiresAt: Date.now() + 3_600_000 });
  return { user, cookie: `${SESSION_COOKIE}=${raw}`, raw };
}

type Stream = { chunks: string[]; destroyed: boolean; close: () => void };

/** A stream opened as the auth middleware would have stamped the request. */
function open(auth: RequestAuth | undefined, headers: Record<string, string>, missionId = ''): Stream {
  const state: Stream = { chunks: [], destroyed: false, close: () => {} };
  const res = new EventEmitter() as unknown as Response & EventEmitter;
  Object.assign(res, {
    set: () => res,
    flushHeaders: () => {},
    write: (s: string) => { state.chunks.push(s); return true; },
    status() { return res; },
    json() { return res; },
    destroy() { state.destroyed = true; (res as unknown as EventEmitter).emit('close'); },
  });
  const req = new EventEmitter() as unknown as Request & EventEmitter;
  Object.assign(req, { params: { id: missionId }, headers, query: {}, ...(auth ? { auth } : {}) });
  sseHandler(req, res);
  state.close = () => { (req as unknown as EventEmitter).emit('close'); };
  return state;
}

const session = (a: ReturnType<typeof account>): RequestAuth => ({ kind: 'session', user: a.user, isSuperadmin: false });

function publish(missionId: string, text: string): void {
  bus.publish({ kind: 'event', missionId, type: 'assistant', timestamp: Date.now(), payload: { text } });
}

test('revoking an account closes its open streams at once, and only its own', () => {
  const ada = account('ada-revoked@example.com');
  const bob = account('bob-kept@example.com');
  const mission = randomUUID();
  dbApi.createMission(mission, 'ada.agent', 'ada mission', undefined, ada.user.id);
  const global = open(session(ada), { cookie: ada.cookie });
  const perMission = open(session(ada), { cookie: ada.cookie }, mission);
  const other = open(session(bob), { cookie: bob.cookie });
  assert.equal(liveConnectionCount(ada.user.id), 2);

  dbApi.setUserStatus(ada.user.id, 'disabled');
  dbApi.revokeUserAccess(ada.user.id);
  assert.equal(global.destroyed, true);
  assert.equal(perMission.destroyed, true);
  assert.equal(liveConnectionCount(ada.user.id), 0);
  const before = global.chunks.length;
  publish(mission, 'after-revocation');
  assert.equal(global.chunks.length, before, 'nothing more reaches the closed stream');
  assert.equal(other.destroyed, false, 'another account keeps its stream');
  other.close();
});

test('a session ended elsewhere closes its stream at the next sweep; a live one stays', () => {
  const ada = account('ada-logout@example.com');
  const bob = account('bob-logout@example.com');
  const stream = open(session(ada), { cookie: ada.cookie });
  const kept = open(session(bob), { cookie: bob.cookie });
  sweepLiveConnections();
  assert.equal(stream.destroyed, false, 'nothing changed: the sweep keeps it');

  dbApi.deleteSession(hashSessionToken(ada.raw));
  assert.equal(stream.destroyed, false, 'a deleted session row alone is not a revocation call');
  sweepLiveConnections();
  assert.equal(stream.destroyed, true);
  assert.equal(kept.destroyed, false);
  kept.close();
});

test('a stream cut to rights an account no longer holds ends after the role change', async () => {
  const ada = account('ada-narrowed@example.com', ['missions:read', 'missions:read:all']);
  const bob = account('bob-steady@example.com');
  const stream = open(session(ada), { cookie: ada.cookie });
  const steady = open(session(bob), { cookie: bob.cookie });
  const foreign = randomUUID();
  dbApi.createMission(foreign, 'admin.agent', 'admin mission', undefined, admin.id);
  publish(foreign, 'seen-with-all');
  assert.ok(stream.chunks.join('').includes('seen-with-all'), 'with :all the stream carries other accounts\' missions');

  grantTestPermissions(dbApi, ada.user.id, ['missions:read']);
  // The permission source asks for a sweep on the next turn of the loop.
  await new Promise((done) => setImmediate(done));
  assert.equal(stream.destroyed, true, 'the role lost :all: the stream opened with it ends');
  assert.equal(steady.destroyed, false, 'an account whose rights did not change keeps its stream');
  steady.close();
});

test('losing the licence ends the streams of the accounts it served, never the first superadmin\'s', () => {
  const ada = account('ada-licence@example.com');
  const raw = `cookie-${randomUUID()}`;
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId: admin.id, expiresAt: Date.now() + 3_600_000 });
  const owner = open({ kind: 'session', user: admin, isSuperadmin: true }, { cookie: `${SESSION_COOKIE}=${raw}` });
  const member = open(session(ada), { cookie: ada.cookie });
  try {
    setLicenseState(unlicensed('missing'));
    sweepLiveConnections();
    assert.equal(member.destroyed, true, 'a secondary account is suspended: its stream ends');
    assert.equal(owner.destroyed, false, 'the single-account owner keeps theirs');
  } finally {
    setLicenseState(paidTestLicense());
  }
  owner.close();
});

test('a mission token\'s stream ends with its account', () => {
  const ada = account('ada-mission@example.com');
  const mission = randomUUID();
  dbApi.createMission(mission, 'ada.agent', 'ada mission', undefined, ada.user.id);
  const token = issueMissionApiToken(mission);
  const live = dbApi.getLiveApiToken(hashSessionToken(token))!;
  const auth: RequestAuth = {
    kind: 'api-token', user: live.user, isSuperadmin: live.isSuperadmin, actorId: live.actorId,
    permissions: live.permissions, missionId: mission,
  };
  const stream = open(auth, { authorization: `Bearer ${token}` }, mission);
  sweepLiveConnections();
  assert.equal(stream.destroyed, false);
  dbApi.setUserStatus(ada.user.id, 'disabled');
  sweepLiveConnections();
  assert.equal(stream.destroyed, true);
});

test('the operator\'s stream survives account changes; a stolen cookie cannot keep another\'s alive', () => {
  const operator = open({ kind: 'daemon-token', user: admin, isSuperadmin: true }, { authorization: 'Bearer operator' });
  const ada = account('ada-swap@example.com');
  const bob = account('bob-swap@example.com');
  dbApi.revokeUserAccess(admin.id);
  sweepLiveConnections();
  assert.equal(operator.destroyed, false, 'the daemon-token is not an account credential');
  // A stream opened as Ada and later carrying Bob's cookie is not Ada's any more.
  assert.equal(reauthenticate({ headers: { cookie: bob.cookie } }, session(ada)), null);
  assert.notEqual(reauthenticate({ headers: { cookie: ada.cookie } }, session(ada)), null);
  assert.equal(reauthenticate({ headers: {} }, undefined), null, 'anonymous outlives no first account');
  operator.close();
});
