import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { waitUntil } from '../lib/test-wait';
import { BROWSER_LANE_COMMANDS, laneCommandInput, laneLabel, laneToFollow, sharedLaneSites } from '../lib/native-browser';

const LANE = `m-${'a'.repeat(32)}`;
const OTHER = `m-${'b'.repeat(32)}`;

test('only a lane command names the watched lane; the main lane is never named', () => {
  assert.deepEqual(laneCommandInput('screenshot', LANE, { clientId: 'c' }), { clientId: 'c', laneId: LANE });
  assert.deepEqual(laneCommandInput('screenshot', 'main', { clientId: 'c' }), { clientId: 'c' });
  for (const action of ['start', 'stop', 'listCredentials', 'fillCredential', 'recordStart', 'annotateStart', 'downloadDelete']) {
    assert.deepEqual(laneCommandInput(action, LANE, {}), {}, action);
  }
  // The stream follows the lane watched: a mission's tabs are live, like the user's own.
  for (const action of ['mediaStart', 'mediaOffer', 'mediaRead', 'mediaStop', 'mediaRenew']) {
    assert.deepEqual(laneCommandInput(action, LANE, {}), { laneId: LANE }, action);
  }
});

test('the panel\'s lane commands are the daemon\'s, word for word', () => {
  const source = readFileSync(new URL('../../../orchestrator/src/plugins-bundled/browser-embedded/native-routes.ts', import.meta.url), 'utf8');
  const literal = /const ownerLaneCommands = new Set\(\[([^\]]+)\]\)/.exec(source)?.[1];
  assert.ok(literal, 'ownerLaneCommands in native-routes.ts');
  assert.doesNotMatch(literal, /\.\.\./, 'every name written out, so that this comparison sees it');
  const daemon = [...literal.matchAll(/'([A-Za-z]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual([...BROWSER_LANE_COMMANDS].sort(), daemon);
});

test('a site open in two sets of tabs is named once, by host; a lane is named by its agent', () => {
  assert.deepEqual(sharedLaneSites([
    { id: 'main', tabCount: 2, origins: ['https://shop.example', 'https://mail.example'], agent: null },
    { id: LANE, tabCount: 1, origins: ['https://shop.example'], agent: 'scout' },
    { id: 'm-b', tabCount: 1, origins: ['https://news.example', 'https://news.example'], agent: null },
  ]), ['shop.example']);
  assert.deepEqual(sharedLaneSites(undefined), []);
  assert.equal(laneLabel({ id: 'main', tabCount: 1, origins: [], agent: null }), 'Your tabs');
  assert.equal(laneLabel({ id: LANE, tabCount: 1, origins: [], agent: 'scout' }), 'scout');
  assert.equal(laneLabel({ id: LANE, tabCount: 1, origins: [], agent: null }), 'An agent');
});

test('the panel follows the mission\'s lane once it is open, from the user\'s own tabs, unless the user turned away from it', () => {
  const open = [{ id: 'main' }, { id: LANE }];
  assert.equal(laneToFollow({ missionLane: LANE, lanes: open, lane: 'main', declined: null }), LANE);
  assert.equal(laneToFollow({ missionLane: LANE, lanes: [{ id: 'main' }], lane: 'main', declined: null }), null, 'not before the agent drives the browser');
  assert.equal(laneToFollow({ missionLane: null, lanes: open, lane: 'main', declined: null }), null, 'no mission on screen (or someone else\'s)');
  assert.equal(laneToFollow({ missionLane: LANE, lanes: open, lane: 'main', declined: LANE }), null, 'the user went back to their tabs');
  assert.equal(laneToFollow({ missionLane: LANE, lanes: open, lane: LANE, declined: null }), null, 'already there');
  assert.equal(laneToFollow({ missionLane: LANE, lanes: [...open, { id: OTHER }], lane: OTHER, declined: null }), null, 'the user chose another agent\'s tabs');
  assert.equal(laneToFollow({ missionLane: 'main', lanes: open, lane: 'main', declined: null }), null, 'shared lanes: nothing to follow');
});

type Lane = { id: string; tabCount: number; origins: string[]; agent: string | null };
type Panel = {
  commands: Record<string, unknown>[];
  resolved: string[];
  until: (condition: () => boolean, what: string, limitMs?: number) => Promise<void>;
  button: (label: string) => HTMLButtonElement | undefined;
  text: () => string;
  /** Opens or closes the agent's lane on the fake desktop. */
  setLaneOpen: (open: boolean) => void;
  setPointer: (pointer: { x: number; y: number } | null) => void;
  act: (callback: () => Promise<void> | void) => Promise<void>;
  /** The statuses of the agent's lane the panel asked for since `mark`. */
  laneStatusesSince: (mark: number) => Record<string, unknown>[];
};

/**
 * The real panel in jsdom, against a fake daemon: one profile, the user's tabs (`main`) and the
 * mission's lane `LANE`, open or not. `missionLane` is what the daemon's resolve names.
 */
async function withPanel(options: { missionLane?: string; laneOpen: boolean; mission?: string; laneHolder?: 'you'; inputRefusal?: string }, body: (panel: Panel) => Promise<void>): Promise<void> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?agent=orphan', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('ResizeObserver', class { constructor(private callback: () => void) {} observe() { this.callback(); } disconnect() {} });
  // jsdom plays no video: a MediaSource that accepts every format lets the panel ask for the stream.
  install('MediaSource', class { static isTypeSupported() { return true; } });
  dom.window.innerWidth = 390;
  dom.window.innerHeight = 1000;
  dom.window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as Window['matchMedia'];
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 200, left: 0, top: 200, width: 300, height: 600, right: 300, bottom: 800, toJSON() {} });
  // The chat on screen shows this mission (or none).
  const { BROWSER_PANEL_CONTEXT, BROWSER_PANEL_CONTEXT_QUERY } = await import('../lib/browser-panel-bus');
  const answerContext = () => dom.window.dispatchEvent(new dom.window.CustomEvent(BROWSER_PANEL_CONTEXT, { detail: options.mission ? { agent: 'orphan', missionId: options.mission } : null }));
  dom.window.addEventListener(BROWSER_PANEL_CONTEXT_QUERY, answerContext);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { PathnameContext, SearchParamsContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { WorkspaceLayoutProvider } = await import('./workspace-layout-provider');
  const { NativeBrowserView } = await import('./native-browser-panel');
  function Harness() {
    return React.createElement('div', { 'data-dock-mode': 'floating' }, React.createElement(NativeBrowserView, {
      agent: 'orphan', visible: true, available: true, capabilityError: null, retryCapability: () => {},
      display: 'auto', onDisplay: () => {}, placement: 0,
    }));
  }
  const original = globalThis.fetch;
  const commands: Record<string, unknown>[] = [];
  const resolved: string[] = [];
  const profile = { id: 'shared-profile', name: 'Shop', scope_kind: 'custom', scope_ref: null };
  let laneOpen = options.laneOpen;
  let pointer: { x: number; y: number } | null = null;
  const lanes = (): Lane[] => [
    { id: 'main', tabCount: 1, origins: ['https://shop.example'], agent: null },
    ...(laneOpen ? [{ id: LANE, tabCount: 1, origins: ['https://shop.example'], agent: 'scout' }] : []),
  ];
  const state = (laneId?: string) => laneId
    ? { profileId: profile.id, laneId, running: laneOpen, tabs: laneOpen ? [{ id: 'lane-tab', url: 'https://shop.example/cart', title: 'Cart' }] : [],
      activeTabId: laneOpen ? 'lane-tab' : null, width: 1366, height: 768, control: { holder: options.laneHolder ?? null, kind: options.laneHolder ? 'human' : null }, lanes: lanes(), agentPointer: laneOpen ? pointer : null }
    : { profileId: profile.id, running: true, tabs: [{ id: 'tab-1', url: 'https://shop.example/', title: 'Shop' }], activeTabId: 'tab-1',
      width: 300, height: 600, control: { holder: 'you', kind: 'human' }, lanes: lanes(), agentPointer: null };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: 'owner' } });
    if (url === '/api/ui/agents/orphan') return Response.json({ agent: { project: null } });
    if (url.startsWith('/api/ui/layout?')) return Response.json({ layout: { open: true, display: 'auto', width: 520 } });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [profile] });
    if (url.includes('/resolve?')) { resolved.push(url); return Response.json({ profile, ...(options.missionLane ? { lane: options.missionLane } : {}) }); }
    assert.ok(url.endsWith('/shared-profile/command'), `unexpected backend: ${url}`);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    commands.push(body);
    const laneId = typeof body.laneId === 'string' ? body.laneId : undefined;
    if (body.action === 'claimControl' || body.action === 'releaseControl') return Response.json({ result: { control: state(laneId).control } });
    if (body.action === 'screenshot') return Response.json({ result: { data: 'AAAA', mimeType: 'image/jpeg', width: 1366, height: 768 } });
    if (body.action === 'input' && options.inputRefusal) return Response.json({ error: 'The active tab changed', code: options.inputRefusal }, { status: 409 });
    // An older desktop: the stream refuses, and the panel goes on with captures.
    if (String(body.action).startsWith('media')) return Response.json({ error: 'no video here' }, { status: 503 });
    return Response.json({ result: state(laneId) });
  };
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string, limitMs?: number) => waitUntil(React.act, condition, what, limitMs);
  const button = (label: string) => Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === label || node.textContent?.startsWith(label));
  const text = () => document.getElementById('root')!.textContent ?? '';
  try {
    await React.act(async () => root.render(React.createElement(PathnameContext.Provider, { value: '/chat' }, React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('agent=orphan') }, React.createElement(WorkspaceLayoutProvider, { children: React.createElement(Harness) })))));
    await body({
      commands, resolved, until, button, text,
      setLaneOpen: (open) => { laneOpen = open; },
      setPointer: (next) => { pointer = next; },
      act: async (callback) => { await React.act(async () => { await callback(); }); },
      laneStatusesSince: (mark) => commands.slice(mark).filter((call) => call.action === 'status' && call.laneId === LANE),
    });
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = original;
    dom.window.removeEventListener(BROWSER_PANEL_CONTEXT_QUERY, answerContext);
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
    dom.window.close();
  }
}

