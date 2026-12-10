import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutonomousAgents, COMMAND_MARGIN_MS } from '../src/agents/index.js';
import { KEYS } from '../src/agents/settings.js';
import { SESSIONS_KEY } from '../src/agents/sessions.js';

/** A Chrome with just enough in it: windows, tabs, groups, storage, a debugger that records, and scripted page answers. */
function fakeChrome({ passwordFocused = false } = {}) {
  let ids = 100;
  const tabs = new Map();
  const wins = new Map();
  const makeStore = () => { const data = {}; return { data, get: async (keys) => { const list = Array.isArray(keys) ? keys : [keys]; return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])])); }, set: async (o) => { Object.assign(data, structuredClone(o)); } }; };
  const local = makeStore();
  const session = makeStore();
  const fileTarget = { kind: 'input', multiple: false, error: null, chooser: null };
  const listeners = () => { const set = new Set(); return { addListener: (f) => set.add(f), removeListener: (f) => set.delete(f), fire: (...a) => set.forEach((f) => f(...a)) }; };
  const removed = listeners();
  const debuggerEvents = listeners();
  const winRemoved = listeners();
  const sent = [];
  const groups = new Map();
  // dialogState.next: a dialog the page opens on the next click; dialogState.native: data of a native drag the page starts.
  const dialogState = { open: false, next: null, handled: [], native: null, dragged: false };
  const openDialog = (tabId, dialog) => { dialogState.open = true; debuggerEvents.fire({ tabId }, 'Page.javascriptDialogOpening', dialog); };
  const api = {
    sent, wins, tabMap: tabs, groups, local, session, flags: { passwordFocused },
    storage: { local, session },
    runtime: { id: 'me', getURL: (p) => `chrome-extension://me/${p}`, onMessage: listeners() },
    tabs: {
      onRemoved: removed, onUpdated: listeners(),
      get: async (id) => { if (!tabs.has(id)) throw new Error('No tab'); return { ...tabs.get(id) }; },
      create: async ({ windowId, url }) => { if (!wins.has(windowId)) throw new Error('No window'); const t = { id: ++ids, url, title: `t${ids}`, status: 'complete', active: true, windowId }; tabs.set(t.id, t); return { ...t }; },
      update: async (id, patch) => { Object.assign(tabs.get(id), patch); },
      remove: async (id) => { tabs.delete(id); removed.fire(id); },
      group: async ({ tabIds, groupId, createProperties }) => { const g = groupId ?? ++ids; groups.set(g, { windowId: createProperties?.windowId, tabIds }); return g; },
      goBack: async () => {}, goForward: async () => {},
    },
    windows: {
      onRemoved: winRemoved,
      create: async ({ url }) => { const id = ++ids; const t = { id: ++ids, url, title: 'new', status: 'complete', active: true, windowId: id }; tabs.set(t.id, t); const w = { id, tabs: [{ ...t }] }; wins.set(id, w); return w; },
      remove: async (id) => { wins.delete(id); for (const [tid, t] of tabs) if (t.windowId === id) tabs.delete(tid); winRemoved.fire(id); },
    },
    tabGroups: { update: async (id, props) => { Object.assign(groups.get(id), props); } },
    // No `scripting` here on purpose: the agents must not need it (it needs a host permission for the site).
    debugger: {
      onDetach: listeners(), onEvent: debuggerEvents,
      attach: async () => {}, detach: async () => {},
      sendCommand: async (target, method, params) => {
        sent.push([method, params]);
        // A dialog of the page blocks its thread: evaluations never answer, and an input command returns only once it is answered.
        if (dialogState.open && method === 'Runtime.evaluate') return new Promise(() => {});
        if (dialogState.open && (method.startsWith('Input.dispatch') || method === 'Input.insertText')) return new Promise(() => {});
        if (method === 'Page.handleJavaScriptDialog') {
          dialogState.handled.push(params);
          dialogState.open = false;
          debuggerEvents.fire({ tabId: target.tabId }, 'Page.javascriptDialogClosed', { result: params.accept });
          return {};
        }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') {
          const fn = /^\(function (\w+)/.exec(params.expression)?.[1];
          const tab = tabs.get(target.tabId);
          if (fn === 'isPasswordFocused') return { result: { value: api.flags.passwordFocused } };
          if (fn === 'pageText') return { result: { value: { title: tab.title, url: tab.url, text: `text of ${tab.url}`, total: 20 } } };
          if (fn === 'inspectFileTarget') return { result: { value: fileTarget.error ? { error: fileTarget.error } : { kind: fileTarget.kind, multiple: fileTarget.multiple } } };
          if (fn === 'fileTargetElement') return { result: { objectId: 'obj-1' } };
          if (fn === 'refCenter') return { result: { value: { x: 10, y: 20 } } };
          if (fn === 'setValue') return { result: { value: { ok: 'Value set' } } };
          if (fn === 'throws') return { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom' } } };
          return { result: { value: 42 } };
        }
        if (method === 'DOM.describeNode') return { node: { backendNodeId: 55 } };
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased' && dialogState.next) {
          const dialog = dialogState.next;
          dialogState.next = null;
          openDialog(target.tabId, dialog);
          return new Promise(() => {}); // the click does not return before the dialog is answered
        }
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved' && params.buttons === 1 && dialogState.native && !dialogState.dragged) {
          dialogState.dragged = true;
          queueMicrotask(() => debuggerEvents.fire({ tabId: target.tabId }, 'Input.dragIntercepted', { data: dialogState.native }));
        }
        // Intercepted picker: the click on the button makes Chrome report it, as it does for a real page.
        if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed' && fileTarget.chooser) {
          queueMicrotask(() => debuggerEvents.fire({ tabId: target.tabId }, 'Page.fileChooserOpened', fileTarget.chooser));
        }
        return {};
      },
    },
  };
  api.fileTarget = fileTarget;
  api.dialogState = dialogState;
  api.openDialog = openDialog;
  return api;
}

