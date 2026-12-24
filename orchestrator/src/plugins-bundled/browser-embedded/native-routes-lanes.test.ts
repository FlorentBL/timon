import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../../db.js';
import { bus } from '../../bus.js';
import { apiError } from '../../api-error.js';
import { config, resetConfig, setConfig } from '../../config/load.js';
import { invalidateSettingsCache, setSetting } from '../../settings.js';
import { createBrowserProfile, type BrowserProfile } from '../../browser-profiles.js';
import { upsertBrowserCredential } from '../../browser-credentials.js';
import { browserResultUnknown, NativeBrowserError, type callNativeBrowser } from '../../native-browser-provider.js';
import { browserLaneMode, missionLaneId, type BrowserLaneMode } from '../../native-browser-lanes.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerNativeBrowserRoutes, watchMissionBrowserLanes } from './native-routes.js';

resolveMasterKey({ keyring: null });

/**
 * A desktop that keeps lanes the way the real engine does (`desktop/src/native-browser.ts`):
 * tabs, active tab and refusals per lane, `start`/`stop`/`recordStatus` on `main` only.
 */
type FakeLane = { tabs: Map<string, string>; active: string };
const desktop = new Map<string, { running: boolean; lanes: Map<string, FakeLane> }>();
const calls: { id: string; command: Record<string, unknown> }[] = [];
let tabSeq = 0;
let desktopDown = false;
const refuse = (message: string, status: number): never => {
  throw new NativeBrowserError(apiError('browser_command_failed', `Browser command failed: ${message}`, { detail: message }), status);
};
const newLane = (): FakeLane => {
  const id = `tab-${++tabSeq}`;
  return { tabs: new Map([[id, 'about:blank']]), active: id };
};
const originOf = (url: string): string | null => { try { return new URL(url).origin; } catch { return null; } };
let intercept: typeof callNativeBrowser | undefined;
let observeWait: ((signal: AbortSignal) => Promise<unknown>) | undefined;
const fakeDesktop: typeof callNativeBrowser = async (profileId, command, options) => {
  calls.push({ id: profileId, command });
  if (intercept) await intercept(profileId, command, options);
  if (desktopDown) throw new NativeBrowserError(apiError('browser_desktop_unavailable', 'The desktop browser is unavailable.'), 503);
  const action = String(command.action);
  const laneId = command.laneId === undefined ? 'main' : String(command.laneId);
  const profile = desktop.get(profileId) ?? { running: false, lanes: new Map<string, FakeLane>() };
  desktop.set(profileId, profile);
  const status = (id: string) => {
    const lane = profile.lanes.get(id);
    return { running: !!lane, profileId, ...(id === 'main' ? {} : { laneId: id }),
      tabs: lane ? [...lane.tabs].map(([tab, url]) => ({ id: tab, url })) : [], activeTabId: lane?.active ?? null,
      lanes: [...profile.lanes].map(([each, open]) => ({ id: each, tabCount: open.tabs.size,
        origins: [...new Set([...open.tabs.values()].map(originOf).filter((origin) => origin && origin !== 'null'))] })) };
  };
  const warningFor = (url: string) => {
    const origin = originOf(url);
    for (const [id, other] of profile.lanes) {
      if (id !== laneId && [...other.tabs.values()].some((open) => originOf(open) === origin)) {
        return { warning: 'Another browser lane has a tab on this origin. Lanes in the same profile share site data.' };
      }
    }
    return {};
  };
  if (laneId !== 'main' && ['start', 'stop', 'recordStatus'].includes(action)) refuse('This browser command requires the main lane.', 403);
  if (action === 'start') {
    if (!profile.running) { profile.running = true; profile.lanes.set('main', newLane()); }
    return status('main');
  }
  if (action === 'stop') { profile.running = false; profile.lanes.clear(); return status('main'); }
  if (action === 'recordStatus') return { recording: null };
  if (action === 'laneOpen' || action === 'laneClose') {
    if (laneId === 'main') refuse('Use start or stop for the main browser lane.', 400);
    if (action === 'laneClose') { profile.lanes.delete(laneId); return status(laneId); }
    if (!profile.running) refuse('The requested browser profile is not running.', 409);
    if (!profile.lanes.has(laneId)) {
      if (profile.lanes.size >= 4) refuse('A browser profile can have at most 4 lanes.', 409);
      profile.lanes.set(laneId, newLane());
    }
    return status(laneId);
  }
  const lane = profile.lanes.get(laneId) ?? refuse('The requested browser lane is not open.', 404);
  const ownTab = (value: unknown): string => (typeof value === 'string' && lane.tabs.has(value)
    ? value : refuse('The tab does not belong to this browser lane.', 404));
  switch (action) {
    case 'wait': return observeWait ? observeWait(options!.signal!) : { ready: command.condition };
    case 'status': return status(laneId);
    case 'navigate': {
      const url = String(command.url);
      lane.tabs.set(lane.active, url);
      return { ...status(laneId), ...warningFor(url) };
    }
    case 'newTab': {
      const url = String(command.url);
      const id = `tab-${++tabSeq}`;
      const warning = warningFor(url);
      lane.tabs.set(id, url);
      lane.active = id;
      return { ...status(laneId), ...warning };
    }
    case 'activateTab': lane.active = ownTab(command.tabId); return status(laneId);
    case 'closeTab': lane.tabs.delete(ownTab(command.tabId)); return status(laneId);
    case 'screenshot': return { data: Buffer.from(`${laneId} ${lane.tabs.get(lane.active)}`).toString('base64'), mimeType: 'image/jpeg' };
    case 'evaluate': return { result: originOf(lane.tabs.get(lane.active) ?? '') };
    case 'fillCredential': return { filled: true };
    default: return status(laneId);
  }
};

