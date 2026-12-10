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
  const downloadCreated = listeners();
  const downloadChanged = listeners();
  const downloadItems = new Map();
  const downloadCalls = [];
  const downloadRemoved = [];
  const downloadScript = { redirectTo: null, endsAs: 'complete', error: 'NETWORK_FAILED', danger: 'safe' };
  const downloadItem = ({ url, referrer }) => {
    const id = 900 + downloadItems.size;
    return { id, url, finalUrl: downloadScript.redirectTo ?? url, referrer, startTime: new Date().toISOString(), state: 'in_progress', bytesReceived: 0, totalBytes: 2048, filename: '', danger: downloadScript.danger, paused: false, mime: 'application/pdf' };
  };
  const sent = [];
  const sentTo = []; // the target (tab, and session for a frame of another process) of each entry of `sent`
  const groups = new Map();
  // Iframes: `children` are in the page's own frame tree; `oopifs` live in a process (session) of their own and are reported by Target.attachedToTarget.
  // `data[frameId]` scripts what the page scripts return in a frame, `page` in the main frame; `owners`/`boxes` place the <iframe> elements.
  const frames = { children: [], oopifs: [], data: {}, owners: {}, boxes: {} };
  const page = {};
  const worldFrame = new Map();
  const frameNode = (c) => ({ frame: { id: c.id, parentId: c.parentId ?? 'f', url: c.url, securityOrigin: c.url ? new URL(c.url).origin : '' }, childFrames: (c.children ?? []).map(frameNode) });
  // dialogState.next: a dialog the page opens on the next click; dialogState.native: data of a native drag the page starts.
  const dialogState = { open: false, next: null, handled: [], native: null, dragged: false };
  // `sessionId`: the frame of another process the dialog opens in (absent: the page itself).
  const openDialog = (tabId, dialog, sessionId) => { dialogState.open = true; debuggerEvents.fire({ tabId, ...(sessionId ? { sessionId } : {}) }, 'Page.javascriptDialogOpening', dialog); };
  const api = {
    sent, sentTo, frames, page, debuggerEvents, wins, tabMap: tabs, groups, local, session, flags: { passwordFocused },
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
    // chrome.downloads: `items` is what the browser holds; `begin` is a download starting (the page, the person or another agent); `script` says how the next one proceeds.
    downloads: {
      onCreated: downloadCreated, onChanged: downloadChanged, items: downloadItems, calls: downloadCalls,
      download: async (options) => {
        downloadCalls.push(options);
        const item = downloadItem({ url: options.url, referrer: '' });
        downloadItems.set(item.id, item);
        downloadCreated.fire({ ...item });
        return item.id;
      },
      search: async ({ id }) => (downloadItems.has(id) ? [{ ...downloadItems.get(id) }] : []),
      cancel: async (id) => { Object.assign(downloadItems.get(id), { state: 'interrupted', error: 'USER_CANCELED' }); },
      removeFile: async (id) => { downloadRemoved.push(id); },
      erase: async ({ id }) => { downloadItems.delete(id); },
    },
    // No `scripting` here on purpose: the agents must not need it (it needs a host permission for the site).
    debugger: {
      onDetach: listeners(), onEvent: debuggerEvents,
      attach: async () => {}, detach: async () => {},
      sendCommand: async (target, method, params) => {
        sent.push([method, params]);
        sentTo.push(target);
        // A dialog of the page blocks its thread: evaluations never answer, and an input command returns only once it is answered.
        if (dialogState.open && method === 'Runtime.evaluate') return new Promise(() => {});
        if (dialogState.open && (method.startsWith('Input.dispatch') || method === 'Input.insertText')) return new Promise(() => {});
        if (method === 'Page.handleJavaScriptDialog') {
          dialogState.handled.push(params);
          dialogState.open = false;
          debuggerEvents.fire({ tabId: target.tabId, ...(target.sessionId ? { sessionId: target.sessionId } : {}) }, 'Page.javascriptDialogClosed', { result: params.accept });
          return {};
        }
        if (method === 'Page.getFrameTree') {
          if (target.sessionId) {
            const o = frames.oopifs.find((x) => x.sessionId === target.sessionId);
            if (!o) throw new Error('No session with given id');
            return { frameTree: frameNode(o) };
          }
          return { frameTree: { frame: { id: 'f' }, childFrames: frames.children.map(frameNode) } };
        }
        if (method === 'Page.createIsolatedWorld') {
          const id = params.frameId === 'f' ? 7 : 1000 + worldFrame.size;
          worldFrame.set(id, params.frameId);
          return { executionContextId: id };
        }
        if (method === 'DOM.getFrameOwner') return { backendNodeId: frames.owners[params.frameId] };
        if (method === 'DOM.getBoxModel') return { model: { content: frames.boxes[params.backendNodeId] } };
        if (method === 'Runtime.evaluate') {
          const fn = /^\(function (\w+)/.exec(params.expression)?.[1];
          const tab = tabs.get(target.tabId);
          const frameId = worldFrame.get(params.contextId) ?? 'f';
          const scripted = (frameId === 'f' ? page : frames.data[frameId])?.[fn];
          if (scripted !== undefined) {
            const args = JSON.parse(/\)\(\.\.\.(\[.*\])\)$/s.exec(params.expression)?.[1] ?? '[]');
            return { result: { value: typeof scripted === 'function' ? scripted(...args) : scripted } };
          }
          if (frameId !== 'f' && fn === 'isPasswordFocused') return { result: { value: false } };
          if (frameId !== 'f' && fn === 'pageText') return { result: { value: { title: '', url: '', text: '', total: 0 } } };
          if (frameId !== 'f' && fn === 'snapshot') return { result: { value: { lines: [], truncated: false } } };
          if (fn === 'snapshot') return { result: { value: { title: tab.title, url: tab.url, viewport: '800x600', scroll: '0,0', lines: [], truncated: false } } };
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
  api.downloadRemoved = downloadRemoved;
  api.downloadScript = downloadScript;
  /** A download the browser starts on its own (a click on a page, the person): it is reported to the extension, which must decide whose it is. */
  api.beginDownload = async (url, referrer = '') => {
    const item = downloadItem({ url, referrer });
    downloadItems.set(item.id, item);
    downloadCreated.fire({ ...item });
    await new Promise((r) => setTimeout(r, 5));
    return item.id;
  };
  /** The browser moves a download on, and says so. */
  api.moveDownload = async (id, patch) => {
    const before = { ...downloadItems.get(id) };
    Object.assign(downloadItems.get(id), patch);
    const delta = { id };
    for (const [k, v] of Object.entries(patch)) delta[k] = { previous: before[k], current: v };
    downloadChanged.fire(delta);
    await new Promise((r) => setTimeout(r, 5));
  };
  api.fileTarget = fileTarget;
  api.dialogState = dialogState;
  api.openDialog = openDialog;
  return api;
}

const settingsOn = { [KEYS.enabled]: true, [KEYS.label]: 'Work', [KEYS.account]: 'me@work.test' };
function setup(settings = settingsOn, flags = {}, extra = {}) {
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
    ...extra,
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
    ['form_input', { ref: 'ref_1', value: 'x' }], ['upload_file', { paths: ['/a'] }], ['wait_for', { text: 'x' }], ['javascript_exec', { code: '1' }], ['navigate', { url: 'https://a.test/b' }]]) {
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

// ── iframes: read, act and wait, in the page's own process and in another one ──

/** A page with a same-site iframe (f1), a cross-site one that lives in its own process (f2, session S1) and a frame inside that (f3). */
async function pageWithFrames(opts = {}) {
  const t = setup(opts.settings ?? settingsOn, opts.flags ?? {}, opts.extra ?? {});
  await t.run('ada', 'tabs_create', { url: 'https://a.test/' });
  const tabId = [...t.chromeApi.tabMap.keys()][0];
  const f = t.chromeApi.frames;
  f.children = [{ id: 'same', url: 'https://a.test/inner' }];
  f.oopifs = [{ id: 'pay', sessionId: 'S1', url: 'https://pay.example/form', children: [{ id: 'deep', parentId: 'pay', url: 'https://pay.example/deep' }] }];
  t.chromeApi.debuggerEvents.fire({ tabId }, 'Target.attachedToTarget', { sessionId: 'S1', targetInfo: { type: 'iframe', targetId: 'pay' } });
  f.data.same = {
    snapshot: (_filter, _max, query) => ({ lines: ['textbox "Name" [ref_1]', 'button "Go" [ref_2]'].filter((l) => !query || l.toLowerCase().includes(query)), truncated: false }),
    pageText: { title: '', url: '', text: 'Inner text', total: 10 },
  };
  f.data.pay = {
    snapshot: (_filter, _max, query) => ({ lines: ['textbox "Card number" [ref_1]', 'button "Pay now" [ref_2]'].filter((l) => !query || l.toLowerCase().includes(query)), truncated: false }),
    pageText: { title: '', url: '', text: 'Pay securely', total: 12 },
  };
  t.chromeApi.page.snapshot = (_filter, _max, query) => ({ title: 'Shop', url: 'https://a.test/', viewport: '800x600', scroll: '0,0', lines: ['button "Checkout" [ref_1]'].filter((l) => !query || l.toLowerCase().includes(query)), truncated: false });
  t.chromeApi.page.pageText = { title: 'Shop', url: 'https://a.test/', text: 'Shop page', total: 9 };
  return { ...t, tabId };
}
const evalsIn = (chromeApi, sessionId) => chromeApi.sent.filter(([m], i) => m === 'Runtime.evaluate' && (chromeApi.sentTo[i].sessionId ?? null) === sessionId);

test('frames: a window behind the person\'s own gets focus emulation, so its input is not held back, and frames of other sites are attached to', async () => {
  const { run, chromeApi, tabId } = await pageWithFrames();
  await run('ada', 'get_page_text');
  const focus = chromeApi.sent.filter(([m]) => m === 'Emulation.setFocusEmulationEnabled');
  assert.deepEqual(focus.map(([, p]) => p), [{ enabled: true }], 'once per attach');
  const attach = chromeApi.sent.map((e, i) => [e, chromeApi.sentTo[i]]).filter(([[m]]) => m === 'Target.setAutoAttach');
  assert.equal(attach[0][0][1].flatten, true);
  assert.equal(attach[0][1].sessionId, undefined, 'the page itself first');
  assert.ok(attach.some(([, target]) => target.sessionId === 'S1' && target.tabId === tabId), 'frames inside a frame of another process are attached to in turn');
});

test('frames: read_page, get_page_text and find include the iframes, named by their origin, with refs that say which frame they belong to', async () => {
  const { run } = await pageWithFrames();
  const outline = textOf(await run('ada', 'read_page'));
  assert.match(outline, /button "Checkout" \[ref_1\]/);
  assert.match(outline, /\[frame: https:\/\/a\.test\]\ntextbox "Name" \[ref_f1_1\]\nbutton "Go" \[ref_f1_2\]/);
  assert.match(outline, /\[frame: https:\/\/pay\.example\]\ntextbox "Card number" \[ref_f2_1\]\nbutton "Pay now" \[ref_f2_2\]/);
  // The numbers stay the same from one reading to the next.
  assert.match(textOf(await run('ada', 'read_page')), /\[ref_f2_2\]/);

  const read = textOf(await run('ada', 'get_page_text'));
  assert.match(read, /Shop page/);
  assert.match(read, /\[frame: https:\/\/a\.test\]\nInner text/);
  assert.match(read, /\[frame: https:\/\/pay\.example\]\nPay securely/);

  const found = textOf(await run('ada', 'find', { query: 'pay' }));
  assert.match(found, /\[frame: https:\/\/pay\.example\]\nbutton "Pay now" \[ref_f2_2\]/);
  assert.doesNotMatch(found, /Checkout|\[frame: https:\/\/a\.test\]/, 'a frame with no match is not listed');
  assert.match(textOf(await run('ada', 'find', { query: 'nothing here' })), /No element matches "nothing here"/);
});

test('frames: an iframe of a site the person blocked stays unreadable, says so in one line, and is never touched', async () => {
  const { run, chromeApi } = await pageWithFrames({ settings: { ...settingsOn, [KEYS.blocked]: { 'pay.example': { agent: 'user' } } } });
  for (const [tool, args] of [['read_page', {}], ['get_page_text', {}], ['find', { query: 'pay' }]]) {
    const out = textOf(await run('ada', tool, args));
    assert.match(out, /\[frame: https:\/\/pay\.example\] not readable: The user blocked pay\.example\. Do not retry\./, tool);
    assert.doesNotMatch(out, /Card number|Pay securely|Pay now/, tool);
    if (tool !== 'find') assert.match(out, /Inner|Name|Shop/, 'the rest of the page is still read');
    assert.equal(out.split('not readable').length - 1, 1, 'said once, though the frame inside it is of the same site');
  }
  assert.equal(evalsIn(chromeApi, 'S1').length, 0, 'no script ran in the blocked frame');
  // A ref of that frame is refused as the site would be.
  const click = await run('ada', 'computer', { action: 'left_click', ref: 'ref_f2_2' });
  assert.match(click.error, /blocked pay\.example/);
  assert.equal((await run('ada', 'form_input', { ref: 'ref_f2_1', value: '4242' })).ok, false);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.dispatchMouseEvent'), false);
  assert.equal(evalsIn(chromeApi, 'S1').length, 0);
});

test('frames: with "ask before each new site", an iframe is a site of its own that the person approves or refuses like any other', async () => {
  const asked = [];
  const ask = async ({ site }) => { asked.push(site); return site === 'pay.example' ? 'deny' : 'always'; };
  const { run, chromeApi } = await pageWithFrames({ settings: { ...settingsOn, [KEYS.ask]: true }, extra: { ask } });
  const out = textOf(await run('ada', 'read_page'));
  assert.deepEqual(asked.filter((s) => s !== 'a.test'), ['pay.example'], 'asked once for the site of the frames, not once per frame');
  assert.match(out, /\[frame: https:\/\/pay\.example\] not readable: Access to pay\.example was not granted/);
  assert.match(out, /\[frame: https:\/\/a\.test\]\ntextbox "Name"/, 'the site already approved is read');
  assert.ok(chromeApi.local.data[KEYS.blocked]['pay.example'], 'a refusal is remembered as for a page');
});

test('frames: a click, a hover and a drag by ref inside an iframe land where the element is on the page (frame corner + point)', async () => {
  const { run, chromeApi } = await pageWithFrames();
  await run('ada', 'read_page'); // numbers the frames
  const f = chromeApi.frames;
  f.owners = { same: 301, pay: 302, deep: 303 };
  f.boxes = { 301: [100, 50, 400, 50, 400, 150, 100, 150], 302: [10, 300, 310, 300, 310, 420, 10, 420], 303: [40, 60, 140, 60, 140, 120, 40, 120] };
  f.data.same.refCenter = { x: 5, y: 6 };
  f.data.pay.refCenter = { x: 20, y: 30 };
  const mouse = () => chromeApi.sent.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => p);

  let r = await run('ada', 'computer', { action: 'left_click', ref: 'ref_f1_1' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /left_click at 105,56/);
  assert.deepEqual(mouse().map((p) => [p.type, p.x, p.y]), [['mouseMoved', 105, 56], ['mousePressed', 105, 56], ['mouseReleased', 105, 56]]);

  // A frame of another process: its corner is measured by the page that holds it, and the point is in the frame's own viewport.
  chromeApi.sent.length = 0; chromeApi.sentTo.length = 0;
  r = await run('ada', 'computer', { action: 'hover', ref: 'ref_f2_1' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(mouse().map((p) => [p.x, p.y]), [[30, 330]]);
  const owner = chromeApi.sent.findIndex(([m]) => m === 'DOM.getFrameOwner');
  assert.equal(chromeApi.sentTo[owner].sessionId, undefined, 'the page that holds the frame measures it');
  assert.deepEqual(chromeApi.sent[owner][1], { frameId: 'pay' });
  const scripts = evalsIn(chromeApi, 'S1');
  assert.equal(scripts.length, 1, 'the point inside the frame is read in the frame\'s own process');

  // A frame inside it: measured in its parent's viewport (the process root), which is placed in the page.
  f.data.deep = { refCenter: { x: 1, y: 2 } };
  await run('ada', 'read_page'); // numbers the frame inside the frame
  const deepRef = 'ref_f3_9';
  chromeApi.sent.length = 0; chromeApi.sentTo.length = 0;
  r = await run('ada', 'computer', { action: 'left_click', ref: deepRef });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(mouse().map((p) => [p.x, p.y]), [[51, 362], [51, 362], [51, 362]]);
  const owners = chromeApi.sent.map((e, i) => [e, chromeApi.sentTo[i]]).filter(([[m]]) => m === 'DOM.getFrameOwner');
  assert.deepEqual(owners.map(([[, p], target]) => [p.frameId, target.sessionId ?? null]), [['deep', 'S1'], ['pay', null]]);

  // Drag from one frame to another, then a scroll to a ref: the same conversion.
  chromeApi.sent.length = 0;
  r = await run('ada', 'computer', { action: 'left_click_drag', start_ref: 'ref_f1_1', ref: 'ref_f2_1' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /left_click_drag from 105,56 to 30,330/);
  assert.equal((await run('ada', 'computer', { action: 'scroll_to', ref: 'ref_f2_1' })).ok, true);
});

test('frames: a ref of a frame nobody listed, or one that left the page, is an error that says to read the page again', async () => {
  const { run, chromeApi } = await pageWithFrames();
  assert.match((await run('ada', 'computer', { action: 'left_click', ref: 'ref_f1_1' })).error, /Frame f1 is unknown: read the page again/);
  await run('ada', 'read_page');
  chromeApi.frames.children = []; // the iframe was removed
  assert.match((await run('ada', 'form_input', { ref: 'ref_f1_1', value: 'x' })).error, /Frame f1 is not on the page any more/);
  assert.equal((await run('ada', 'computer', { action: 'left_click', ref: 'ref_1' })).ok, true, 'a ref of the page itself is as before');
});

test('frames: the password rule holds in iframes: not typed into, not set, not keyed', async () => {
  const { run, chromeApi } = await pageWithFrames();
  await run('ada', 'read_page');
  chromeApi.frames.data.pay.isPasswordFocused = true; // the card number field of the payment frame has the focus
  const typed = await run('ada', 'computer', { action: 'type', text: '4242424242424242' });
  assert.match(typed.error, /Password fields are off limits/);
  assert.match((await run('ada', 'computer', { action: 'key', text: '4' })).error, /Password fields are off limits/);
  assert.equal(chromeApi.sent.some(([m]) => m === 'Input.insertText' || m === 'Input.dispatchKeyEvent'), false);
  chromeApi.frames.data.pay.isPasswordFocused = false;
  assert.equal((await run('ada', 'computer', { action: 'type', text: 'Ada' })).ok, true);

  chromeApi.frames.data.pay.setValue = { error: 'Password fields are off limits: ask the user to type the password themselves.' };
  const set = await run('ada', 'form_input', { ref: 'ref_f2_1', value: 'hunter2' });
  assert.match(set.error, /Password fields are off limits/);
  const ran = evalsIn(chromeApi, 'S1').filter(([, p]) => /^\(function setValue/.test(p.expression));
  assert.equal(ran.length, 1, 'set in the frame, never in the page');
  assert.match(ran[0][1].expression, /\)\(\.\.\.\["ref_1","hunter2"\]\)$/, 'the frame\'s own ref, not ref_f2_1');
  chromeApi.frames.data.pay.setValue = { ok: 'Value set' };
  assert.equal(textOf(await run('ada', 'form_input', { ref: 'ref_f2_1', value: '4242' })), 'Value set');
  chromeApi.frames.data.same.setValue = { ok: 'Value set' };
  assert.equal((await run('ada', 'form_input', { ref: 'ref_f1_1', value: 'Ada' })).ok, true);
});

test('frames: upload_file attaches to an input inside an iframe through the session of that frame', async () => {
  const { run, chromeApi } = await pageWithFrames();
  await run('ada', 'read_page');
  const r = await run('ada', 'upload_file', { ref: 'ref_f2_1', paths: ['/home/me/id.png'], sizes: [10] });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /Attached 1 file to ref_f2_1: id\.png/);
  const i = chromeApi.sent.findIndex(([m]) => m === 'DOM.setFileInputFiles');
  assert.deepEqual(chromeApi.sent[i][1], { files: ['/home/me/id.png'], backendNodeId: 55 });
  assert.equal(chromeApi.sentTo[i].sessionId, 'S1', 'a node id means something only to the session it came from');
  assert.equal(chromeApi.sent.map((e, k) => [e, chromeApi.sentTo[k]]).find(([[m]]) => m === 'DOM.describeNode')[1].sessionId, 'S1');
});

test('frames: upload_file through a button of an iframe intercepts the picker in that frame, and fills the input the picker names', async () => {
  const { run, chromeApi } = await pageWithFrames();
  await run('ada', 'read_page');
  chromeApi.frames.owners = { pay: 302 };
  chromeApi.frames.boxes = { 302: [10, 300, 310, 300, 310, 420, 10, 420] };
  chromeApi.frames.data.pay.refCenter = { x: 20, y: 30 };
  chromeApi.fileTarget.kind = 'button';
  chromeApi.fileTarget.chooser = { mode: 'selectOne', backendNodeId: 77 };
  const r = await run('ada', 'upload_file', { ref: 'ref_f2_2', paths: ['/home/me/id.png'], sizes: [10] });
  assert.equal(r.ok, true, r.error);
  const sends = chromeApi.sent.map((e, i) => [e, chromeApi.sentTo[i]]);
  const toggles = sends.filter(([[m]]) => m === 'Page.setInterceptFileChooserDialog');
  assert.deepEqual(toggles.map(([[, p], t]) => [p.enabled, t.sessionId]), [[true, 'S1'], [false, 'S1']]);
  assert.deepEqual(chromeApi.sent.find(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed')[1].x, 30);
  assert.equal(sends.find(([[m]]) => m === 'DOM.setFileInputFiles')[1].sessionId ?? null, null, 'the chooser said which session it came from: here, the page\'s');
});

// ── wait_for ──

/** A clock the waiting moves by itself: sleeping advances it, so a minute-long wait takes no time. */
function fakeClock() {
  let t = Date.now();
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test('wait_for: a text already there is found at once, with the time it took', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.page.waitProbe = (spec) => ({ text: spec.text === 'Order confirmed' });
  const r = await run('ada', 'wait_for', { text: 'Order confirmed' });
  assert.equal(r.ok, true, r.error);
  assert.equal(textOf(r), 'Found: the text "Order confirmed" is visible after 0.0 s.');
});

test('wait_for: it checks again every quarter of a second until the text shows, with no fixed pause for the agent to loop on', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  let calls = 0;
  chromeApi.page.waitProbe = () => ({ text: ++calls >= 5 });
  const r = await run('ada', 'wait_for', { text: 'Done', timeout_s: 30 });
  assert.match(textOf(r), /^Found: the text "Done" is visible after 1\.0 s\.$/);
  assert.equal(calls, 5);
});

test('wait_for: past the delay it answers (not an error) with the time waited, and the delay is capped at 60 s', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.page.waitProbe = () => ({ text: false, selector: false });
  const r = await run('ada', 'wait_for', { text: 'Never', timeout_s: 2 });
  assert.equal(r.ok, true);
  assert.equal(textOf(r), 'Timed out after 2.0 s: the text "Never" is still not visible.');
  const capped = await run('ada', 'wait_for', { selector: '#spinner', timeout_s: 500 });
  assert.equal(textOf(capped), 'Timed out after 60.0 s: the selector #spinner is still not visible.');
  const once = await run('ada', 'wait_for', { text: 'x', timeout_s: 0 });
  assert.match(textOf(once), /^Timed out after 0\.0 s/);
});

test('wait_for: state "hidden" waits for the element or text to go', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  let calls = 0;
  chromeApi.page.waitProbe = () => ({ selector: ++calls < 3 });
  const r = await run('ada', 'wait_for', { selector: '.spinner', state: 'hidden', timeout_s: 10 });
  assert.match(textOf(r), /^Gone: the selector \.spinner is no longer visible after 0\.5 s\.$/);
  chromeApi.page.waitProbe = () => ({ selector: true });
  assert.match(textOf(await run('ada', 'wait_for', { selector: '.spinner', state: 'hidden', timeout_s: 1 })), /Timed out after 1\.0 s: the selector \.spinner is still visible\./);
});

test('wait_for: the text or element may be in an iframe, a blocked one does not count, and several conditions must all hold', async () => {
  const { run, chromeApi } = await pageWithFrames({ extra: fakeClock() });
  chromeApi.page.waitProbe = () => ({ text: false });
  chromeApi.frames.data.pay.waitProbe = (spec) => ({ text: spec.text === 'Payment accepted' });
  assert.match(textOf(await run('ada', 'wait_for', { text: 'Payment accepted' })), /^Found: the text "Payment accepted" is visible/);

  chromeApi.page.waitProbe = (spec) => ({ text: false, selector: spec.selector === '#ok' });
  assert.match(textOf(await run('ada', 'wait_for', { text: 'Payment accepted', selector: '#missing', timeout_s: 1 })), /^Timed out after 1\.0 s: the text "Payment accepted" and the selector #missing is still not visible/);
  assert.match(textOf(await run('ada', 'wait_for', { text: 'Payment accepted', selector: '#ok' })), /^Found: the text "Payment accepted" and the selector #ok is visible/);

  const blocked = await pageWithFrames({ extra: fakeClock(), settings: { ...settingsOn, [KEYS.blocked]: { 'pay.example': { agent: 'user' } } } });
  blocked.chromeApi.page.waitProbe = () => ({ text: false });
  blocked.chromeApi.frames.data.pay.waitProbe = () => ({ text: true });
  assert.match(textOf(await blocked.run('ada', 'wait_for', { text: 'Payment accepted', timeout_s: 1 })), /^Timed out/);
  assert.equal(evalsIn(blocked.chromeApi, 'S1').length, 0, 'nothing ran in the blocked frame');
});

test('wait_for: a ref (of the page or of an iframe) is waited for like any element; an unknown ref is an error, not a wait', async () => {
  const { run, chromeApi } = await pageWithFrames({ extra: fakeClock() });
  await run('ada', 'read_page');
  chromeApi.page.waitProbe = (spec) => ({ ref: spec.ref === 'ref_1', refKnown: true });
  assert.match(textOf(await run('ada', 'wait_for', { ref: 'ref_1' })), /^Found: ref_1 is visible/);
  chromeApi.frames.data.pay.waitProbe = (spec) => ({ ref: spec.ref === 'ref_2', refKnown: true });
  assert.match(textOf(await run('ada', 'wait_for', { ref: 'ref_f2_2' })), /^Found: ref_f2_2 is visible/);
  chromeApi.page.waitProbe = () => ({ ref: false, refKnown: false });
  assert.match((await run('ada', 'wait_for', { ref: 'ref_99' })).error, /Reference ref_99 not found/);
  // Gone is not an error even when the element is no longer known: that is what gone means.
  assert.match(textOf(await run('ada', 'wait_for', { ref: 'ref_99', state: 'hidden' })), /^Gone: ref_99/);
  assert.match((await run('ada', 'wait_for', { ref: 'ref_f9_1' })).error, /Frame f9 is unknown/);
});

test('wait_for: bad arguments are refused before anything is looked at', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  chromeApi.sent.length = 0;
  assert.match((await run('ada', 'wait_for', {})).error, /Give what to wait for/);
  assert.match((await run('ada', 'wait_for', { text: 'x', state: 'gone' })).error, /state must be/);
  chromeApi.page.waitProbe = () => ({ error: 'Invalid CSS selector: [' });
  const bad = await run('ada', 'wait_for', { selector: '[', timeout_s: 30 });
  assert.match(bad.error, /Invalid CSS selector/, 'a selector that cannot work is not waited on');
  assert.equal(chromeApi.sent.filter(([m, p]) => m === 'Runtime.evaluate' && /^\(function waitProbe/.test(p.expression)).length, 1);
});

test('wait_for: it fails at once when a dialog is open, and ends when one opens while it waits', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  const tabId = [...chromeApi.tabMap.keys()][0];
  let calls = 0;
  chromeApi.page.waitProbe = () => {
    if (++calls === 2) chromeApi.openDialog(tabId, { type: 'confirm', message: 'Really?', url: 'https://a.test/', defaultPrompt: '' });
    return { text: false };
  };
  const r = await Promise.race([run('ada', 'wait_for', { text: 'Never', timeout_s: 30 }), new Promise((resolve) => setTimeout(() => resolve('HUNG'), 1000))]);
  assert.notEqual(r, 'HUNG', 'a dialog blocks the page: the wait must not wait on it');
  assert.match(r.error, /A confirm dialog is open on this tab: "Really\?"\. Answer it with handle_dialog/);
  const again = await Promise.race([run('ada', 'wait_for', { text: 'x' }), new Promise((resolve) => setTimeout(() => resolve('HUNG'), 1000))]);
  assert.notEqual(again, 'HUNG');
  assert.match(again.error, /dialog is open on this tab/);
});

test('wait_for: another agent\'s tab, and a site the person blocked, are refused as for the other tools', async () => {
  const { run, chromeApi } = setup({ ...settingsOn, [KEYS.blocked]: { 'bank.com': { agent: 'user' } } }, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://ok.test/' });
  await run('bob', 'tabs_create', { url: 'https://b.test/' });
  const bobTab = [...chromeApi.tabMap.values()].find((t) => t.url === 'https://b.test/').id;
  assert.match((await run('ada', 'wait_for', { text: 'x', tabId: bobTab })).error, /does not belong to ada/);
  [...chromeApi.tabMap.values()][0].url = 'https://bank.com/';
  assert.match((await run('ada', 'wait_for', { text: 'x' })).error, /blocked bank\.com/);
});

// ── dialogs opened by a frame of another site (its own process, its own session) ──

test('dialogs: the page domain is switched on in the session of a frame of another site, as in the page itself', async () => {
  const { chromeApi, tabId } = await pageWithFrames();
  const enables = chromeApi.sent.map((e, i) => [e, chromeApi.sentTo[i]]).filter(([[m]]) => m === 'Page.enable').map(([, target]) => target.sessionId ?? null);
  assert.deepEqual(enables, [null, 'S1'], 'the page, then the frame that was attached to');
  chromeApi.debuggerEvents.fire({ tabId }, 'Target.attachedToTarget', { sessionId: 'S2', targetInfo: { type: 'iframe', targetId: 'deep' } });
  assert.ok(chromeApi.sentTo.some((t, i) => chromeApi.sent[i][0] === 'Page.enable' && t.sessionId === 'S2'), 'a frame inside a frame too');
});

test('dialogs: a dialog opened by a frame of another site blocks the tab, is reported, and is answered in that frame\'s session', async () => {
  const { run, chromeApi, tabId } = await pageWithFrames();
  chromeApi.openDialog(tabId, { type: 'confirm', message: 'Pay 10 EUR?', url: 'https://pay.example/form', defaultPrompt: '' }, 'S1');
  const blocked = await Promise.race([run('ada', 'get_page_text'), new Promise((resolve) => setTimeout(() => resolve('HUNG'), 500))]);
  assert.notEqual(blocked, 'HUNG');
  assert.match(blocked.error, /A confirm dialog is open on this tab: "Pay 10 EUR\?"/);
  const r = await run('ada', 'handle_dialog', { action: 'accept' });
  assert.equal(r.ok, true, r.error);
  const handled = chromeApi.sent.map((e, i) => [e, chromeApi.sentTo[i]]).find(([[m]]) => m === 'Page.handleJavaScriptDialog');
  assert.equal(handled[1].sessionId, 'S1', 'the answer goes to the frame that asked');
  assert.equal((await run('ada', 'get_page_text')).ok, true, 'the tab works again');
});

test('dialogs: a dialog of a frame ends wait_for, and the closing event of another session does not forget it', async () => {
  const { run, chromeApi, tabId } = await pageWithFrames({ extra: fakeClock() });
  let calls = 0;
  chromeApi.page.waitProbe = () => {
    if (++calls === 2) chromeApi.openDialog(tabId, { type: 'alert', message: 'From the frame', url: 'https://pay.example/form', defaultPrompt: '' }, 'S1');
    return { text: false };
  };
  const r = await Promise.race([run('ada', 'wait_for', { text: 'Never', timeout_s: 30 }), new Promise((resolve) => setTimeout(() => resolve('HUNG'), 1000))]);
  assert.notEqual(r, 'HUNG');
  assert.match(r.error, /A alert dialog is open on this tab: "From the frame"/);
  chromeApi.debuggerEvents.fire({ tabId }, 'Page.javascriptDialogClosed', { result: true }); // the page's own session: not the one that opened it
  assert.match((await run('ada', 'find', { query: 'x' })).error, /dialog is open/);
  chromeApi.debuggerEvents.fire({ tabId, sessionId: 'S1' }, 'Page.javascriptDialogClosed', { result: true });
  chromeApi.dialogState.open = false;
  assert.equal((await run('ada', 'find', { query: 'x' })).ok, true);
});

test('dialogs: a frame that goes away takes its dialog with it', async () => {
  const { run, chromeApi, tabId } = await pageWithFrames();
  chromeApi.openDialog(tabId, { type: 'alert', message: 'Bye', url: 'https://pay.example/form', defaultPrompt: '' }, 'S1');
  chromeApi.debuggerEvents.fire({ tabId }, 'Target.detachedFromTarget', { sessionId: 'S1' });
  chromeApi.dialogState.open = false; // the fake page's thread was blocked by the dialog: it is free with the frame gone
  assert.equal((await run('ada', 'find', { query: 'x' })).ok, true);
});

// ── feeds: get_page_text reads a list of posts, once the page has drawn it ──

test('get_page_text: max_items goes to the page script, and the posts it left out are said', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://x.test/search' });
  const asked = [];
  chromeApi.page.pageText = (limit, items) => { asked.push([limit, items]); return { title: 'Search', url: 'https://x.test/search', text: '[1] @a · 2026-11-15T10:00:00.000Z\nhello', total: 38, posts: 3, omitted: 2, pending: false }; };
  const r = await run('ada', 'get_page_text', { max_items: 1 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(asked, [[30000, 1]]);
  assert.match(textOf(r), /\[1\] @a · 2026-11-15T10:00:00\.000Z\nhello\n… 2 more posts not shown \(max_items is 1\)/);
  asked.length = 0;
  await run('ada', 'get_page_text', { max_items: 100000 });
  await run('ada', 'get_page_text', {});
  assert.deepEqual(asked, [[30000, 500], [30000, null]], 'capped at 500, and absent means all of them');
});

test('get_page_text: a feed that has not drawn its posts yet is read again until it has, but not for ever', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, fakeClock());
  await run('ada', 'tabs_create', { url: 'https://x.test/home' });
  let reads = 0;
  chromeApi.page.pageText = () => {
    reads += 1;
    return reads < 4 ? { title: 'Home', url: 'https://x.test/home', text: 'Home', total: 4, posts: 0, omitted: 0, pending: true }
      : { title: 'Home', url: 'https://x.test/home', text: '[1] first post', total: 14, posts: 2, omitted: 0, pending: false };
  };
  const r = await run('ada', 'get_page_text');
  assert.match(textOf(r), /\[1\] first post/);
  assert.equal(reads, 4);
  reads = -1000; // never drawn
  const clock = fakeClock();
  const stuck = setup(settingsOn, {}, { now: clock.now, sleep: async (ms) => { clock.sleep(ms); } });
  await stuck.run('ada', 'tabs_create', { url: 'https://x.test/home' });
  stuck.chromeApi.page.pageText = () => ({ title: 'Home', url: 'https://x.test/home', text: 'Home', total: 4, posts: 0, omitted: 0, pending: true });
  const empty = await stuck.run('ada', 'get_page_text');
  assert.match(textOf(empty), /still looked empty or unfinished after 5 s/);
});

test('get_page_text: a plain page is read once, with no waiting', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://a.test/' });
  await run('ada', 'get_page_text');
  assert.equal(chromeApi.sent.filter(([m, p]) => m === 'Runtime.evaluate' && /^\(function pageText/.test(p.expression)).length, 1);
});

// ── downloads: which ones are an agent's, and the two tools ──

/** A site where the agent is on a page, has just clicked, and the browser starts a download from it. */
async function shopWithDownload(agent = 'ada', extra = {}) {
  const t = setup(settingsOn, {}, extra);
  await t.run(agent, 'tabs_create', { url: 'https://shop.test/orders' });
  await t.run(agent, 'computer', { action: 'left_click', ref: 'ref_1' });
  return t;
}

test('downloads_list: a download a page of the agent starts after its click is the agent\'s, with its name, state, size and final path', async () => {
  const { run, chromeApi } = await shopWithDownload();
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started from your tabs/);
  const id = await chromeApi.beginDownload('https://shop.test/invoice.pdf?token=SECRET', 'https://shop.test/orders');
  let listed = textOf(await run('ada', 'downloads_list'));
  assert.match(listed, /1 download from your tabs in this session:\n- id \d+ · invoice\.pdf · in progress · 0 B of 2\.0 KB · started by the page on tab \d+ \(https:\/\/shop\.test\/invoice\.pdf\)/);
  assert.doesNotMatch(listed, /SECRET/, 'a signed link is not read back to the agent');
  await chromeApi.moveDownload(id, { filename: '/Users/me/Downloads/invoice.pdf', state: 'complete', bytesReceived: 2048 });
  listed = textOf(await run('ada', 'downloads_list'));
  assert.match(listed, /invoice\.pdf · complete · 2\.0 KB · \/Users\/me\/Downloads\/invoice\.pdf · started by the page/);
});

test('downloads_list: an interrupted download says why', async () => {
  const { run, chromeApi } = await shopWithDownload();
  const id = await chromeApi.beginDownload('https://shop.test/export.csv', 'https://shop.test/orders');
  await chromeApi.moveDownload(id, { state: 'interrupted', error: 'SERVER_FORBIDDEN' });
  assert.match(textOf(await run('ada', 'downloads_list')), /export\.csv · interrupted: SERVER_FORBIDDEN \(the server refused access \(sign in first\?\)\)/);
});

test('downloads_list: the person\'s downloads, and those of another site or of an agent that did nothing, are never listed', async () => {
  const { run, chromeApi } = await shopWithDownload();
  await chromeApi.beginDownload('https://elsewhere.test/song.mp3', 'https://elsewhere.test/'); // the person, on another site
  await run('bob', 'tabs_create', { url: 'https://shop.test/orders' }); // Bob is on the same site, but has done nothing but open it
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started/);
  assert.match(textOf(await run('bob', 'downloads_list')), /No download has started/);
});

test('downloads_list: a download that two agents could both have started belongs to neither; the closer match wins otherwise', async () => {
  const { run, chromeApi } = await shopWithDownload();
  await run('bob', 'tabs_create', { url: 'https://shop.test/orders' });
  await run('bob', 'computer', { action: 'left_click', ref: 'ref_1' });
  await chromeApi.beginDownload('https://shop.test/a.pdf', 'https://shop.test/orders');
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started/, 'same page, same referrer: not sure whose it is');
  assert.match(textOf(await run('bob', 'downloads_list')), /No download has started/);
  // Bob moves on to another page of the shop: a referrer that is Ada's page is Ada's.
  [...chromeApi.tabMap.values()].find((t) => t.windowId !== [...chromeApi.tabMap.values()][0].windowId).url = 'https://shop.test/cart';
  await run('bob', 'computer', { action: 'left_click', ref: 'ref_1' });
  await chromeApi.beginDownload('https://shop.test/b.pdf', 'https://shop.test/orders');
  assert.match(textOf(await run('ada', 'downloads_list')), /b\.pdf/);
  assert.doesNotMatch(textOf(await run('bob', 'downloads_list')), /b\.pdf/);
});

test('downloads_list: a download that starts long after the last action is not the agent\'s, and the other tools do not count as an action', async () => {
  let t = 1_000_000;
  const { run, chromeApi } = setup(settingsOn, {}, { now: () => t });
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  await run('ada', 'computer', { action: 'left_click', ref: 'ref_1' });
  t += 31_000;
  await run('ada', 'get_page_text'); // reading is not acting
  await run('ada', 'computer', { action: 'screenshot' }); // nor is a picture
  await chromeApi.beginDownload('https://shop.test/late.zip', 'https://shop.test/orders');
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started/);
});

test('downloads_list: tabId limits the list to one tab, and another agent\'s tab is refused', async () => {
  const { run, chromeApi } = await shopWithDownload();
  await chromeApi.beginDownload('https://shop.test/a.pdf', 'https://shop.test/orders');
  const adaTab = Number(textOf(await run('ada', 'tabs_context')).match(/tabId=(\d+)/)[1]);
  assert.match(textOf(await run('ada', 'downloads_list', { tabId: adaTab })), new RegExp(`from tab ${adaTab} in this session:\\n- id .* a\\.pdf`));
  await run('ada', 'tabs_create', { url: 'https://other.test/' });
  const other = Number(textOf(await run('ada', 'tabs_context')).match(/tabId=(\d+) .*other\.test/)[1]);
  assert.match(textOf(await run('ada', 'downloads_list', { tabId: other })), /No download has started from tab/);
  await run('bob', 'tabs_create', { url: 'https://b.test/' });
  const bobTab = Number(textOf(await run('bob', 'tabs_context')).match(/tabId=(\d+)/)[1]);
  assert.match((await run('ada', 'downloads_list', { tabId: bobTab })).error, /does not belong to ada/);
});

test('downloads_list: it survives the service worker sleeping, and ends with the agent\'s session', async () => {
  const { run, chromeApi, agents } = await shopWithDownload();
  await chromeApi.beginDownload('https://shop.test/a.pdf', 'https://shop.test/orders');
  assert.ok(JSON.stringify(chromeApi.session.data).includes('a.pdf'), 'kept in the session storage');
  await agents.stop('ada');
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started/, 'a new session starts with an empty list');
});