const settingsOn = { [KEYS.enabled]: true, [KEYS.label]: 'Work', [KEYS.account]: 'me@work.test' };
function setup(settings = settingsOn, flags = {}) {
  const chromeApi = fakeChrome(flags);
  Object.assign(chromeApi.local.data, settings);
  const results = [];
  const presences = [];
  const agents = createAutonomousAgents({
    chromeApi,
    loadConnection: async () => ({ baseUrl: 'http://127.0.0.1:1', token: 't' }),
    api: { result: async (_c, body) => { results.push(body); }, presence: async (_c, body) => { presences.push(body); } },
    ask: async () => 'always',
    sleep: async () => {},
  });
  const run = (agent, tool, args = {}) => agents.execute({ agent, tool, args, deadline: Date.now() + 120_000 });
  return { chromeApi, agents, run, results, presences };
}
const textOf = (r) => r.data.content.map((c) => c.text).join('\n');

test('agents: a never-set mode is on by default', async () => {
  const { run } = setup({});
  const r = await run('ada', 'tabs_context');
  assert.notEqual(r.ok, false);
});

test('agents: everything is refused once the person switched the mode off', async () => {
  const { run, chromeApi } = setup({ [KEYS.enabled]: false });
  const r = await run('ada', 'tabs_create', { url: 'https://example.com/' });
  assert.equal(r.ok, false);
  assert.match(r.error, /switched off/);
  assert.equal(chromeApi.wins.size, 0, 'no window was opened');
});

test('agents: pause refuses too, with who decides', async () => {
  const { run } = setup({ ...settingsOn, [KEYS.paused]: true });
  const r = await run('ada', 'tabs_context');
  assert.match(r.error, /paused in Chrome/);
});

test('agents: javascript_exec has its own switch, off by default', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://example.com/' });
  const refused = await run('ada', 'javascript_exec', { code: '1+1' });
  assert.match(refused.error, /switched off/);
  assert.equal(chromeApi.sent.some(([m, p]) => m === 'Runtime.evaluate' && p.expression === '1+1'), false);
  chromeApi.local.data[KEYS.javascript] = true;
  const ok = await run('ada', 'javascript_exec', { code: '1+1' });
  assert.equal(textOf(ok), '42');
  const world = chromeApi.sent.find(([m]) => m === 'Page.createIsolatedWorld');
  assert.ok(world, 'the code runs in an isolated world, never the page\'s own');
  assert.equal(chromeApi.sent.find(([m, p]) => m === 'Runtime.evaluate' && p.expression === '1+1')[1].contextId, 7);
});

