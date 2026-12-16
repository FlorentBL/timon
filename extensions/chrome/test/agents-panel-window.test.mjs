// A request typed in a window's side panel is answered in that window: the agent's tabs join the person's window, in the
// agent's group, and no window opens. Working alone (no panel window), or with the panel's window gone, keeps the window of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutonomousAgents } from '../src/agents/index.js';
import { KEYS } from '../src/agents/settings.js';

function fakeChrome() {
  let ids = 100;
  const tabs = new Map();
  const wins = new Map();
  const makeStore = () => { const data = {}; return { data, get: async (keys) => { const list = Array.isArray(keys) ? keys : [keys]; return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])])); }, set: async (o) => { Object.assign(data, structuredClone(o)); } }; };
  const listeners = () => { const set = new Set(); return { addListener: (f) => set.add(f), removeListener: (f) => set.delete(f), fire: (...a) => set.forEach((f) => f(...a)) }; };
  const removed = listeners();
  const groups = new Map();
  const calls = { windowsCreate: 0, windowsRemove: [] };
  const addTab = (windowId, url) => { const t = { id: ++ids, url, title: `t${ids}`, status: 'complete', active: true, windowId }; tabs.set(t.id, t); return t; };
  const api = {
    calls, wins, tabMap: tabs, groups, addTab,
    storage: { local: makeStore(), session: makeStore() },
    runtime: { id: 'me' },
    tabs: {
      onRemoved: removed, onUpdated: listeners(),
      get: async (id) => { if (!tabs.has(id)) throw new Error('No tab'); return { ...tabs.get(id) }; },
      create: async ({ windowId, url }) => { if (!wins.has(windowId)) throw new Error('No window'); return { ...addTab(windowId, url) }; },
      update: async (id, patch) => { Object.assign(tabs.get(id), patch); },
      remove: async (idOrIds) => { for (const id of [].concat(idOrIds)) { tabs.delete(id); removed.fire(id); } },
      ungroup: async (idOrIds) => { for (const id of [].concat(idOrIds)) for (const g of groups.values()) g.tabIds = g.tabIds.filter((t) => t !== id); },
      group: async ({ tabIds, groupId, createProperties }) => { const g = groupId ?? ++ids; groups.set(g, { windowId: createProperties?.windowId ?? groups.get(g)?.windowId, tabIds: [...(groups.get(g)?.tabIds ?? []), ...tabIds] }); return g; },
    },
    windows: {
      onRemoved: listeners(),
      get: async (id, opts) => { const w = wins.get(id); if (!w) throw new Error('No window'); return { id, type: 'normal', ...(opts?.populate ? { tabs: [...tabs.values()].filter((t) => t.windowId === id).map((t) => ({ ...t })) } : {}) }; },
      create: async ({ url }) => { calls.windowsCreate += 1; const id = ++ids; wins.set(id, { id }); const t = addTab(id, url); return { id, tabs: [{ ...t }] }; },
      remove: async (id) => { calls.windowsRemove.push(id); wins.delete(id); for (const [tid, t] of tabs) if (t.windowId === id) tabs.delete(tid); },
    },
    tabGroups: { update: async (id, props) => { Object.assign(groups.get(id), props); } },
    debugger: { onDetach: listeners(), attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
  };
  return api;
}

function setup() {
  const chromeApi = fakeChrome();
  chromeApi.storage.local.data[KEYS.enabled] = true;
  // The person's window, with a page of theirs.
  const personWin = 7;
  chromeApi.wins.set(personWin, { id: personWin });
  const personTab = chromeApi.addTab(personWin, 'https://mail.example/inbox');
  const agents = createAutonomousAgents({
    chromeApi,
    loadConnection: async () => ({ baseUrl: 'http://127.0.0.1:1', token: 't' }),
    api: { result: async () => {}, presence: async () => {} },
    ask: async () => 'always',
    sleep: async () => {},
  });
  const run = (agent, tool, args = {}, panel_window_id) => agents.execute({ agent, tool, args, deadline: Date.now() + 120_000, ...(panel_window_id !== undefined ? { panel_window_id } : {}) });
  return { chromeApi, agents, run, personWin, personTab };
}
const textOf = (r) => r.data.content.map((c) => c.text).join('\n');