/** download_file ends the way the script says, one poll after it began. */
const finishing = (chromeApiRef, patch) => ({ sleep: async () => { const api = chromeApiRef(); const id = [...api.downloads.items.keys()].at(-1); if (id !== undefined && api.downloads.items.get(id).state === 'in_progress') await api.moveDownload(id, patch); } });

test('download_file: an address is downloaded without a dialog, waited for, and its final path is given', async () => {
  let api;
  const t = setup(settingsOn, {}, finishing(() => api, { state: 'complete', filename: '/Users/me/Downloads/report.pdf', bytesReceived: 2048 }));
  api = t.chromeApi;
  await t.run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  const r = await t.run('ada', 'download_file', { url: 'https://shop.test/files/report.pdf' });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /^Downloaded: id \d+ · report\.pdf · complete · 2\.0 KB · \/Users\/me\/Downloads\/report\.pdf · by download_file on tab \d+/);
  assert.deepEqual(api.downloads.calls, [{ url: 'https://shop.test/files/report.pdf', saveAs: false, conflictAction: 'uniquify' }]);
  assert.match(textOf(await t.run('ada', 'downloads_list')), /report\.pdf · complete/, 'and it is in the list');
});

test('download_file: a ref stands for the link it is in, and a relative address is read against the page', async () => {
  const { run, chromeApi } = setup(settingsOn, {}, { sleep: async () => { const id = [...chromeApi.downloads.items.keys()].at(-1); await chromeApi.moveDownload(id, { state: 'complete', filename: '/d/x' }); } });
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  chromeApi.page.refLink = (ref) => ({ href: ref === 'ref_4' ? 'https://cdn.shop.test/invoice-4.pdf' : '' });
  assert.equal((await run('ada', 'download_file', { ref: 'ref_4' })).ok, true);
  assert.equal((await run('ada', 'download_file', { url: '/export.csv' })).ok, true);
  assert.deepEqual(chromeApi.downloads.calls.map((c) => c.url), ['https://cdn.shop.test/invoice-4.pdf', 'https://shop.test/export.csv']);
  chromeApi.page.refLink = () => ({ error: 'Reference ref_9 not found: read the page again with read_page or find.' });
  assert.match((await run('ada', 'download_file', { ref: 'ref_9' })).error, /ref_9 not found/);
});

