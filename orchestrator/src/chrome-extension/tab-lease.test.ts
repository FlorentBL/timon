/** Lent tabs: grant, revocation, refusal after the tab closes, expiry, deadlines, and who may answer. */
import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import {
  PRESENCE_TTL_MS, TAB_ACTIONS, TabLeaseError, announce, complete, dispatch, endLease, endTokenLeases, isTabAction,
  listLent, resetLeases, subscribe, tabOfRef, tabRef, type TabCommand,
} from './tab-lease.js';
import { latestTurnIsChrome, latestTurnWindow } from './turn-origin.js';
import { CHROME_ORIGIN, chromeOrigin } from './origin.js';

const M = '11111111-1111-4111-8111-111111111111';
const T = 'token-a';
const tab = (tabId: number) => ({ tabId, url: `https://example.com/${tabId}`, title: `t${tabId}` });
afterEach(() => resetLeases());
// Command deadlines are unref'd timers (a pending command must not keep the daemon alive). A test that awaits one
// would then see the event loop empty and be cancelled by the runner; a referenced timer keeps it open for the file.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

/** Connects a fake stream and returns what it received. */
function connect(tokenId = T, missionId = M): TabCommand[] {
  const got: TabCommand[] = [];
  subscribe(tokenId, missionId, (c) => got.push(c));
  return got;
}
const refOf = (tabId: number, tokenId = T) => tabRef(tokenId, M, tabId);

test('a lent tab is listed under a reference bound to the conversation and the token', () => {
  announce(T, M, 'agent', [tab(7)]);
  const [lent] = listLent(M);
  assert.equal(lent?.id, refOf(7));
  assert.match(lent!.id, /^chrome:[0-9a-f]{8}:7$/);
  assert.equal(tabOfRef(T, M, lent!.id), 7);
  // The same tab number under another token or conversation is another reference.
  assert.notEqual(refOf(7), refOf(7, 'token-b'));
  assert.equal(tabOfRef('token-b', M, lent!.id), null);
  assert.equal(tabOfRef(T, M, 'chrome:deadbeef:7'), null);
});

test('nothing is lent until the person lends it, and nothing is visible to another conversation', () => {
  assert.deepEqual(listLent(M), []);
  announce(T, M, 'agent', [tab(1)]);
  assert.deepEqual(listLent('22222222-2222-4222-8222-222222222222'), []);
});

test('revocation: a presence without the tab removes it and fails the commands waiting on it', async () => {
  announce(T, M, 'agent', [tab(1), tab(2)]);
  connect();
  const waiting = dispatch(M, refOf(1), 'snapshot', {});
  announce(T, M, 'agent', [tab(2)]);
  await assert.rejects(waiting, (e: unknown) => e instanceof TabLeaseError && e.code === 'revoked');
  await assert.rejects(dispatch(M, refOf(1), 'snapshot', {}), (e: unknown) => e instanceof TabLeaseError && e.code === 'tab_not_lent');
  announce(T, M, 'agent', []);
  assert.deepEqual(listLent(M), []);
});

test('a command is refused once the tab was closed (the extension reports it)', async () => {
  announce(T, M, 'agent', [tab(1)]);
  const got = connect();
  const first = dispatch(M, refOf(1), 'click', { ref: 'e1' });
  assert.equal(complete(T, got[0]!.id, { ok: false, error: 'tab_closed' }), true);
  assert.deepEqual(await first, { ok: false, error: 'tab_closed' });
  await assert.rejects(dispatch(M, refOf(1), 'snapshot', {}), (e: unknown) => e instanceof TabLeaseError && e.code === 'tab_not_lent');
});

test('expiry: a lease older than 75 s without presence lends nothing', async () => {
  const t0 = 1_000_000;
  announce(T, M, 'agent', [tab(1)], t0);
  connect();
  assert.equal(listLent(M, t0 + PRESENCE_TTL_MS).length, 1);
  assert.deepEqual(listLent(M, t0 + PRESENCE_TTL_MS + 1), []);
  await assert.rejects(dispatch(M, refOf(1), 'snapshot', {}, { now: t0 + PRESENCE_TTL_MS + 1 }), (e: unknown) => e instanceof TabLeaseError && e.code === 'tab_not_lent');
});