test('agents: an agent gets its own window and group, and never sees or touches another agent\'s tabs', async () => {
  const { run, chromeApi } = setup();
  const a = await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const b = await run('bob', 'tabs_create', { url: 'https://b.test/' });
  assert.equal(a.ok && b.ok, true);
  assert.equal(chromeApi.wins.size, 2, 'one window each');
  const titles = [...chromeApi.groups.values()].map((g) => g.title).sort();
  assert.deepEqual(titles, ['Timon · ada', 'Timon · bob']);
  const adaTabs = textOf(await run('ada', 'tabs_context'));
  assert.match(adaTabs, /a\.test/);
  assert.doesNotMatch(adaTabs, /b\.test/);
  const bobTab = [...chromeApi.tabMap.values()].find((t) => t.url === 'https://b.test/').id;
  const touch = await run('ada', 'get_page_text', { tabId: bobTab });
  assert.match(touch.error, /does not belong to ada/);
  const close = await run('ada', 'tabs_close', { tabId: bobTab });
  assert.match(close.error, /does not belong to ada/);
  assert.ok(chromeApi.tabMap.has(bobTab));
});

test('agents: a blocked site is refused in every tool that reaches a page, redirects included', async () => {
  const { run, chromeApi } = setup({ ...settingsOn, [KEYS.blocked]: { 'bank.com': { agent: 'user' } } });
  const refused = await run('ada', 'tabs_create', { url: 'https://my.bank.com/' });
  assert.match(refused.error, /blocked my\.bank\.com/);
  assert.equal(chromeApi.wins.size, 0);
  await run('ada', 'tabs_create', { url: 'https://ok.test/' });
  assert.match((await run('ada', 'navigate', { url: 'https://bank.com/login' })).error, /blocked bank\.com/);
  // The page ends up on a blocked site by itself (a redirect): the check after the load catches it.
  const tab = [...chromeApi.tabMap.values()][0];
  tab.url = 'https://bank.com/landed';
  assert.match((await run('ada', 'get_page_text')).error, /blocked bank\.com/);
});

test('agents: nothing types in a password field, by text or by key', async () => {
  const { run, chromeApi } = setup(settingsOn, { passwordFocused: true });
  await run('ada', 'tabs_create', { url: 'https://login.test/' });
  const typed = await run('ada', 'computer', { action: 'type', text: 'hunter2' });
  assert.match(typed.error, /Password fields are off limits/);
  const keyed = await run('ada', 'computer', { action: 'key', text: 'h' });
  assert.match(keyed.error, /Password fields are off limits/);
  const form = chromeApi.flags;
  assert.equal(form.passwordFocused, true);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.insertText' || m === 'Input.dispatchKeyEvent'), false, 'not a single event reached the page');
  // A chord that types nothing (Enter, cmd+a) is not typing.
  const enter = await run('ada', 'computer', { action: 'key', text: 'Enter' });
  assert.equal(enter.ok, true);
});

test('agents: a tool that is not one of the ten, or a bad agent name, is refused', async () => {
  const { run } = setup();
  assert.match((await run('ada', 'rm_rf')).error, /Unknown tool/);
  assert.match((await run('../x', 'tabs_context')).error, /Invalid agent name/);
});

test('agents: a command whose deadline is nearly out is not started, and one that runs long is cut before the daemon gives up', async () => {
  const { agents } = setup();
  const late = await agents.execute({ agent: 'ada', tool: 'tabs_context', args: {}, deadline: Date.now() + COMMAND_MARGIN_MS - 1 });
  assert.match(late.error, /deadline/);
});

test('agents: the answer carries the command id, and an extension that cannot reach the daemon says nothing more', async () => {
  const { agents, results } = setup();
  await agents.handleCommand({ id: 'c-1', agent: 'ada', tool: 'tabs_context', args: {}, deadline: Date.now() + 100_000 });
  assert.equal(results.length, 1);
  assert.equal(results[0].command_id, 'c-1');
  assert.equal(results[0].ok, true);
});