test('download_file: only http(s) from the agent, and nothing that only exists inside the page, nor both url and ref, nor neither', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  for (const [url, why] of [['blob:https://shop.test/3f2a', /blob: addresses are refused: they only exist inside the page/], ['data:text/plain;base64,aGk=', /data: addresses are refused/], ['file:///etc/passwd', /Only http\(s\) addresses can be downloaded, not file:/], ['ftp://x.test/a', /not ftp:/], ['http://[', /Invalid address/]]) {
    assert.match((await run('ada', 'download_file', { url })).error, why, url);
  }
  chromeApi.page.refLink = () => ({ href: 'blob:https://shop.test/zzz' });
  assert.match((await run('ada', 'download_file', { ref: 'ref_1' })).error, /blob: addresses are refused/, 'a link whose address is a blob too');
  assert.match((await run('ada', 'download_file', {})).error, /Give the url to download, or the ref/);
  assert.match((await run('ada', 'download_file', { url: 'https://a.test/x', ref: 'ref_1' })).error, /url or ref, not both/);
  assert.equal(chromeApi.downloads.calls.length, 0, 'nothing refused reached Chrome');
});

test('download_file: a site the person blocked is refused before anything is fetched, and so is a redirect to one', async () => {
  const { run, chromeApi } = setup({ ...settingsOn, [KEYS.blocked]: { 'bank.test': { agent: 'user' } } });
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  assert.match((await run('ada', 'download_file', { url: 'https://bank.test/statement.pdf' })).error, /blocked bank\.test/);
  assert.equal(chromeApi.downloads.calls.length, 0);
  chromeApi.downloadScript.redirectTo = 'https://bank.test/secret.pdf';
  const r = await run('ada', 'download_file', { url: 'https://shop.test/go' });
  assert.match(r.error, /blocked bank\.test/);
  assert.equal(chromeApi.downloads.items.size, 0, 'the file the redirect led to is cancelled, removed and forgotten');
  assert.equal(chromeApi.downloadRemoved.length, 1);
  assert.match(textOf(await run('ada', 'downloads_list')), /No download has started/);
});