test('panel: a request from a window opens the agent\'s tab in that window, grouped, and no window is created', async () => {
  const { chromeApi, run, personWin, personTab } = setup();
  const r = await run('Ada', 'navigate', { url: 'https://example.com/group' }, personWin);
  assert.equal(r.ok, true, r.error);
  assert.equal(chromeApi.calls.windowsCreate, 0);
  const [agentTab] = [...chromeApi.tabMap.values()].filter((t) => t.url === 'https://example.com/group');
  assert.equal(agentTab.windowId, personWin);
  assert.equal(agentTab.active, true);
  const group = [...chromeApi.groups.values()].find((g) => g.tabIds.includes(agentTab.id));
  assert.equal(group.title, 'Timon · Ada');
  assert.equal(group.windowId, personWin);
  assert.ok(!group.tabIds.includes(personTab.id));
  // tabs_create in a later turn from the same window joins the same group.
  const again = await run('Ada', 'tabs_create', { url: 'https://example.com/b' }, personWin);
  assert.equal(again.ok, true, again.error);
  assert.equal(chromeApi.groups.size, 1);
  assert.equal(chromeApi.calls.windowsCreate, 0);
});

test('panel: the agent sees only its own tabs, never the person\'s in the same window', async () => {
  const { run, personWin, personTab } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' }, personWin);
  const ctx = textOf(await run('Ada', 'tabs_context', {}, personWin));
  assert.match(ctx, /example\.com\/a/);
  assert.doesNotMatch(ctx, /mail\.example/);
  const read = await run('Ada', 'get_page_text', { tabId: personTab.id }, personWin);
  assert.equal(read.ok, false);
  assert.match(read.error, /does not belong/);
  const close = await run('Ada', 'tabs_close', { tabId: personTab.id }, personWin);
  assert.equal(close.ok, false);
});

test('panel: a window that is gone falls back to a window of the agent\'s own', async () => {
  const { chromeApi, run } = setup();
  const r = await run('Ada', 'tabs_create', { url: 'https://example.com/a' }, 999);
  assert.equal(r.ok, true, r.error);
  assert.equal(chromeApi.calls.windowsCreate, 1);
});

test('panel: with no panel window the agent works alone, in a window of its own', async () => {
  const { chromeApi, run, personWin } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' });
  assert.equal(chromeApi.calls.windowsCreate, 1);
  const own = [...chromeApi.tabMap.values()].find((t) => t.url === 'https://example.com/a');
  assert.notEqual(own.windowId, personWin);
});

test('panel: after a panel turn, an agent working alone leaves the person\'s window', async () => {
  const { chromeApi, run, personWin } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' }, personWin);
  await run('Ada', 'tabs_create', { url: 'https://example.com/b' });
  assert.equal(chromeApi.calls.windowsCreate, 1);
  const b = [...chromeApi.tabMap.values()].find((t) => t.url === 'https://example.com/b');
  assert.notEqual(b.windowId, personWin);
});

test('panel: stop closes the agent\'s tabs and never the person\'s window or tabs', async () => {
  const { chromeApi, agents, run, personWin, personTab } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' }, personWin);
  await run('Ada', 'tabs_create', { url: 'https://example.com/b' }, personWin);
  assert.equal(await agents.stop('Ada'), true);
  assert.deepEqual(chromeApi.calls.windowsRemove, []);
  assert.ok(chromeApi.wins.has(personWin));
  assert.deepEqual([...chromeApi.tabMap.values()].map((t) => t.id), [personTab.id]);
});

test('panel: stop all does the same, and a window left with only the agent\'s tabs is not closed either', async () => {
  const { chromeApi, agents, run, personWin, personTab } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' }, personWin);
  chromeApi.tabMap.delete(personTab.id); // the person closed their own page meanwhile
  await agents.stopAll();
  assert.deepEqual(chromeApi.calls.windowsRemove, []);
  assert.ok(chromeApi.wins.has(personWin));
});

test('panel: stopping an agent that works alone still closes its own window', async () => {
  const { chromeApi, agents, run } = setup();
  await run('Ada', 'tabs_create', { url: 'https://example.com/a' });
  await agents.stop('Ada');
  assert.equal(chromeApi.calls.windowsRemove.length, 1);
});