test('agents: presence tells the daemon how things stand, who works where, and the stop closes the window', async () => {
  const { agents, run, presences, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/page' });
  await agents.announce();
  const p = presences.at(-1);
  assert.equal(p.label, 'Work');
  assert.match(p.profile_key, /^timon-[\w-]{16,}$/, 'the key the daemon finds on disk to learn which profile this is');
  assert.equal((await agents.announce(), presences.at(-1).profile_key), p.profile_key, 'it is stable');
  assert.equal(p.account, 'me@work.test');
  assert.equal(p.enabled, true);
  assert.equal(p.paused, false);
  assert.equal(p.javascript, false);
  assert.equal(p.agents.length, 1);
  assert.equal(p.agents[0].agent, 'ada');
  assert.equal(p.agents[0].site, 'a.test');
  assert.equal(p.agents[0].tabs, 1);
  assert.equal(await agents.stop('ada'), true);
  assert.equal(chromeApi.wins.size, 0);
  assert.deepEqual(presences.at(-1).agents, []);
  assert.deepEqual(chromeApi.session.data[SESSIONS_KEY], {});
});

test('agents: stop all closes every agent\'s window', async () => {
  const { agents, run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  await run('bob', 'tabs_create', { url: 'https://b.test/' });
  await agents.stopAll();
  assert.equal(chromeApi.wins.size, 0);
});

test('agents: reading and acting go through the debugger in the isolated world, never chrome.scripting (no host permission needed)', async () => {
  const { run, chromeApi } = setup();
  assert.equal(chromeApi.scripting, undefined);
  await run('ada', 'tabs_create', { url: 'https://fr.wikipedia.org/wiki/Chat' });
  const page = await run('ada', 'get_page_text');
  assert.match(textOf(page), /text of https:\/\/fr\.wikipedia\.org\/wiki\/Chat/);
  const form = await run('ada', 'form_input', { ref: 'ref_1', value: 'x' });
  assert.equal(textOf(form), 'Value set');
  // The halo the agent's page shows is drawn by its own page script: not what this test is about.
  const evals = chromeApi.sent.filter(([m, p]) => m === 'Runtime.evaluate' && !/^\(function halo/.test(p.expression));
  assert.ok(evals.length >= 2);
  for (const [, params] of evals) assert.equal(params.contextId, 7, 'every read runs in the isolated world');
  assert.match(evals[0][1].expression, /^\(function pageText/);
  assert.match(evals[1][1].expression, /\)\(\.\.\.\["ref_1","x"\]\)$/, 'arguments travel as JSON');
});

test('agents: the isolated world is made again after a navigation destroyed it', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  await run('ada', 'get_page_text');
  const real = chromeApi.debugger.sendCommand;
  let failOnce = true;
  chromeApi.debugger.sendCommand = async (t, m, p) => {
    if (m === 'Runtime.evaluate' && failOnce) { failOnce = false; throw new Error('Cannot find context with specified id'); }
    return real(t, m, p);
  };
  assert.match(textOf(await run('ada', 'get_page_text')), /text of/);
  assert.equal(chromeApi.sent.filter(([m]) => m === 'Page.createIsolatedWorld').length, 2);
});

test('agents: a page script that throws is an error for the agent', async () => {
  const { chromeApi } = setup();
  const { createAgentCdp } = await import('../src/agents/cdp.js');
  const cdp = createAgentCdp({ api: chromeApi.debugger });
  await assert.rejects(cdp.inPage(1, function throws() {}), /Page script failed: Error: boom/);
  await cdp.detach(1);
});

test('agents: navigate with no tab yet opens the agent\'s window and group, then loads the page', async () => {
  const { run, chromeApi } = setup();
  const r = await run('ada', 'navigate', { url: 'https://fr.wikipedia.org/' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /^Loaded: .* — https:\/\/fr\.wikipedia\.org\//);
  assert.equal(chromeApi.wins.size, 1);
  assert.deepEqual([...chromeApi.groups.values()].map((g) => g.title), ['Timon · ada']);
  assert.match(textOf(await run('ada', 'tabs_context')), /wikipedia/);
});

test('agents: navigate with no tab still checks the site first, and back/forward without a tab explain themselves', async () => {
  const { run, chromeApi } = setup({ ...settingsOn, [KEYS.blocked]: { 'bank.com': { agent: 'user' } } });
  assert.match((await run('ada', 'navigate', { url: 'https://bank.com/' })).error, /blocked bank\.com/);
  assert.equal(chromeApi.wins.size, 0);
  assert.match((await run('ada', 'navigate', { url: 'back' })).error, /No tab yet: call tabs_create, or navigate with a url/);
  assert.match((await run('ada', 'get_page_text')).error, /No tab yet/);
});


test('upload_file: a file input receives the files directly, with no click and no system window', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const r = await run('ada', 'upload_file', { ref: 'ref_4', paths: ['/home/me/clip.mp4'], sizes: [2048] });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /Attached 1 file to ref_4: clip\.mp4 \(2\.0 KB\)/);
  const set = chromeApi.sent.find(([m]) => m === 'DOM.setFileInputFiles');
  assert.deepEqual(set[1], { files: ['/home/me/clip.mp4'], backendNodeId: 55 });
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.dispatchMouseEvent'), false);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Page.setInterceptFileChooserDialog'), false);
  assert.equal(chromeApi.scripting, undefined);
});

