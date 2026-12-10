import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSharedSettings, sharedOf } from '../src/agents/shared.js';
import { KEYS, loadSettings } from '../src/agents/settings.js';

/** A chrome.storage.local in memory and a fake daemon holding the shared state. */
function world({ remote = { rev: 0, settings: null }, paired = true } = {}) {
  const store = {};
  const area = {
    get: async (keys) => { const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys); return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])); },
    set: async (values) => { Object.assign(store, values); },
  };
  const calls = { get: 0, put: [] };
  const api = {
    get: async () => { calls.get += 1; return structuredClone(remote); },
    put: async (_conn, settings) => { calls.put.push(settings); remote = { rev: remote.rev + 1, settings: structuredClone(settings) }; return { rev: remote.rev }; },
  };
  const shared = createSharedSettings({ api, loadConnection: async () => (paired ? { baseUrl: 'b', token: 't' } : null), area });
  return { store, shared, calls, remote: () => remote };
}
// loadSettings uses crypto.randomUUID and chrome.storage.local by default; the area is passed so no chrome global is needed.

test('a newly paired profile takes the shared settings, and applying them sends nothing back', async () => {
  const w = world({ remote: { rev: 3, settings: { enabled: true, ask: true, javascript: false, blocked: { 'bank.example': { agent: 'user' } } } } });
  assert.equal(await w.shared.pull(), true);
  assert.equal(w.store[KEYS.enabled], true);
  assert.equal(w.store[KEYS.ask], true);
  assert.deepEqual(w.store[KEYS.blocked], { 'bank.example': { agent: 'user' } });
  assert.equal(w.store[KEYS.sharedRev], 3);
  // The storage listener that follows the writes calls push: nothing to say.
  assert.equal(await w.shared.push(), false);
  assert.equal(w.calls.put.length, 0);
  // Nothing newer: nothing applied.
  assert.equal(await w.shared.pull(), false);
});

test('a change in this profile is sent, and the pause and the approved sites never are', async () => {
  const w = world();
  w.store[KEYS.enabled] = true;
  w.store[KEYS.paused] = true;
  w.store[KEYS.approved] = { 'a.example': {} };
  assert.equal(await w.shared.push(), true);
  assert.deepEqual(w.calls.put[0], { enabled: true, ask: false, javascript: false, blocked: {} });
  assert.equal(await w.shared.push(), false, 'unchanged: quiet');
  w.store[KEYS.javascript] = true;
  assert.equal(await w.shared.push(), true);
  assert.equal(w.remote().rev, 2);
});

test('a profile that keeps its own settings neither reads nor writes, and nothing is shared yet: the first profile seeds it', async () => {
  const own = world({ remote: { rev: 5, settings: { enabled: true, ask: false, javascript: false, blocked: {} } } });
  own.store[KEYS.shared] = false;
  assert.equal(await own.shared.pull(), false);
  assert.equal(own.store[KEYS.enabled], undefined);
  own.store[KEYS.ask] = true;
  assert.equal(await own.shared.push(), false);
  assert.equal(own.calls.put.length, 0);

  const first = world();
  first.store[KEYS.ask] = true;
  await first.shared.pull();
  assert.deepEqual(first.calls.put[0].ask, true, 'its choices become the person\'s');
  const untouched = world();
  await untouched.shared.pull();
  assert.equal(untouched.calls.put.length, 0, 'defaults are not worth sharing');
});

test('unpaired or unreachable: quiet, never throws', async () => {
  assert.equal(await world({ paired: false }).shared.pull(), false);
  const w = world();
  const broken = createSharedSettings({ api: { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } }, loadConnection: async () => ({}), area: { get: async () => ({}), set: async () => {} } });
  assert.equal(await broken.pull(), false);
  void w;
  assert.deepEqual(sharedOf({ blocked: { b: { agent: 'x' }, a: {} } }).blocked, { a: {}, b: { agent: 'x' } });
});

test('autonomous agents are on until the person switches them off: never set is on, an explicit off is kept', async () => {
  const w = world();
  const area = { get: async (k) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in w.store).map((x) => [x, w.store[x]])), set: async (v) => { Object.assign(w.store, v); } };
  assert.equal((await loadSettings(area)).enabled, true, 'a new install');
  // Nothing was shared and this profile changed nothing: it does not seed the daemon with the defaults.
  assert.equal(await w.shared.pull(), false);
  assert.equal(w.calls.put.length, 0);
  w.store[KEYS.enabled] = false;
  assert.equal((await loadSettings(area)).enabled, false, 'an explicit off');
  assert.equal(await w.shared.push(), true);
  assert.equal(w.calls.put[0].enabled, false, 'the choice to switch off is shared');
  const other = world({ remote: { rev: 2, settings: { enabled: false, ask: false, javascript: false, blocked: {} } } });
  await other.shared.pull();
  assert.equal(other.store[KEYS.enabled], false, 'a new profile follows the explicit off');
});