const mainStatusesSince = (commands: Record<string, unknown>[], mark: number) => commands.slice(mark).filter((call) => call.action === 'status' && call.laneId === undefined).length;

test('the owner picks a mission\'s tabs from a picto in the address field, follows them live, by captures when the stream fails, and is brought back when they close', async () => {
  await withPanel({ laneOpen: true }, async ({ commands, until, button, text, setLaneOpen, act }) => {
    await until(() => !!button('Whose tabs to show'), 'the lane picto once the profile lists two sets of tabs');
    const picto = button('Whose tabs to show')!;
    assert.ok(picto.parentElement?.querySelector('input[aria-label="Web address"]'), 'the picto sits in the address field, not beside it');
    const notice = document.querySelector('[data-browser-chrome="lanes"]');
    assert.equal(notice?.textContent, 'shop.example is open in two sets of tabs', 'one short line');
    assert.match(notice?.getAttribute('title') ?? '', /share its sign-ins and saved data/, 'the explanation is the tooltip');
    // No mission on screen: the panel stays on the user's tabs until they choose.
    assert.ok(!document.querySelector('[data-browser-chrome="watching"]'));

    await act(() => picto.click());
    await until(() => !!document.querySelector('[role="dialog"][aria-label="Tabs on this profile"]'), 'the list of the profile\'s tabs');
    assert.match(text(), /Your tabs/);
    const mark = commands.length;
    await act(() => button('scout')!.click());
    await until(() => commands.slice(mark).some((call) => call.action === 'mediaStart' && call.laneId === LANE), 'the stream of the mission\'s tabs');
    await until(() => commands.slice(mark).some((call) => call.action === 'screenshot' && call.laneId === LANE), 'captures once the stream failed');
    assert.ok(button('Showing scout\'s tabs'), 'the picto says whose tabs are shown');
    assert.equal((document.querySelector('input[aria-label="Web address"]') as HTMLInputElement).value, 'https://shop.example/cart');
    const watched = commands.slice(mark);
    assert.ok(watched.some((call) => call.action === 'status' && call.laneId === LANE));
    assert.ok(!commands.some((call) => call.action === 'resize' && call.laneId !== undefined), 'the panel never resizes an agent\'s page');
    assert.ok(!commands.some((call) => call.action === 'presentation' && call.laneId !== undefined), 'nor takes its native view');
    const later = commands.length;
    await until(() => commands.slice(later).filter((call) => call.action === 'screenshot').length >= 2, 'captures to keep coming');
    assert.ok(!commands.slice(later).some((call) => call.action === 'resize' || call.action === 'mediaStart' || call.action === 'mediaOffer'), 'nothing else while watching');
    assert.ok(watched.every((call) => call.laneId === undefined || call.laneId === LANE));

    // The mission ended: its tabs are gone, and the panel shows the user's own again.
    setLaneOpen(false);
    await until(() => /The agent's tabs closed: back to yours\./.test(text()), 'the notice that the agent\'s tabs closed');
    const back = commands.length;
    await until(() => commands.slice(back).some((call) => call.action === 'status' && call.laneId === undefined), 'the panel to follow the main lane again');
    assert.equal(button('Whose tabs to show'), undefined, 'one set of tabs left: no picto');
  });
});