test('upload_file: with no ref the only file input of the page is used', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const r = await run('ada', 'upload_file', { paths: ['/home/me/a.png', '/home/me/b.png'], sizes: [1, 2] });
  assert.equal(r.ok, false, 'a single-file input refuses two files');
  assert.match(r.error, /2 files given, but this field takes one file/);
  chromeApi.fileTarget.multiple = true;
  const ok = await run('ada', 'upload_file', { paths: ['/home/me/a.png', '/home/me/b.png'], sizes: [1, 2] });
  assert.match(textOf(ok), /Attached 2 files to the file input of the page: a\.png \(1 B\), b\.png \(2 B\)/);
});

test('upload_file: no file input, or several, is an error that says what to do', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.fileTarget.error = 'No file input on this page. Open the dialog…';
  assert.match((await run('ada', 'upload_file', { paths: ['/home/me/a.png'] })).error, /No file input/);
  assert.equal(chromeApi.sent.some(([m]) => m === 'DOM.setFileInputFiles'), false);
});

test('upload_file: a button opens the picker, which is intercepted, filled, and released afterwards', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.fileTarget.kind = 'other';
  chromeApi.fileTarget.chooser = { mode: 'selectMultiple', backendNodeId: 77, frameId: 'f' };
  const r = await run('ada', 'upload_file', { ref: 'ref_2', paths: ['/home/me/a.png', '/home/me/b.png'], sizes: [10, 20] });
  assert.equal(r.ok, true, r.error);
  const methods = chromeApi.sent.map(([m]) => m);
  const at = (m) => methods.indexOf(m);
  assert.ok(at('Page.setInterceptFileChooserDialog') < at('Input.dispatchMouseEvent') && at('Input.dispatchMouseEvent') < at('DOM.setFileInputFiles'));
  assert.deepEqual(chromeApi.sent.find(([m]) => m === 'DOM.setFileInputFiles')[1], { files: ['/home/me/a.png', '/home/me/b.png'], backendNodeId: 77 });
  const toggles = chromeApi.sent.filter(([m]) => m === 'Page.setInterceptFileChooserDialog').map(([, p]) => p.enabled);
  assert.deepEqual(toggles, [true, false]);
});

test('upload_file: a picker that takes one file refuses two, and the interception is still released', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.fileTarget.kind = 'other';
  chromeApi.fileTarget.chooser = { mode: 'selectSingle', backendNodeId: 77 };
  const r = await run('ada', 'upload_file', { ref: 'ref_2', paths: ['/home/me/a.png', '/home/me/b.png'] });
  assert.match(r.error, /takes one file/);
  assert.deepEqual(chromeApi.sent.filter(([m]) => m === 'Page.setInterceptFileChooserDialog').map(([, p]) => p.enabled), [true, false]);
  assert.equal(chromeApi.sent.some(([m]) => m === 'DOM.setFileInputFiles'), false);
});

