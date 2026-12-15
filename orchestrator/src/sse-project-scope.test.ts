/**
 * The browser stream bounded by project sharing (TODO #1368): `/api/stream`
 * carries no event of a project the viewer may not see, even to a holder of
 * `missions:read:all` or `projects:manage`, and a viewer removed from a
 * project stops receiving its missions' events while the stream stays open.
 */
import './test-home.js';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/paid-license.js');

const { sseHandler } = await import('./sse.js');
const { bus } = await import('./bus.js');
const { dbApi, setMissionProjectResolver } = await import('./db.js');
const { createProject } = await import('./projects.js');
const { registerProjectMembershipSource } = await import('./users/project-access.js');
import type { RequestAuth } from './users/identity.js';

const alice = createTestAccount(dbApi, { email: 'sps-alice@example.com', name: 'Alice', passwordHash: 'x' });
const bob = createTestAccount(dbApi, { email: 'sps-bob@example.com', name: 'Bob', passwordHash: 'x' });
const dave = createTestAccount(dbApi, { email: 'sps-dave@example.com', name: 'Dave', passwordHash: 'x' });
grantTestPermissions(dbApi, dave.id, ['missions:read:all', 'projects:manage']);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);
setMissionProjectResolver((taskProject, _cwd, agent) =>
  taskProject?.trim() || (agent === 'x.dev' ? 'x' : agent === 'y.dev' ? 'y' : null));

const aliceX = 'm-sps-alice-x';
const bobX = 'm-sps-bob-x';
const bobY = 'm-sps-bob-y';
dbApi.createMission(aliceX, 'x.dev', 'alice on x', undefined, alice.id);
dbApi.createMission(bobX, 'x.dev', 'bob on x', undefined, bob.id);
dbApi.createMission(bobY, 'y.dev', 'bob on y', undefined, bob.id);

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
const handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);

const auth = (user: typeof alice): RequestAuth => ({ kind: 'session', user, isSuperadmin: false });

function globalStream(user: typeof alice): { text: () => string; close: () => void } {
  const chunks: string[] = [];
  const res = new EventEmitter() as unknown as Response & EventEmitter;
  Object.assign(res, {
    set: () => res,
    flushHeaders: () => {},
    write: (s: string) => { chunks.push(s); return true; },
    status: () => res,
    json: () => res,
  });
  const req = new EventEmitter() as unknown as Request & EventEmitter;
  Object.assign(req, { params: {}, query: {}, auth: auth(user) });
  sseHandler(req, res);
  return { text: () => chunks.join(''), close: () => { req.emit('close'); } };
}

function say(missionId: string, text: string): void {
  bus.publish({ kind: 'event', missionId, type: 'assistant', timestamp: Date.now(), payload: { text } });
}

test('missions:read:all on the stream: Dave hears X, never Y', () => {
  const s = globalStream(dave);
  try {
    say(aliceX, 'alice-x-line');
    say(bobY, 'bob-y-line');
    assert.match(s.text(), /alice-x-line/);
    assert.doesNotMatch(s.text(), /bob-y-line/);
  } finally { s.close(); }
});

test('a forge proposal of Y does not name Y to a projects:manage holder outside it', () => {
  const s = globalStream(dave);
  try {
    bus.publish({ kind: 'forge_proposals_changed', project: 'x', proposalId: 'p-x' });
    bus.publish({ kind: 'forge_proposals_changed', project: 'y', proposalId: 'p-y' });
    assert.match(s.text(), /p-x/);
    assert.doesNotMatch(s.text(), /p-y|"project":"y"/);
  } finally { s.close(); }
});

test('removed from X while his stream is open, Bob stops hearing X within the recheck delay; Y goes on', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const s = globalStream(bob);
  try {
    say(bobX, 'before-removal');
    assert.match(s.text(), /before-removal/);
    memberships[bob.id] = [];
    handle.invalidate(bob.id);
    t.mock.timers.tick(5_000);
    say(bobX, 'after-removal');
    say(bobY, 'still-on-y');
    assert.doesNotMatch(s.text(), /after-removal/);
    assert.match(s.text(), /still-on-y/);
  } finally { s.close(); }
});
