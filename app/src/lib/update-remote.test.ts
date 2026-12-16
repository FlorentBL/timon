/**
 * The server's update as the page reads it: the daemon's state checked field
 * by field, the answers of its gestures turned into what the flow says, and a
 * verdict about another version kept out of this one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteState, readRemoteAnswer, remoteStateFor, type RemoteUpdateState } from './update-remote';

const HOST = { os: 'linux', format: 'deb', supported: true, reason: null } as const;
const STATE: RemoteUpdateState = {
  phase: 'ready', version: '0.1.8', received: 10, total: 10, commands: [], code: null, message: null, host: { ...HOST },
};

test('a state is read field by field; anything else is no state', () => {
  assert.deepEqual(parseRemoteState(STATE), STATE);
  assert.equal(parseRemoteState(null), null);
  assert.equal(parseRemoteState({ phase: 'exploded' }), null);
  assert.deepEqual(parseRemoteState({ phase: 'manual', commands: ['timon upgrade', 3], host: { os: 'beos', format: 'exe', supported: 'yes' } }), {
    phase: 'manual', version: null, received: null, total: null, commands: ['timon upgrade'], code: null, message: null,
    host: { os: null, format: null, supported: false, reason: null },
  });
});

test('the answers of a gesture: the new state, missions with their count, a refusal, a missing file', async () => {
  const ok = await readRemoteAnswer(Response.json({ ...STATE, phase: 'applying' }));
  assert.deepEqual(ok.outcome, { status: 'done' });
  assert.equal(ok.state?.phase, 'applying');
  const busy = await readRemoteAnswer(Response.json({ code: 'missions_running', params: { working: 3, live: 4 } }, { status: 409 }));
  assert.deepEqual(busy, { outcome: { status: 'missions', count: 3 }, state: null });
  for (const status of [401, 403]) assert.deepEqual((await readRemoteAnswer(Response.json({ error: 'forbidden' }, { status }))).outcome, { status: 'refused' });
  assert.deepEqual((await readRemoteAnswer(Response.json({ code: 'not_downloaded' }, { status: 409 }))).outcome, { status: 'not_downloaded' });
  assert.deepEqual((await readRemoteAnswer(Response.json({ code: 'nothing_to_apply' }, { status: 409 }))).outcome, { status: 'not_installed' });
  assert.deepEqual((await readRemoteAnswer(new Response('<html>', { status: 502 }))).outcome, { status: 'failed', code: null });
});

test('a download of another version is not this one\'s; an installation under way is the server\'s', () => {
  assert.equal(remoteStateFor(STATE, '0.1.8').phase, 'ready');
  const other = remoteStateFor(STATE, '0.1.9');
  assert.equal(other.phase, 'idle');
  assert.equal(other.version, null);
  assert.deepEqual(other.host, STATE.host);
  assert.equal(remoteStateFor({ ...STATE, phase: 'applying' }, '0.1.9').phase, 'applying');
  assert.equal(remoteStateFor({ ...STATE, phase: 'failed', version: null, code: 'network' }, '0.1.9').phase, 'failed');
});