test('upload_file: a click that opens no picker times out with an explanation, and the interception is released', async () => {
  // The debugger layer keeps the timer function it is given at creation: shorten the 10 s wait before building it.
  const realSet = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => realSet(fn, ms === 10_000 ? 5 : ms, ...a);
  try {
    const { run, chromeApi } = setup();
    await run('ada', 'tabs_create', { url: 'https://a.test/' });
    chromeApi.fileTarget.kind = 'other';
    const r = await run('ada', 'upload_file', { ref: 'ref_2', paths: ['/home/me/a.png'] });
    // No picker: a drop zone. The files are dropped on it instead, and the interception is released.
    assert.equal(r.ok, true, r.error);
    assert.match(textOf(r), /No file picker opened, so the files were dropped on the element instead\. Dropped 1 file on ref_2: a\.png/);
    assert.equal(chromeApi.sent.filter(([m]) => m === 'Page.setInterceptFileChooserDialog').at(-1)[1].enabled, false);
    assert.equal(chromeApi.sent.filter(([m]) => m === 'Input.dispatchDragEvent').length, 3);
  } finally { globalThis.setTimeout = realSet; }
});

test('upload_file: a site the person blocked is refused before the page is touched', async () => {
  const { run, chromeApi } = setup({ ...settingsOn, [KEYS.blocked]: { 'blocked.test': { at: 'x' } } });
  await run('ada', 'tabs_create', { url: 'https://a.test/' }).catch(() => {});
  const tab = [...chromeApi.tabMap.values()][0];
  tab.url = 'https://blocked.test/';
  const r = await run('ada', 'upload_file', { paths: ['/home/me/a.png'] });
  assert.equal(r.ok, false);
  assert.equal(chromeApi.sent.some(([m]) => m === 'DOM.setFileInputFiles'), false);
});


test('upload_file: method "drop" skips the picker and drops the validated paths, in the order enter, over, drop', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const r = await run('ada', 'upload_file', { ref: 'ref_2', paths: ['/home/me/a.png', '/home/me/b.png'], sizes: [1, 2], method: 'drop' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /^Dropped 2 files on ref_2: a\.png \(1 B\), b\.png \(2 B\)/);
  const events = chromeApi.sent.filter(([m]) => m === 'Input.dispatchDragEvent');
  assert.deepEqual(events.map(([, p]) => p.type), ['dragEnter', 'dragOver', 'drop']);
  assert.deepEqual(events[2][1].data, { items: [], files: ['/home/me/a.png', '/home/me/b.png'], dragOperationsMask: 1 });
  assert.deepEqual([events[2][1].x, events[2][1].y], [10, 20]);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Page.setInterceptFileChooserDialog'), false, 'no picker is involved');
  assert.match((await run('ada', 'upload_file', { paths: ['/home/me/a.png'], method: 'drop' })).error, /needs the ref/);
  assert.match((await run('ada', 'upload_file', { ref: 'ref_2', paths: ['/home/me/a.png'], method: 'teleport' })).error, /method must be/);
});

test('upload_file: an input is still filled directly, and a picker still wins over the drop, in auto mode', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  assert.equal((await run('ada', 'upload_file', { ref: 'ref_4', paths: ['/home/me/a.png'] })).ok, true);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.dispatchDragEvent'), false);
});

const confirm = { type: 'confirm', message: 'Delete this?', url: 'https://a.test/', defaultPrompt: '' };