test('download_file: a failure is an error with its reason, a slow download an answer that says it goes on, a flagged one that the person must confirm', async () => {
  let api;
  const t = setup(settingsOn, {}, finishing(() => api, { state: 'interrupted', error: 'NETWORK_FAILED' }));
  api = t.chromeApi;
  await t.run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  assert.match((await t.run('ada', 'download_file', { url: 'https://shop.test/a.zip' })).error, /The download failed: id \d+ · a\.zip · interrupted: NETWORK_FAILED \(the connection failed or dropped\)/);

  const clock = fakeClock();
  const slow = setup(settingsOn, {}, { now: clock.now, sleep: clock.sleep });
  await slow.run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  const r = await slow.run('ada', 'download_file', { url: 'https://shop.test/big.iso', timeout_s: 2 });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /^Still downloading after 2\.\d s: id \d+ · big\.iso · in progress · 0 B of 2\.0 KB .* It goes on in Chrome; read downloads_list later/);
  const capped = await slow.run('ada', 'download_file', { url: 'https://shop.test/huge.iso', timeout_s: 100000 });
  assert.match(textOf(capped), /after 90\.\d s/, 'the wait ends before the daemon gives up');

  slow.chromeApi.downloadScript.danger = 'file';
  const flagged = await slow.run('ada', 'download_file', { url: 'https://shop.test/run.exe' });
  assert.match(textOf(flagged), /^Not finished: .* waiting for the person to confirm in Chrome \(flagged: file\)/);
});