test('the chat shows a mission that drives the browser: the panel turns to its tabs by itself, shows its pointer, and one gesture brings the user back for good', async () => {
  await withPanel({ missionLane: LANE, laneOpen: false, mission: 'mission-1' }, async ({ commands, resolved, until, button, text, setLaneOpen, setPointer, act, laneStatusesSince }) => {
    await until(() => resolved.length > 0 && commands.some((call) => call.action === 'status'), 'the panel on the user\'s tabs');
    assert.match(resolved.at(-1)!, /mission=mission-1/, 'the daemon resolves the profile and the lane from the chat\'s mission');
    const idle = commands.length;
    await until(() => mainStatusesSince(commands, idle) >= 1, 'a status of the user\'s tabs');
    assert.equal(laneStatusesSince(0).length, 0, 'nothing to follow before the agent opens its tabs');

    // The agent starts driving the browser: its lane appears, and the panel follows it without a click.
    setPointer({ x: 683, y: 192 });
    setLaneOpen(true);
    await until(() => laneStatusesSince(idle).length > 0, 'the panel to turn to the agent\'s tabs', 4000);
    await until(() => !!document.querySelector('[data-browser-chrome="watching"]'), 'the line that says whose tabs are shown');
    assert.match(document.querySelector('[data-browser-chrome="watching"]')!.textContent ?? '', /Showing scout's tabs/);
    await until(() => commands.some((call) => call.action === 'mediaStart' && call.laneId === LANE), 'the stream of the agent\'s tabs');
    await until(() => !!document.querySelector('[data-browser-agent-pointer]'), 'the agent\'s pointer over its page');
    const drawn = document.querySelector<SVGElement>('[data-browser-agent-pointer]')!;
    assert.equal(drawn.style.left, '50%');
    assert.equal(drawn.style.top, '25%');
    setPointer({ x: 0, y: 384 });
    await until(() => document.querySelector<SVGElement>('[data-browser-agent-pointer]')?.style.left === '0%', 'the pointer to move with the agent\'s');
    assert.equal(document.querySelector<SVGElement>('[data-browser-agent-pointer]')!.style.top, '50%');

    // One gesture back to the user's own tabs, and the panel does not take them away again.
    await act(() => button('Back to your tabs')!.click());
    await until(() => document.querySelector('[data-browser-chrome="watching"]') === null, 'the user\'s tabs again');
    assert.ok(!document.querySelector('[data-browser-agent-pointer]'), 'no agent pointer over the user\'s own tabs');
    const declined = commands.length;
    await until(() => mainStatusesSince(commands, declined) >= 3, 'three statuses of the user\'s tabs', 6000);
    assert.equal(laneStatusesSince(declined).length, 0, 'the user\'s choice holds while the agent keeps working');
    assert.doesNotMatch(text(), /Showing scout's tabs/);

    // The way back stays one click away, and clicking it lifts the user's refusal.
    const returnButton = button('Show scout\'s tabs');
    assert.ok(returnButton && !returnButton.disabled, 'a button to the agent\'s tabs on the user\'s own tabs');
    await act(() => returnButton!.click());
    await until(() => !!document.querySelector('[data-browser-chrome="watching"]'), 'the agent\'s tabs shown again');
    assert.ok(!document.querySelector('[data-browser-chrome="agent-tabs"]'), 'no return button while watching the agent');
    await act(() => button('Back to your tabs')!.click());
    await until(() => document.querySelector('[data-browser-chrome="watching"]') === null, 'the user\'s tabs again');

    // The agent's tabs close (the mission ended, or they were reclaimed after a pause) and open again: followed again.
    setLaneOpen(false);
    const closed = commands.length;
    await until(() => mainStatusesSince(commands, closed) >= 2, 'the closed lane seen by the panel', 4000);
    setLaneOpen(true);
    const reopened = commands.length;
    await until(() => laneStatusesSince(reopened).length > 0, 'the next run of the agent to be followed', 4000);
  });
});

test('the panel never turns to the agent under the user\'s hand', async () => {
  await withPanel({ missionLane: LANE, laneOpen: false, mission: 'mission-1' }, async ({ commands, until, act, setLaneOpen, laneStatusesSince }) => {
    await until(() => commands.some((call) => call.action === 'status'), 'the panel on the user\'s tabs');
    // The user types in the address field just as the agent opens its tabs.
    const address = document.querySelector('input[aria-label="Web address"]') as HTMLInputElement;
    await act(() => { address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
    const typedAt = Date.now();
    setLaneOpen(true);
    const opened = commands.length;
    await until(() => mainStatusesSince(commands, opened) >= 2, 'the agent\'s tabs listed while the user types', 4000);
    assert.ok(Date.now() - typedAt < 4000, 'still within the quiet time');
    assert.equal(laneStatusesSince(opened).length, 0, 'the panel waits for the user\'s hand to leave');
    await until(() => laneStatusesSince(opened).length > 0, 'the agent\'s tabs once the user is quiet', 8000);
    assert.ok(Date.now() - typedAt >= 3900, 'not before the quiet time');
  });
});

test('what the user types on an agent\'s page names the tab they see, and a tab switched under their hand drops it without an alert', async () => {
  await withPanel({ missionLane: LANE, laneOpen: true, mission: 'mission-1', laneHolder: 'you', inputRefusal: 'browser_tab_changed' }, async ({ commands, until, act }) => {
    const surface = () => document.querySelector<HTMLElement>('[aria-label="Browser page"]');
    await until(() => commands.some((call) => call.action === 'screenshot' && call.laneId === LANE) && surface()?.tabIndex === 0, 'the agent\'s page, ready for input', 8000);
    await act(() => { surface()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
    await until(() => commands.some((call) => call.action === 'input'), 'the key to reach the daemon');
    const input = commands.find((call) => call.action === 'input')!;
    assert.equal(input.tabId, 'lane-tab');
    assert.equal(input.laneId, LANE);
    assert.deepEqual(input.event, { type: 'text', text: 'a' }, 'the tab is beside the event, not in it');
    const mark = commands.length;
    await until(() => commands.slice(mark).some((call) => call.action === 'status'), 'the panel to look again');
    assert.ok(!document.querySelector('[role="alert"]'), 'a dropped gesture is not an error on screen');
  });
});