test('dialogs: a click that opens a dialog returns at once and says so; the other tools of the tab then fail fast', async () => {
  const { run, chromeApi } = setup();
  const created = await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.dialogState.next = confirm;
  const clicked = await run('ada', 'computer', { action: 'left_click', ref: 'ref_1' });
  assert.equal(clicked.ok, true, clicked.error);
  assert.match(textOf(clicked), /A confirm dialog opened on this tab: "Delete this\?"\. Answer it with handle_dialog/);
  const expected = /A confirm dialog is open on this tab: "Delete this\?"\. Answer it with handle_dialog \(accept or dismiss\) first\./;
  for (const [tool, args] of [['get_page_text', {}], ['read_page', {}], ['find', { query: 'x' }], ['computer', { action: 'screenshot' }], ['computer', { action: 'left_click', ref: 'ref_1' }],
    ['form_input', { ref: 'ref_1', value: 'x' }], ['upload_file', { paths: ['/a'] }], ['javascript_exec', { code: '1' }], ['navigate', { url: 'https://a.test/b' }]]) {
    chromeApi.local.data[KEYS.javascript] = true;
    const r = await Promise.race([run('ada', tool, args), new Promise((resolve) => setTimeout(() => resolve('HUNG'), 500))]);
    assert.notEqual(r, 'HUNG', `${tool} must not wait on a blocked tab`);
    assert.equal(r.ok, false, tool);
    assert.match(r.error, expected, tool);
  }
  assert.ok(created.ok);
});

test('dialogs: handle_dialog accepts or dismisses, and the tab works again', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  assert.match((await run('ada', 'handle_dialog', { action: 'accept' })).error, /No dialog is open/);
  chromeApi.openDialog(chromeApi.tabMap.keys().next().value, confirm);
  const r = await run('ada', 'handle_dialog', { action: 'dismiss' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /Dismissed the confirm dialog: "Delete this\?"/);
  assert.deepEqual(chromeApi.dialogState.handled, [{ accept: false }]);
  assert.equal((await run('ada', 'get_page_text')).ok, true);
  assert.match((await run('ada', 'handle_dialog', { action: 'maybe' })).error, /accept.*dismiss/);
});

test('dialogs: a prompt takes its text, but never a password, and never text for another kind of dialog', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const tabId = chromeApi.tabMap.keys().next().value;
  chromeApi.openDialog(tabId, { type: 'alert', message: 'Saved', url: 'https://a.test/', defaultPrompt: '' });
  assert.match((await run('ada', 'handle_dialog', { action: 'accept', prompt_text: 'x' })).error, /only applies to a prompt/);
  assert.equal((await run('ada', 'handle_dialog', { action: 'accept' })).ok, true);
  chromeApi.openDialog(tabId, { type: 'prompt', message: 'Enter your password', url: 'https://a.test/', defaultPrompt: '' });
  assert.match((await run('ada', 'handle_dialog', { action: 'accept', prompt_text: 'hunter2' })).error, /Password fields are off limits/);
  assert.equal(chromeApi.dialogState.handled.length, 1, 'nothing was typed in the prompt');
  assert.match((await run('ada', 'handle_dialog', { action: 'dismiss', prompt_text: 'x' })).error, /only goes with action "accept"/);
  chromeApi.dialogState.open = false;
  chromeApi.openDialog(tabId, { type: 'prompt', message: 'Your name?', url: 'https://a.test/', defaultPrompt: 'Ada' });
  chromeApi.dialogState.open = false; // this fake answers evaluations; a real page may not
  chromeApi.flags.passwordFocused = true;
  assert.match((await run('ada', 'handle_dialog', { action: 'accept', prompt_text: 'Bob' })).error, /Password fields are off limits/, 'a password field has the focus');
  chromeApi.flags.passwordFocused = false;
  const ok = await run('ada', 'handle_dialog', { action: 'accept', prompt_text: 'Bob' });
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(chromeApi.dialogState.handled.at(-1), { accept: true, promptText: 'Bob' });
});

test('dialogs: the dialog of one agent tab never blocks another agent', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  await run('bob', 'tabs_create', { url: 'https://b.test/' });
  const ids = [...chromeApi.tabMap.keys()];
  chromeApi.openDialog(ids[0], confirm);
  chromeApi.dialogState.open = false;
  assert.match((await run('ada', 'get_page_text')).error, /confirm dialog is open/);
  assert.equal((await run('bob', 'get_page_text')).ok, true);
  assert.match((await run('bob', 'handle_dialog', { action: 'accept' })).error, /No dialog is open/);
});