test('a command carries a deadline and times out when the extension never answers', async () => {
  announce(T, M, 'agent', [tab(1)]);
  const got = connect();
  const before = Date.now();
  const waiting = dispatch(M, refOf(1), 'snapshot', {}, { timeoutMs: 20 });
  assert.ok(got[0]!.deadline >= before + 20 && got[0]!.deadline <= Date.now() + 20);
  await assert.rejects(waiting, (e: unknown) => e instanceof TabLeaseError && e.code === 'timeout');
  // A late answer finds nothing to answer.
  assert.equal(complete(T, got[0]!.id, { ok: true }), false);
});

test('commands reach only the stream of the extension that lent the tab', async () => {
  announce(T, M, 'agent', [tab(1)]);
  const mine = connect(T);
  const other = connect('token-b');
  void dispatch(M, refOf(1), 'snapshot', {}).catch(() => {});
  assert.equal(mine.length, 1);
  assert.equal(other.length, 0);
  // Another token cannot answer it either.
  assert.equal(complete('token-b', mine[0]!.id, { ok: true }), false);
  assert.equal(complete(T, mine[0]!.id, { ok: true, data: 'x' }), true);
});

test('no open stream of the lending extension: refused at once, not queued', async () => {
  announce(T, M, 'agent', [tab(1)]);
  await assert.rejects(dispatch(M, refOf(1), 'snapshot', {}), (e: unknown) => e instanceof TabLeaseError && e.code === 'tab_unreachable');
});

test('the end of a conversation or of a token ends the leases', async () => {
  announce(T, M, 'agent', [tab(1)]);
  connect();
  const waiting = dispatch(M, refOf(1), 'snapshot', {});
  endLease(M);
  await assert.rejects(waiting, (e: unknown) => e instanceof TabLeaseError && e.code === 'revoked');
  assert.deepEqual(listLent(M), []);
  announce(T, M, 'agent', [tab(1)]);
  endTokenLeases(T);
  assert.deepEqual(listLent(M), []);
});

test('only the allowed actions exist: no script, secret or upload', () => {
  assert.deepEqual([...TAB_ACTIONS], ['snapshot', 'screenshot', 'navigate', 'click', 'type', 'press', 'scroll', 'wait_for', 'close_tab']);
  for (const bad of ['evaluate', 'run_script', 'upload_file', 'fill_credential', 'download']) assert.equal(isTabAction(bad), false, bad);
});

test('only a turn typed in the Chrome side panel reaches a lent tab', () => {
  const user = (payload: object) => ({ type: 'user', payload: JSON.stringify(payload) });
  const toolResult = user({ message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } });
  assert.equal(latestTurnIsChrome([]), false);
  assert.equal(latestTurnIsChrome([user({ message: { content: 'hi' }, origin: CHROME_ORIGIN }), toolResult]), true);
  // The app, a routine or another agent writing into the same conversation takes the tabs away.
  assert.equal(latestTurnIsChrome([user({ message: { content: 'hi' }, origin: CHROME_ORIGIN }), user({ message: { content: 'again' } })]), false);
  assert.equal(latestTurnIsChrome([user({ message: { content: 'hi' }, origin: CHROME_ORIGIN }), user({ message: { content: 'x' }, origin: { kind: 'agent', from: 'b' } })]), false);
  assert.equal(latestTurnIsChrome([user({ message: { content: 'hi' }, origin: { kind: 'chrome', from: 'someone-else' } })]), false);
});

test('the window of the panel a turn was typed in follows the turn, and only a Chrome turn', () => {
  const user = (payload: object) => ({ type: 'user', payload: JSON.stringify(payload) });
  const typed = user({ message: { content: 'open it' }, origin: chromeOrigin(42) });
  assert.equal(latestTurnWindow([typed]), 42);
  assert.equal(latestTurnWindow([user({ message: { content: 'hi' }, origin: chromeOrigin() })]), null);
  assert.equal(chromeOrigin(-1), CHROME_ORIGIN);
  assert.equal(chromeOrigin(1.5), CHROME_ORIGIN);
  // A later turn from the app or a routine takes the window away: the agent works alone again.
  assert.equal(latestTurnWindow([typed, user({ message: { content: 'again' } })]), null);
  assert.equal(latestTurnWindow([typed, user({ message: { content: 'x' }, origin: { kind: 'agent', from: 'b', window_id: 7 } })]), null);
});