test('download_file: a download Chrome is slow to begin ends the wait with an answer, and is still the agent\'s when it begins', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  const real = chromeApi.downloads.download;
  let begin;
  chromeApi.downloads.download = (options) => new Promise((resolve) => { begin = () => resolve(real(options)); });
  const r = await run('ada', 'download_file', { url: 'https://shop.test/slow.zip', timeout_s: 0 });
  assert.equal(r.ok, true, r.error);
  assert.match(textOf(r), /^Not started after 0 s: Chrome has not begun the download .* read downloads_list later/);
  begin();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(textOf(await run('ada', 'downloads_list')), /slow\.zip · in progress .* by download_file/);
});

test('download_file: another agent\'s tab, and a dialog that blocks the tab, are refused as for the other tools', async () => {
  const { run, chromeApi } = setup();
  await run('ada', 'tabs_create', { url: 'https://shop.test/orders' });
  await run('bob', 'tabs_create', { url: 'https://b.test/' });
  const bobTab = [...chromeApi.tabMap.values()].find((t) => t.url === 'https://b.test/').id;
  assert.match((await run('ada', 'download_file', { url: 'https://shop.test/a.pdf', tabId: bobTab })).error, /does not belong to ada/);
  chromeApi.openDialog([...chromeApi.tabMap.keys()][0], confirm);
  assert.match((await run('ada', 'download_file', { url: 'https://shop.test/a.pdf' })).error, /dialog is open on this tab/);
});