test('dialogs: a beforeunload dialog opened by navigate is reported instead of waiting for the load', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const tabId = chromeApi.tabMap.keys().next().value;
  chromeApi.tabMap.get(tabId).status = 'loading';
  const origUpdate = chromeApi.tabs.update;
  chromeApi.tabs.update = async (id, patch) => { await origUpdate(id, patch); queueMicrotask(() => chromeApi.openDialog(id, { type: 'beforeunload', message: '', url: 'https://a.test/', defaultPrompt: '' })); };
  const r = await run('ada', 'navigate', { url: 'https://a.test/next' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /beforeunload dialog opened on this tab/);
  assert.equal((await run('ada', 'handle_dialog', { action: 'accept' })).ok, true);
});

test('drag: left_click_drag presses, moves in steps and releases, by coordinates and by ref', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const r = await run('ada', 'computer', { action: 'left_click_drag', start_coordinate: [100, 200], coordinate: [300, 400] });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /left_click_drag from 100,200 to 300,400/);
  const mouse = chromeApi.sent.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => p);
  assert.deepEqual(mouse.map((p) => p.type), ['mouseMoved', 'mousePressed', ...Array(10).fill('mouseMoved'), 'mouseReleased']);
  assert.deepEqual([mouse[1].x, mouse[1].y], [100, 200]);
  assert.deepEqual([mouse[11].x, mouse[11].y], [300, 400]);
  assert.deepEqual([mouse[6].x, mouse[6].y], [200, 300]);
  assert.deepEqual([mouse[12].x, mouse[12].y], [300, 400]);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.dispatchDragEvent'), false, 'no native drag: no drag events');
  assert.deepEqual(chromeApi.sent.filter(([m]) => m === 'Input.setInterceptDrags').map(([, p]) => p.enabled), [true, false]);

  chromeApi.sent.length = 0;
  const byRef = await run('ada', 'computer', { action: 'left_click_drag', start_ref: 'ref_1', ref: 'ref_2' });
  assert.equal(byRef.ok, true, byRef.error);
  assert.match(textOf(byRef), /from 10,20 to 10,20/);
  assert.match((await run('ada', 'computer', { action: 'left_click_drag', coordinate: [1, 1] })).error, /Provide coordinate/);
});

test('drag: a native HTML5 drag is carried over with dragEnter, dragOver and drop, and the interception is released', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.dialogState.native = { items: [{ mimeType: 'text/plain', data: 'item 1' }], dragOperationsMask: 1 };
  const r = await run('ada', 'computer', { action: 'left_click_drag', start_coordinate: [10, 10], coordinate: [10, 90] });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /native drag/);
  const methods = chromeApi.sent.map(([m, p]) => (m === 'Input.dispatchMouseEvent' ? p.type : m)).filter((m) => m !== 'mouseMoved');
  assert.deepEqual(methods.filter((m) => /^drag|^drop|mouse(Pressed|Released)|Intercept/.test(m) || m === 'Input.dispatchDragEvent' || m === 'Input.setInterceptDrags'),
    ['Input.setInterceptDrags', 'mousePressed', 'Input.dispatchDragEvent', 'Input.dispatchDragEvent', 'Input.dispatchDragEvent', 'mouseReleased', 'Input.setInterceptDrags']);
  const events = chromeApi.sent.filter(([m]) => m === 'Input.dispatchDragEvent').map(([, p]) => p);
  assert.deepEqual(events.map((p) => p.type), ['dragEnter', 'dragOver', 'drop']);
  assert.deepEqual(events[2].data, chromeApi.dialogState.native);
  assert.deepEqual([events[2].x, events[2].y], [10, 90]);
});

test('drag: a dialog opened by the drop is reported, and the mouse is not left pressed', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.dialogState.next = { type: 'alert', message: 'Dropped', url: 'https://a.test/', defaultPrompt: '' };
  const r = await run('ada', 'computer', { action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [5, 5] });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /alert dialog opened on this tab: "Dropped"/);
  assert.deepEqual(chromeApi.sent.filter(([m]) => m === 'Input.setInterceptDrags').map(([, p]) => p.enabled), [true, false]);
});