const alice = createTestAccount(dbApi, { email: 'lanes-alice@example.test', name: 'Alice', passwordHash: 'unused' });
const cookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(cookie), userId: alice.id, expiresAt: Date.now() + 60_000 });
// Reads every account's profiles, but holds none of Alice's sign-ins.
const root = createTestAccount(dbApi, { email: 'lanes-root@example.test', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const rootCookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(rootCookie), userId: root.id, expiresAt: Date.now() + 60_000 });
let mode: BrowserLaneMode = 'per-mission';
const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'lanes-test-daemon' }));
app.use(express.json());
const routes = registerNativeBrowserRoutes(app, {
  laneMode: () => mode,
  capabilities: async () => ({ available: true, chrome: { available: false, reason: 'none', message: 'Unavailable' } }),
  detectChrome: () => ({ found: false, reason: 'none' }),
  call: fakeDesktop,
});
const stopWatching = watchMissionBrowserLanes(routes);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => { stopWatching(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/native-browser`;

type Auth = 'user' | 'root' | 'daemon' | 'anonymous' | { token: string };
async function post(path: string, body: object, auth: Auth, clickId?: string, deadline?: string, signal?: AbortSignal) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (clickId) headers['x-timon-click'] = clickId;
  if (deadline) headers['x-timon-deadline-ms'] = deadline;
  if (auth === 'user') headers.cookie = `${SESSION_COOKIE}=${cookie}`;
  if (auth === 'root') headers.cookie = `${SESSION_COOKIE}=${rootCookie}`;
  if (auth === 'daemon') headers.authorization = 'Bearer lanes-test-daemon';
  if (typeof auth === 'object') headers.authorization = `Bearer ${auth.token}`;
  const res = await fetch(`${base}/${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
  return { status: res.status, json: await res.json() as { result?: any; error?: string; code?: string } };
}
function missionOn(profile: BrowserProfile): { id: string; auth: { token: string }; lane: string } {
  const id = randomUUID();
  dbApi.createMission(id, 'lanes-agent', 'test', undefined, alice.id);
  dbApi.setMissionBrowserProfile(id, profile.id);
  return { id, auth: { token: issueMissionApiToken(id) }, lane: missionLaneId(id) };
}
const tabsOf = (result: { tabs?: { id: string; url: string }[] }) => (result.tabs ?? []).map((tab) => tab.url);

test('one deadline covers lane setup and the queue, mission completion aborts shared and private gestures', async t => {
  const click = { action: 'input', event: { type: 'click' }, deadlineMs: Number.MAX_SAFE_INTEGER };
  t.after(() => { intercept = undefined; mode = 'per-mission'; });
  for (const laneMode of ['per-mission', 'shared'] as const) {
    mode = laneMode;
    const a = missionOn(createBrowserProfile({ name: 'Cancel ' + mode, owner_user_id: alice.id }));
    const deadlines: (number | undefined)[] = [];
    const started = Promise.withResolvers<void>();
    let presses = 0;
    let aborted = false;
    intercept = async (_, command, options) => {
      if (command.action === 'laneClose') return;
      deadlines.push(options?.deadlineMs);
      assert.equal(command.deadlineMs, undefined);
      if (command.action === 'input') {
        presses++;
        started.resolve();
        await once(options!.signal!, 'abort');
        aborted = true;
      }
    };
    const send = (deadline: string) => post('mission/command', click, a.auth, undefined, deadline);
    assert.equal((await send('invalid')).status, 400);
    assert.equal((await send(String(Date.now() - 10))).status, 504);
    assert.equal(deadlines.length, 0);
    const deadline = Date.now() + 10_000;
    const active = send(String(deadline));
    await started.promise;
    assert.deepEqual(deadlines, mode === 'shared' ? [deadline] : [deadline, deadline, deadline]);
    const queued = send(String(Date.now() + 50));
    assert.equal((await queued).json.code, 'browser_command_timeout');
    await routes.endMission(a.id);
    assert.equal((await active).json.code, 'browser_result_unknown');
    assert.equal(aborted, true);
    assert.equal(presses, 1);
  }
});

test('a lost publish reply blocks both click paths until a successful observation on this mission', async t => {
  const profile = createBrowserProfile({ name: 'Publish', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  const first = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  let published = 0;
  intercept = async (_, command) => {
    if (command.action === 'snapshot' && command.laneId === a.lane) refuse('Snapshot failed', 409);
    if (command.action === 'input' || command.action === 'target') {
      published++;
      first.resolve();
      await reply.promise;
      throw new NativeBrowserError(browserResultUnknown(), 409);
    }
  };
  t.after(() => { reply.resolve(); intercept = undefined; });
  const click = { action: 'target', operation: 'click', uid: '42' };
  const publish = post('mission/command', click, a.auth);
  await first.promise;
  const duplicate = post(profile.id + '/command', { action: 'input', event: { type: 'click' } }, a.auth);
  reply.resolve();
  for (const res of await Promise.all([publish, duplicate])) assert.equal(res.json.code, 'browser_result_unknown');
  assert.equal((await post('mission/command', { action: 'snapshot' }, b.auth)).status, 200);
  assert.equal((await post('mission/command', { action: 'snapshot' }, a.auth)).status, 409);
  assert.equal((await post('mission/command', click, a.auth)).json.code, 'browser_result_unknown');
  assert.equal(published, 1);
  assert.equal((await post('mission/command', { action: 'screenshot' }, a.auth)).status, 200);
  assert.equal((await post('mission/command', { action: 'evaluate' }, a.auth)).status, 200);
});

for (const [name, gesture] of [
  ['key', { action: 'input', event: { type: 'key', key: 'Enter' } }],
  ['fill', { action: 'target', operation: 'fill', uid: '42', value: 'Ada' }],
] as const) {
  test(`a lost ${name} reply expires like a click: unknown outcome, then a barrier until an observation`, async t => {
    const profile = createBrowserProfile({ name: `Lost ${name}`, owner_user_id: alice.id });
    const a = missionOn(profile);
    let sent = 0;
    let lost = true;
    intercept = async (_, command) => {
      if (command.action === 'input' || command.action === 'target') {
        sent++;
        if (lost) throw new NativeBrowserError(browserResultUnknown(), 409);
      }
    };
    t.after(() => { intercept = undefined; });
    assert.equal((await post('mission/command', gesture, a.auth)).json.code, 'browser_result_unknown');
    // The same gesture, another gesture and a read that is not an observation are all refused.
    assert.equal((await post('mission/command', gesture, a.auth)).json.code, 'browser_result_unknown');
    assert.equal((await post('mission/command', { action: 'input', event: { type: 'key', key: 'Tab' } }, a.auth)).json.code, 'browser_result_unknown');
    assert.equal(sent, 1, 'nothing reaches the desktop behind the barrier');
    lost = false;
    assert.equal((await post('mission/command', { action: 'screenshot' }, a.auth)).status, 200);
    assert.equal((await post('mission/command', gesture, a.auth)).status, 200, 'within the deadline and observed, a gesture answers');
    assert.equal(sent, 2);
  });
}

/** The desktop's refusal of an agent's change while the user drives (`native-browser-driving.ts`). */
const userDriving = () => new NativeBrowserError(apiError('browser_user_driving', 'The user is driving this tab.'), 409);

test('a refusal because the user drives blocks the mission until it observes again, on its own lane only', async (t) => {
  const profile = createBrowserProfile({ name: 'Driving', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  let driving = true;
  const sent: string[] = [];
  intercept = async (_, command) => {
    if (command.action !== 'navigate' && command.action !== 'evaluate') return;
    sent.push(`${String(command.action)} ${command.laneId === a.lane ? 'a' : 'b'}`);
    if (driving && command.laneId === a.lane) throw userDriving();
  };
  t.after(() => { intercept = undefined; });
  const go = (auth: { token: string }) => post('mission/command', { action: 'navigate', url: 'https://x.example/' }, auth);
  const refused = await go(a.auth);
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, 'browser_user_driving');
  driving = false;
  for (const action of ['navigate', 'evaluate']) {
    assert.equal((await post('mission/command', { action }, a.auth)).json.code, 'browser_user_driving', action);
  }
  assert.equal((await go(b.auth)).status, 200, 'another mission is not concerned');
  assert.deepEqual(sent, ['navigate a', 'navigate b'], 'nothing reaches the desktop behind the barrier');
  assert.equal((await post('mission/command', { action: 'screenshot' }, a.auth)).status, 200);
  assert.equal((await go(a.auth)).status, 200);
  await routes.endMission(a.id);
  await routes.endMission(b.id);
});

test('the owner\'s input goes ahead of the agent\'s waiting command, on the lane it names and no other', async (t) => {
  const profile = createBrowserProfile({ name: 'Priority', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  await post('mission/command', { action: 'start' }, a.auth);
  await post('mission/command', { action: 'start' }, b.auth);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  intercept = async (_, command) => {
    if (command.action === 'navigate') {
      order.push(String(command.url));
      if (command.url === 'running') { started.resolve(); await release.promise; }
    }
    if (command.action === 'input') order.push(`${String(command.commandActor)} ${String(command.laneId)} ${String(command.tabId)}`);
  };
  t.after(() => { release.resolve(); intercept = undefined; });
  const agent = (url: string) => post('mission/command', { action: 'navigate', url, commandActor: 'human' }, a.auth);
  const running = agent('running');
  await started.promise;
  const waiting = agent('waiting');
  // Both requests are in the daemon's queue before the user's: it arrived last and still goes first.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const user = post(`${profile.id}/command`,
    { action: 'input', event: { type: 'click' }, tabId: 'seen-tab', laneId: a.lane, clientId: 'priority-owner' }, 'user');
  await new Promise((resolve) => setTimeout(resolve, 50));
  release.resolve();
  for (const reply of await Promise.all([running, waiting, user])) assert.equal(reply.status, 200);
  assert.deepEqual(order, ['running', `human ${a.lane} seen-tab`, 'waiting']);
  assert.ok(calls.filter((call) => call.command.action === 'input' && call.id === profile.id)
    .every((call) => call.command.laneId === a.lane), 'B\'s lane never receives it');
  assert.ok(calls.filter((call) => call.command.action === 'navigate' && call.id === profile.id)
    .every((call) => call.command.commandActor === 'agent'), 'a mission cannot call itself the user');
  await routes.endMission(a.id);
  await routes.endMission(b.id);
});

test('click timing requires opt-in and a valid header, never a body field', async (t) => {
  const previous = process.env.TIMON_BROWSER_CLICK_TIMING;
  t.after(() => {
    if (previous === undefined) delete process.env.TIMON_BROWSER_CLICK_TIMING;
    else process.env.TIMON_BROWSER_CLICK_TIMING = previous;
  });
  const logs: string[] = [];
  t.mock.method(console, 'error', (line: string) => logs.push(line));
  const a = missionOn(createBrowserProfile({ name: 'Timing', owner_user_id: alice.id }));
  const clickId = randomUUID();
  const body = { action: 'input', event: { type: 'text', text: 'secret' }, clickTimingId: randomUUID() };
  delete process.env.TIMON_BROWSER_CLICK_TIMING;
  await post('mission/command', body, a.auth, clickId);
  assert.equal(calls.at(-1)?.command.clickTimingId, undefined);
  process.env.TIMON_BROWSER_CLICK_TIMING = '1';
  await post('mission/command', body, a.auth, 'secret');
  assert.equal(calls.at(-1)?.command.clickTimingId, undefined);
  assert.equal(logs.length, 0);
  await post('mission/command', body, a.auth, clickId);
  assert.equal(calls.at(-1)?.command.clickTimingId, clickId);
  assert.doesNotMatch(logs.join(''), /secret/);
  assert.equal(JSON.parse(logs[0]!).clickId, clickId);
});

test('only agent commands receive the current pointer setting and callers cannot override it', async (t) => {
  const profile = createBrowserProfile({ name: 'Pointer', owner_user_id: alice.id });
  const mission = missionOn(profile);
  const key = 'TIMON_BROWSER_POINTER_MODE';
  for (const name of [key, 'TIMON_BROWSER_NATURAL_POINTER']) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous !== undefined) process.env[name] = previous;
      invalidateSettingsCache();
    });
  }
  t.after(() => { setSetting(key, null); });
  const input = { action: 'input', event: { type: 'click', x: 8, y: 8, natural: true }, pointerMode: 'forged' };
  for (const mode of ['instant', 'natural', 'fast']) {
    assert.ok(setSetting(key, mode).ok);
    for (const body of [input, { action: 'target', operation: 'hover', uid: '42', pointerMode: 'forged' }]) {
      assert.equal((await post('mission/command', body, mission.auth)).status, 200);
      assert.equal(calls.at(-1)?.command.pointerMode, mode);
    }
  }
  assert.equal((await post(profile.id + '/command', { ...input, clientId: 'human-client' }, 'user')).status, 200);
  assert.equal(calls.at(-1)?.command.pointerMode, undefined);
  assert.equal(calls.at(-1)?.command.commandActor, 'human');
});

test('the lane limit setting is handed to the desktop when a lane opens', async () => {
  const profile = createBrowserProfile({ name: 'Lanes limit', owner_user_id: alice.id });
  const a = missionOn(profile);
  const before = calls.length;
  assert.equal((await post('mission/command', { action: 'status' }, a.auth)).status, 200);
  const opened = calls.slice(before).find((c) => c.command.action === 'laneOpen');
  assert.equal(opened?.command.maxLanes, 4, 'the default of TIMON_BROWSER_MAX_LANES');
});

test('a mission lane is derived from the token, opened at the first command, and never taken from the body', async () => {
  const profile = createBrowserProfile({ name: 'Lanes first', owner_user_id: alice.id });
  const a = missionOn(profile);
  assert.match(a.lane, /^m-[a-f0-9]{32}$/);
  assert.notEqual(a.lane, missionLaneId(randomUUID()));
  const before = calls.length;
  const started = await post('mission/command', { action: 'start', laneId: 'main' }, a.auth);
  assert.equal(started.status, 200);
  assert.deepEqual(calls.slice(before).map((c) => [c.command.action, c.command.laneId]), [['start', undefined], ['laneOpen', a.lane]]);
  assert.equal(started.json.result.laneId, a.lane, 'the agent sees its own lane');
  assert.deepEqual(started.json.result.control, { holder: null, kind: null });
  // The first command need not be `start`: the lane opens before it all the same.
  const lazy = missionOn(profile);
  const mark = calls.length;
  assert.equal((await post('mission/command', { action: 'navigate', url: 'https://lazy.example/' }, lazy.auth)).status, 200);
  assert.deepEqual(calls.slice(mark).map((c) => [c.command.action, c.command.laneId]),
    [['start', undefined], ['laneOpen', lazy.lane], ['navigate', lazy.lane]]);
  // A person's lane field reaches the desktop only from the profile's owner (see the owner tests below).
  await post(`${profile.id}/command`, { action: 'status' }, 'user');
  assert.equal(calls.at(-1)?.command.laneId, undefined, 'the panel drives `main` by default');
  assert.equal(calls.at(-1)?.command.action, 'status');
  await routes.endMission(lazy.id);
});

test('mission A can neither list, activate, close nor capture a tab of mission B, even with a forged lane or tab', async () => {
  const profile = createBrowserProfile({ name: 'Lanes isolation', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  await post('mission/command', { action: 'newTab', url: 'https://a.example/' }, a.auth);
  const bTabs = (await post('mission/command', { action: 'newTab', url: 'https://b.example/' }, b.auth)).json.result;
  const bTab = bTabs.activeTabId as string;
  assert.ok(tabsOf(bTabs).includes('https://b.example/'));

  const forged = { laneId: b.lane };
  const listed = await post('mission/command', { action: 'status', ...forged }, a.auth);
  assert.equal(listed.status, 200);
  assert.equal(calls.at(-1)?.command.laneId, a.lane, 'a forged lane is replaced by the token\'s');
  assert.ok(tabsOf(listed.json.result).includes('https://a.example/'));
  assert.ok(!tabsOf(listed.json.result).includes('https://b.example/'), 'B\'s tabs are not listed to A');
  assert.ok(!listed.json.result.tabs.some((tab: { id: string }) => tab.id === bTab));

  for (const action of ['activateTab', 'closeTab']) {
    const refused = await post('mission/command', { action, tabId: bTab, ...forged }, a.auth);
    assert.equal(refused.status, 404, action);
    assert.equal(calls.at(-1)?.command.laneId, a.lane);
  }
  // Through the profile route too: a mission token gets its lane there as well.
  assert.equal((await post(`${profile.id}/command`, { action: 'closeTab', tabId: bTab, ...forged }, a.auth)).status, 404);
  assert.equal(calls.at(-1)?.command.laneId, a.lane);
  const still = await post('mission/command', { action: 'status' }, b.auth);
  assert.equal(still.json.result.activeTabId, bTab, 'B\'s active tab did not move');
  assert.ok(tabsOf(still.json.result).includes('https://b.example/'), 'B\'s tab was not closed');

  // B's lane is computable from its mission id: opening or closing a lane is the daemon's alone.
  const count = calls.length;
  for (const action of ['laneOpen', 'laneClose']) {
    assert.equal((await post('mission/command', { action, ...forged }, a.auth)).status, 400, `${action} by a mission`);
    assert.equal((await post(`${profile.id}/command`, { action, ...forged }, a.auth)).status, 400, `${action} through the profile route`);
    assert.equal((await post(`${profile.id}/command`, { action, ...forged }, 'user')).status, 400, `${action} by the owner`);
  }
  assert.equal(calls.length, count, 'no lane command from a caller reaches the desktop');
  assert.equal(desktop.get(profile.id)?.lanes.has(b.lane), true, 'B keeps its lane');

  const shot = await post('mission/command', { action: 'screenshot', ...forged }, a.auth);
  assert.equal(shot.status, 200);
  assert.equal(Buffer.from(shot.json.result.data, 'base64').toString(), `${a.lane} https://a.example/`, 'A captures its own tab');
  await routes.endMission(a.id);
  await routes.endMission(b.id);
});

test('the profile\'s owner lists the lanes with their agent and watches one; a mission never sees the list', async () => {
  const profile = createBrowserProfile({ name: 'Lanes owner', owner_user_id: alice.id });
  const a = missionOn(profile);
  await post('mission/command', { action: 'navigate', url: 'https://a.example/page' }, a.auth);

  const listed = await post(`${profile.id}/command`, { action: 'status' }, 'user');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.result.lanes, [
    { id: 'main', tabCount: 1, origins: [], agent: null },
    { id: a.lane, tabCount: 1, origins: ['https://a.example'], agent: 'lanes-agent' },
  ]);
  const own = await post('mission/command', { action: 'status' }, a.auth);
  assert.equal(own.json.result.lanes, undefined, 'a mission never learns which sites the other lanes have open');
  const navigated = await post('mission/command', { action: 'navigate', url: 'https://a.example/next' }, a.auth);
  assert.equal(navigated.json.result.lanes, undefined, 'nor through any other command');

  const watched = await post(`${profile.id}/command`, { action: 'status', laneId: a.lane }, 'user');
  assert.equal(calls.at(-1)?.command.laneId, a.lane);
  assert.deepEqual(tabsOf(watched.json.result), ['https://a.example/next']);
  await post(`${profile.id}/command`, { action: 'screenshot', laneId: a.lane }, 'user');
  assert.equal(calls.at(-1)?.command.laneId, a.lane);

  // Presenting the lane takes that lane's lease and revokes only that lane's presentation.
  const mainClient = 'owner-main-client';
  const laneClient = 'owner-lane-client';
  assert.equal((await post(`${profile.id}/command`, { action: 'claimControl', clientId: mainClient }, 'user')).json.result.control.holder, 'you');
  const before = calls.length;
  const presented = await post(`${profile.id}/command`, { action: 'presentation', laneId: a.lane, clientId: laneClient }, 'user');
  assert.equal(presented.status, 200);
  assert.deepEqual(calls.slice(before).map((c) => [c.command.action, c.command.laneId]), [['revokePresentation', a.lane], ['presentation', a.lane]]);
  const mainControl = await post(`${profile.id}/command`, { action: 'status', clientId: mainClient }, 'user');
  assert.equal(mainControl.json.result.control.holder, 'you', 'watching an agent\'s tabs leaves the main lane to its controller');
  const laneControl = await post(`${profile.id}/command`, { action: 'status', laneId: a.lane, clientId: mainClient }, 'user');
  assert.equal(laneControl.json.result.control.holder, 'other');
  await routes.endMission(a.id);
});

test('the owner\'s panel learns the lane of the mission it shows and streams it; nobody else learns it, nor streams it', async (t) => {
  t.after(() => { mode = 'per-mission'; });
  const profile = createBrowserProfile({ name: 'Lanes follow', owner_user_id: alice.id });
  const a = missionOn(profile);
  const resolve = async (auth: 'user' | 'root' | { token: string }) => {
    const headers: Record<string, string> = auth === 'user' ? { cookie: `${SESSION_COOKIE}=${cookie}` }
      : auth === 'root' ? { cookie: `${SESSION_COOKIE}=${rootCookie}` } : { authorization: `Bearer ${auth.token}` };
    const res = await fetch(`${base}/resolve?agent=lanes-agent&mission=${a.id}`, { headers });
    return { status: res.status, json: await res.json() as { profile?: { id: string } | null; lane?: string; missionForeign?: boolean } };
  };
  const own = await resolve('user');
  assert.equal(own.status, 200);
  assert.equal(own.json.profile?.id, profile.id);
  assert.equal(own.json.lane, a.lane, 'the daemon derives the lane, as it does for the token');
  const foreign = await resolve('root');
  assert.equal(foreign.json.missionForeign, true);
  assert.equal(foreign.json.lane, undefined, 'another person never learns the lane of someone else\'s mission');
  assert.equal((await resolve(a.auth)).json.lane, undefined, 'nor does a mission');
  mode = 'shared';
  assert.equal((await resolve('user')).json.lane, undefined, 'shared lanes: the mission drives the user\'s own tabs');
  mode = 'per-mission';

  await post('mission/command', { action: 'start' }, a.auth);
  const before = calls.length;
  const streamed = await post(`${profile.id}/command`, { action: 'mediaStart', laneId: a.lane, clientId: 'owner-stream-client' }, 'user');
  assert.equal(streamed.status, 200);
  const sent = calls.slice(before).find((c) => c.command.action === 'mediaStart')?.command;
  assert.equal(sent?.laneId, a.lane, 'the stream shows the watched lane');
  assert.match(String(sent?.mediaActor), /^user:/, 'and belongs to the person watching it');
  const refused = await post(`${profile.id}/command`, { action: 'mediaStart', laneId: a.lane, clientId: 'root-stream-client' }, 'root');
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, 'browser_lane_owner_only');
  const agent = await post('mission/command', { action: 'mediaStart' }, a.auth);
  assert.equal(agent.status, 403, 'a mission never streams a lane, its own included');
  await routes.endMission(a.id);
});

test('another person, a forged or unknown lane, and an operation of the main lane are refused before the desktop', async () => {
  const profile = createBrowserProfile({ name: 'Lanes refusals', owner_user_id: alice.id });
  const a = missionOn(profile);
  await post('mission/command', { action: 'start' }, a.auth);
  const before = calls.length;
  const foreign = await post(`${profile.id}/command`, { action: 'status', laneId: a.lane }, 'root');
  assert.equal(foreign.status, 403);
  assert.equal(foreign.json.code, 'browser_lane_owner_only');
  for (const laneId of ['m-forged', '../main', 'M-' + 'a'.repeat(32), 42]) {
    const refused = await post(`${profile.id}/command`, { action: 'status', laneId }, 'user');
    assert.equal(refused.status, 400, String(laneId));
    assert.equal(refused.json.code, 'browser_lane_invalid');
  }
  for (const action of ['stop', 'start', 'fillCredential', 'recordStart', 'annotateStart', 'chromeSigninStatus', 'downloadDelete']) {
    const refused = await post(`${profile.id}/command`, { action, laneId: a.lane, clientId: 'owner-refused-client' }, 'user');
    assert.equal(refused.status, 400, action);
    assert.equal(refused.json.code, 'browser_lane_main_only', action);
  }
  assert.equal((await post(`${profile.id}/command`, { action: 'status', laneId: a.lane }, 'anonymous')).status, 401);
  assert.equal(calls.length, before, 'nothing reached the desktop');
  // Without a lane, the superadmin still reads the profile, but not the list of what agents have open.
  const plain = await post(`${profile.id}/command`, { action: 'status' }, 'root');
  assert.equal(plain.status, 200);
  assert.equal(plain.json.result.lanes, undefined);
  await routes.endMission(a.id);
});

test('an anonymous request and the daemon token are refused before reaching the desktop', async () => {
  const profile = createBrowserProfile({ name: 'Lanes auth', owner_user_id: alice.id });
  const before = calls.length;
  assert.equal((await post('mission/command', { action: 'start' }, 'anonymous')).status, 401);
  assert.equal((await post('mission/command', { action: 'status', laneId: 'main' }, 'anonymous')).status, 401);
  assert.equal((await post('mission/command', { action: 'start' }, 'daemon')).status, 403);
  assert.equal((await post('mission/command', { action: 'navigate', url: 'https://x.example/', laneId: 'm-forged' }, 'daemon')).status, 403);
  assert.equal((await post(`${profile.id}/command`, { action: 'status' }, 'anonymous')).status, 401);
  assert.equal(calls.length, before);
});

test('a mission\'s stop closes its lane only, and mission_complete closes the lane it opened', async () => {
  const profile = createBrowserProfile({ name: 'Lanes lifecycle', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  await post('mission/command', { action: 'start' }, a.auth);
  await post('mission/command', { action: 'start' }, b.auth);
  const stopped = await post('mission/command', { action: 'stop' }, a.auth);
  assert.equal(stopped.status, 200);
  assert.deepEqual([calls.at(-1)?.command.action, calls.at(-1)?.command.laneId], ['laneClose', a.lane]);
  assert.ok(!calls.some((c) => c.id === profile.id && c.command.action === 'stop'), 'the profile keeps running');
  assert.equal(desktop.get(profile.id)?.lanes.has(b.lane), true, 'B keeps its lane');
  assert.equal(desktop.get(profile.id)?.lanes.has('main'), true, 'the panel keeps its lane');

  const before = calls.length;
  bus.publish({ kind: 'mission_complete', missionId: b.id, status: 'completed', exitCode: 0 });
  for (let i = 0; i < 50 && calls.length === before; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.slice(before).map((c) => [c.id, c.command.action, c.command.laneId]), [[profile.id, 'laneClose', b.lane]]);
  assert.equal(desktop.get(profile.id)?.lanes.has(b.lane), false);

  // A mission that never opened a lane, or one already closed, sends nothing.
  const idle = missionOn(profile);
  const mark = calls.length;
  bus.publish({ kind: 'mission_complete', missionId: idle.id, status: 'completed', exitCode: 0 });
  bus.publish({ kind: 'mission_complete', missionId: a.id, status: 'failed', exitCode: 1 });
  await routes.endMission(b.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, mark);
});

test('a closed desktop at mission end is not an unhandled rejection', async () => {
  const profile = createBrowserProfile({ name: 'Lanes gone', owner_user_id: alice.id });
  const a = missionOn(profile);
  await post('mission/command', { action: 'start' }, a.auth);
  desktopDown = true;
  const before = calls.length;
  try {
    await routes.endMission(a.id);
  } finally {
    desktopDown = false;
  }
  assert.equal(calls.at(-1)?.command.action, 'laneClose');
  assert.equal(calls.length, before + 1);
});

test('the credential fill checks and types in the mission\'s lane, never in the panel\'s tab', async () => {
  const profile = createBrowserProfile({ name: 'Lanes credentials', owner_user_id: alice.id });
  const row = upsertBrowserCredential(profile, { origin: 'https://login.example', username: 'lane-user', password: 'lane-secret' });
  const a = missionOn(profile);
  await post('mission/command', { action: 'navigate', url: 'https://login.example/form' }, a.auth);
  const before = calls.length;
  const filled = await post('mission/command', { action: 'fillCredential', credentialId: row.id, laneId: 'main' }, a.auth);
  assert.equal(filled.status, 200);
  assert.deepEqual(filled.json.result, { filled: true });
  const sent = calls.slice(before);
  assert.deepEqual(sent.map((c) => [c.command.action, c.command.laneId, c.command.origin]), [['fillCredential', a.lane, 'https://login.example']],
    'the desktop checks the origin on the mission\'s active tab, and types there');
  await routes.endMission(a.id);
});

test('the same site in two lanes is a warning in the answer, never a refusal; the lane cap comes from the desktop', async () => {
  const profile = createBrowserProfile({ name: 'Lanes warning', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  await post('mission/command', { action: 'newTab', url: 'https://shared.example/one' }, a.auth);
  const second = await post('mission/command', { action: 'navigate', url: 'https://shared.example/two' }, b.auth);
  assert.equal(second.status, 200);
  assert.match(second.json.result.warning, /Another browser lane has a tab on this origin/);
  // `main` plus three mission lanes fill the profile.
  const c = missionOn(profile);
  assert.equal((await post('mission/command', { action: 'start' }, c.auth)).status, 200);
  const d = missionOn(profile);
  const refused = await post('mission/command', { action: 'start' }, d.auth);
  assert.equal(refused.status, 409);
  assert.match(refused.json.error ?? '', /at most 4 lanes/);
  for (const m of [a, b, c, d]) await routes.endMission(m.id);
});

test('only the token scopes snapshots, waits and target input, even on a shared lane', async () => {
  const profile = createBrowserProfile({ name: 'Accessible targets', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  const read = { action: 'snapshot', role: 'button', snapshotOwner: b.lane, laneId: b.lane, expression: 'ignored' };
  const click = { action: 'target', operation: 'click', uid: '42', snapshotOwner: a.lane };
  const wait = { action: 'wait', condition: 'visible', uid: '42', snapshotOwner: b.lane, laneId: b.lane, expression: 'ignored' };
  for (const body of [read, click, wait]) {
    assert.equal((await post('mission/command', body, 'anonymous')).status, 401);
  }
  assert.equal((await post('mission/command', read, a.auth)).status, 200);
  assert.deepEqual(calls.at(-1)?.command, { action: 'snapshot', role: 'button', commandActor: 'agent', laneId: a.lane, snapshotOwner: a.lane });
  assert.equal((await post('mission/command', { ...read, since: 'old' }, a.auth)).status, 200);
  assert.equal(calls.at(-1)?.command.since, 'old');
  assert.equal((await post('mission/command', wait, a.auth)).status, 200);
  assert.deepEqual(calls.at(-1)?.command, { action: 'wait', condition: 'visible', uid: '42', timeout: 10000,
    commandActor: 'agent', laneId: a.lane, snapshotOwner: a.lane });
  assert.equal((await post(profile.id + '/command', { ...wait, clientId: 'some-person' }, 'user')).status, 403);
  const before = calls.length;
  for (const body of [{ ...read, limit: 251 }, { ...read, name: 'x'.repeat(161) }, { ...click, uid: '1x' },
    { ...read, since: 'x'.repeat(129) }, { ...wait, condition: 'other' }, { ...wait, selector: 'button' },
    { ...wait, uid: undefined }, { ...wait, timeout: 60001 }, { ...wait, condition: 'url' },
    { action: 'wait', condition: 'stable', stableMs: 1 }, { action: 'wait', condition: 'text', text: '' },
    { ...click, operation: 'drag' }, { ...click, operation: 'fill', value: 'x'.repeat(32769) }]) {
    assert.equal((await post('mission/command', body, a.auth)).status, 400);
  }
  assert.equal(calls.length, before);
  mode = 'shared';
  try {
    assert.equal((await post('mission/command', wait, a.auth)).status, 200);
    assert.equal(calls.at(-1)?.command.snapshotOwner, a.lane);
    assert.equal(calls.at(-1)?.command.laneId, undefined);
    assert.equal((await post('mission/command', read, a.auth)).status, 200);
    assert.equal(calls.at(-1)?.command.snapshotOwner, a.lane);
    assert.equal((await post('mission/command', click, b.auth)).status, 200);
    assert.equal(calls.at(-1)?.command.snapshotOwner, b.lane);
    assert.equal(calls.at(-1)?.command.laneId, undefined);
  } finally { mode = 'per-mission'; }
});

test('a shared wait releases on disconnect or mission end without blocking gestures or cancelling a peer', { timeout: 5000 }, async () => {
  mode = 'shared';
  const profile = createBrowserProfile({ name: 'Shared waits', owner_user_id: alice.id });
  const a = missionOn(profile);
  const b = missionOn(profile);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  observeWait = async signal => {
    signals.push(signal);
    (signals.length === 1 ? first : second).resolve();
    await once(signal, 'abort');
    throw new NativeBrowserError('Browser wait cancelled.', 409);
  };
  const controller = new AbortController();
  try {
    await post('mission/command', { action: 'start' }, a.auth);
    const body = { action: 'wait', condition: 'url', url: '/done' };
    const pending = post('mission/command', body, a.auth);
    await first.promise;
    const peer = post('mission/command', body, b.auth, undefined, undefined, controller.signal);
    await second.promise;
    assert.equal((await post('mission/command', { action: 'navigate', url: 'https://example.test/' }, a.auth)).status, 200);
    await routes.endMission(a.id);
    assert.equal((await pending).status, 409);
    assert.ok(signals[0]!.aborted);
    assert.ok(!signals[1]!.aborted);
    const disconnected = once(signals[1]!, 'abort');
    controller.abort();
    await assert.rejects(peer, { name: 'AbortError' });
    await disconnected;
  } finally {
    observeWait = undefined;
    mode = 'per-mission';
    await routes.endMission(a.id);
    await routes.endMission(b.id);
  }
});

test('shared mode keeps every mission on the main lane and closes nothing at mission end', async () => {
  mode = 'shared';
  try {
    const profile = createBrowserProfile({ name: 'Lanes shared', owner_user_id: alice.id });
    const a = missionOn(profile);
    const before = calls.length;
    await post('mission/command', { action: 'start' }, a.auth);
    await post('mission/command', { action: 'navigate', url: 'https://shared-mode.example/', laneId: 'm-forged' }, a.auth);
    await post('mission/command', { action: 'stop' }, a.auth);
    const sent = calls.slice(before);
    assert.ok(sent.every((c) => c.command.laneId === undefined), 'nothing carries a lane');
    assert.ok(!sent.some((c) => c.command.action === 'laneOpen' || c.command.action === 'laneClose'));
    // The agent's stop still collects the profile's recording and picks first, as before lanes.
    assert.deepEqual(sent.map((c) => c.command.action), ['start', 'navigate', 'annotateCollect', 'recordStatus', 'stop']);
    const mark = calls.length;
    bus.publish({ kind: 'mission_complete', missionId: a.id, status: 'completed', exitCode: 0 });
    await routes.endMission(a.id);
    assert.equal(calls.length, mark);
  } finally {
    mode = 'per-mission';
  }
});

test('TIMON_BROWSER_LANES resolves environment, then config file, then per-mission; the settings table is ignored', () => {
  const previous = process.env.TIMON_BROWSER_LANES;
  const resolveWith = (env: string | undefined, file: string | undefined, table: string | undefined): BrowserLaneMode => {
    if (env === undefined) delete process.env.TIMON_BROWSER_LANES; else process.env.TIMON_BROWSER_LANES = env;
    const current = config();
    setConfig({ ...current, settings: file === undefined ? {} : { TIMON_BROWSER_LANES: file } });
    if (table !== undefined) dbApi.setSetting('TIMON_BROWSER_LANES', table);
    invalidateSettingsCache();
    return browserLaneMode();
  };
  try {
    assert.equal(resolveWith(undefined, undefined, undefined), 'per-mission');
    assert.equal(resolveWith(undefined, undefined, 'shared'), 'per-mission', 'the table cannot switch it');
    assert.equal(resolveWith(undefined, 'shared', undefined), 'shared');
    assert.equal(resolveWith('per-mission', 'shared', undefined), 'per-mission', 'the environment wins');
    assert.equal(resolveWith('everything', 'shared', undefined), 'shared', 'an unknown value falls to the next source');
  } finally {
    if (previous === undefined) delete process.env.TIMON_BROWSER_LANES; else process.env.TIMON_BROWSER_LANES = previous;
    resetConfig();
    invalidateSettingsCache();
  }
});
