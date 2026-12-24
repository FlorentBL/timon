/**
 * The Connectors space: what a connector's state and repair are, what a page
 * shows of a command, then the screens in jsdom: the return of a sign-in, the
 * account without `mcp:manage`, a third party's `mcp.featured` section, the
 * agents chosen on connecting, and the windows that add and change a server.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { displayCommand, displayUrl, healthOf, holdersOf, originOf, repairOf, type ServerSummary } from './model';
import type { AppView } from '@/plugins-client/mcp-apps/connectors-section';

const app = (slug: string, name: string, state: Partial<AppView['state']> = {}, auth: AppView['auth'] = { type: 'oauth' }): AppView => ({
  slug,
  name,
  publisher: `${name} Inc`,
  category: 'productivity',
  tagline: { en: `${name} tagline`, fr: `${name} accroche` },
  description: { en: `${name} description`, fr: `${name} description` },
  examples: { en: [`Ask ${name}`, `Read ${name}`], fr: [`Demander ${name}`] },
  mcp: { url: `https://mcp.${slug}.example/mcp` },
  auth,
  links: { website: 'https://example.com', privacy: 'https://example.com/privacy', terms: 'https://example.com/terms' },
  icon: { monogram: name.slice(0, 1), color: '#111111' },
  state: { connected: false, blocked: false, mcp_id: `app-${slug}`, oauth_status: null, ...state },
});

test('a connector says its real state and the gesture that repairs it', () => {
  const linear = app('linear', 'Linear');
  assert.equal(healthOf(null, linear), 'available');
  assert.equal(healthOf({ id: 'app-linear', oauth_status: 'pending' }, linear), 'signin');
  assert.equal(healthOf({ id: 'app-linear', oauth_status: 'expired' }, linear), 'expired');
  assert.equal(healthOf({ id: 'app-linear', oauth_status: 'authorized', last_status: 'needs-auth' }, linear), 'expired');
  assert.equal(healthOf({ id: 'mine', last_status: 'failed' }, null), 'failed');
  assert.equal(healthOf({ id: 'mine', last_status: 'connected' }, null), 'connected');
  assert.equal(healthOf({ id: 'mine' }, null), 'unchecked');
  assert.equal(healthOf({ id: 'mine', held_back: 'vault_off', last_status: 'connected' }, null), 'held');

  assert.equal(originOf('google-gmail-01234567', { id: 'google-gmail-01234567', transport_type: 'http' }, null), 'google');
  assert.equal(originOf('claude.ai Gmail', { id: 'x', transport_type: 'external', source: 'claude_ai' }, null), 'claude_ai');
  assert.equal(originOf('acme', { id: 'acme', transport_type: 'plugin' }, null), 'plugin');
  assert.equal(originOf('mine', { id: 'mine', transport_type: 'stdio' }, null), 'manual');

  assert.equal(repairOf('expired', 'catalog', 'oauth', 'http'), 'signin');
  assert.equal(repairOf('failed', 'catalog', 'key', 'http'), 'key');
  assert.equal(repairOf('failed', 'manual', null, 'stdio'), 'edit');
  assert.equal(repairOf('expired', 'claude_ai', null, 'external'), null, 'Claude holds these');
  assert.equal(repairOf('held', 'manual', null, 'http'), 'secrets');
  assert.equal(repairOf('connected', 'catalog', 'oauth', 'http'), null);
});

test('who uses a connector is unknown, never empty, to an account that cannot read the agents', () => {
  assert.equal(holdersOf(null, 'x'), null);
  assert.equal(holdersOf([{ name: 'zeus' }], 'x'), null);
  assert.deepEqual(holdersOf([{ name: 'zeus', mcp_servers: ['x'] }, { name: 'scratch', ephemeral: true, mcp_servers: ['x'] }], 'x')?.map((a) => a.name), ['zeus']);
});

test('a page shows a command and an address without the values that look secret', () => {
  assert.equal(
    displayCommand('npx', ['-y', 'some-server', '--api-key', 'sk-abc', 'API_TOKEN=abc', '--root', '/tmp']),
    'npx -y some-server --api-key •••• API_TOKEN=•••• --root /tmp',
  );
  assert.equal(displayUrl('https://user:pw@mcp.example.com/mcp?token=abc'), 'https://mcp.example.com/mcp?…');
  assert.equal(displayCommand('run', ['https://u:p@host/x']), 'run https://host/x');
});

type Call = { method: string; url: string; body: unknown };

type World = {
  apps: AppView[];
  servers: ServerSummary[];
  agents: { name: string; mcp_servers: string[]; mcp_servers_global?: string[]; excluded_mcp_servers?: string[]; project?: string }[];
  can: Record<string, boolean>;
  /** What the check of a declaration answers. */
  check?: unknown;
  /** What `GET /api/mcp/:id` answers. */
  detail?: unknown;
  /** Where the daemon says the claude.ai switch stands; absent, it says nothing of it. */
  account?: { policy: 'blocked' | 'allowed' | 'removed'; locked: boolean; notes_connector: string | null };
};

const world = (extra: Partial<World> = {}): World => ({
  apps: [app('linear', 'Linear')],
  servers: [],
  agents: [{ name: 'athena', mcp_servers: [] }, { name: 'zeus', mcp_servers: [] }],
  can: { 'mcp:manage': true, 'agents:manage': true },
  ...extra,
});

async function mount(path: string, state: World) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost${path}`, pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  const win = dom.window as unknown as Record<string, unknown>;
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLFormElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, win[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const calls: Call[] = [];
  install('fetch', async (input: string, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    if (call.url === '/api/ui/auth/me') {
      return Response.json({ user: { id: 'u', email: 'a@example.com', name: 'A' }, needsSetup: false, can: state.can });
    }
    if (call.method === 'GET' && call.url === '/api/ui/agents') return Response.json({ agents: state.agents });
    if (state.account && call.method === 'GET' && call.url === '/api/ui/mcp') {
      return Response.json({ servers: state.servers, account_connectors: { ...state.account } });
    }
    if (state.account && call.method === 'PUT' && call.url === '/api/ui/settings') {
      state.account.policy = (call.body as { value: 'blocked' | 'allowed' | 'removed' }).value;
      return Response.json({ ok: true });
    }
    if (call.url === '/api/ui/mcp-apps/linear/connect') return Response.json({ next: 'oauth' });
    if (call.method === 'GET' && call.url === '/api/ui/mcp') return Response.json({ servers: state.servers });
    if (call.method === 'GET' && call.url === '/api/ui/mcp-apps') return Response.json({ apps: state.apps, vault: true });
    if (call.method === 'GET' && call.url === '/api/ui/projects') return Response.json({ projects: [{ slug: 'shop', name: 'Shop' }] });
    if (call.url === '/api/ui/mcp/check' && state.check) return Response.json(state.check);
    if (call.method === 'POST' && call.url === '/api/ui/mcp') return Response.json({ ok: true });
    if (call.method === 'PUT' && call.url.endsWith('/scope')) return Response.json({ ok: true });
    if (call.method === 'GET' && call.url.startsWith('/api/ui/mcp/') && state.detail) return Response.json(state.detail);
    if (call.url === '/api/ui/mcp/app-linear/oauth/start') return Response.json({ authorize_url: 'https://linear.example/authorize' });
    if (call.method === 'PATCH' && call.url.startsWith('/api/ui/agents/')) return Response.json({ ok: true });
    return Response.json({ error: 'not found' }, { status: 404 });
  });
  const opened: string[] = [];
  dom.window.open = ((url: string) => { opened.push(url); return null; }) as typeof dom.window.open;

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { PathnameContext, SearchParamsContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const { refreshMe } = await import('@/hooks/use-me');
  const { AreaSourcesProvider } = await import('../sources');
  const { ConnectorActionsProvider } = await import('./actions');
  const { connectorEntries } = await import('./source');
  const previousLocale = getLocale();
  setLocale('en');
  await refreshMe();

  const root = createRoot(document.getElementById('root')!);
  const moves: string[] = [];
  const router = { bfcacheId: 'test', push: (href: string) => { moves.push(href); }, replace: (href: string) => { moves.push(href); }, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
  const source = <T,>(items: T[]) => ({ items, partial: false, status: 'ready' as const, slow: false, retry: () => {} });
  const url = new URL(`http://localhost${path}`);
  const render = async (screen: () => ReactElement | null) => {
    await React.act(async () => {
      root.render(
        React.createElement(AppRouterContext.Provider, { value: router },
          React.createElement(PathnameContext.Provider, { value: url.pathname },
            React.createElement(SearchParamsContext.Provider, { value: url.searchParams },
              React.createElement(AreaSourcesProvider, {
                value: {
                  offered: ['connectors'],
                  connectors: source(connectorEntries(state.apps, state.servers, 'en', state.agents)),
                  skills: source([]),
                },
              } as never, React.createElement(ConnectorActionsProvider, null, React.createElement(screen)))))),
      );
    });
  };
  const until = async (condition: () => boolean, what: string) => {
    for (let i = 0; i < 100; i += 1) {
      if (condition()) return;
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    assert.fail(`timed out waiting for ${what}: ${document.body.textContent?.slice(0, 600)}`);
  };
  const press = async (el: Element | null | undefined, what: string) => {
    assert.ok(el, what);
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const button = (text: string) => Array.from(document.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  const text = () => document.body.textContent ?? '';
  /** Types into a field the way React hears it. */
  const type = async (el: Element | null | undefined, value: string) => {
    assert.ok(el, `a field to type ${value} into`);
    const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const key = async (el: Element | null | undefined, name: string) => {
    assert.ok(el, `an element to press ${name} on`);
    await React.act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true })); });
  };
  const leave = async (el: Element | null | undefined) => {
    assert.ok(el, 'a field to leave');
    await React.act(async () => { el.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
  };
  const writes = () => calls.filter((call) => call.method !== 'GET').map((call) => [call.method, call.url, call.body]);
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    // A window closed by the unmount hands its focus back on the next tick, in this DOM.
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
  return { calls, opened, moves, render, until, press, button, text, type, leave, key, writes, unmount };
}

const connected = (): World => world({
  apps: [app('linear', 'Linear', { connected: true, oauth_status: 'authorized' })],
  servers: [{ id: 'app-linear', name: 'Linear', transport_type: 'http', app_slug: 'linear', oauth_status: 'authorized' }],
});

test('the sign-in comes back to the page with a clear success, and leaves the address clean', async () => {
  const m = await mount('/plugins/connectors/item/app-linear?oauth=success', connected());
  try {
    const { ConnectorItemScreen } = await import('./screens/item-screen');
    await m.render(ConnectorItemScreen);
    await m.until(() => document.querySelector('[data-oauth-outcome="success"]') !== null, 'the success banner');
    assert.match(document.querySelector('[data-oauth-outcome="success"]')!.textContent!, /Linear is connected/);
    assert.equal(window.location.search, '');
  } finally {
    await m.unmount();
  }
});

test('the sign-in comes back with a clear failure, said as an alert', async () => {
  const m = await mount('/plugins/connectors/item/app-linear?oauth=error&error=access_denied', connected());
  try {
    const { ConnectorItemScreen } = await import('./screens/item-screen');
    await m.render(ConnectorItemScreen);
    await m.until(() => document.querySelector('[data-oauth-outcome="error"]') !== null, 'the failure banner');
    const alert = document.querySelector('[data-oauth-outcome="error"]')!;
    assert.equal(alert.getAttribute('role'), 'alert');
    assert.match(alert.textContent!, /Couldn't sign in to Linear: access_denied/);
    assert.equal(window.location.search, '');
  } finally {
    await m.unmount();
  }
});

test('closing the form of a new server gives the keyboard back to what opened it', async () => {
  const m = await mount('/plugins/connectors?new=1', connected());
  try {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => document.querySelector('[data-add-server="form"]') !== null, 'the form');
    await m.until(() => document.activeElement !== opener, 'the focus in the form');
    await m.press(m.button('Cancel'), 'a way out of the form');
    await m.until(() => document.activeElement === opener, 'the focus back on the opener');
  } finally {
    await m.unmount();
  }
});

test('cancelling "Who can use it?" gives the keyboard back to Connect', async () => {
  const m = await mount('/plugins/connectors/item/app-linear', world());
  try {
    const { ConnectorItemScreen } = await import('./screens/item-screen');
    await m.render(ConnectorItemScreen);
    await m.until(() => m.button('Connect') !== undefined, 'the connect button');
    const connect = m.button('Connect')!;
    connect.focus();
    await m.press(connect, 'Connect');
    await m.until(() => document.querySelector('[data-connect-dialog]') !== null, 'the question');
    await m.press(m.button('Cancel'), 'a way out of the question');
    await m.until(() => document.activeElement === connect, 'the focus back on Connect');
  } finally {
    await m.unmount();
  }
});

test('an account without mcp:manage sees the connectors and no gesture that changes them', async () => {
  const state = world({
    apps: [app('linear', 'Linear'), app('notion', 'Notion', { connected: true, oauth_status: 'expired' })],
    servers: [{ id: 'mine', name: 'Mine', transport_type: 'stdio', last_status: 'failed' }],
    can: { 'mcp:manage': false, 'agents:manage': false },
  });
  const m = await mount('/plugins/connectors', state);
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    const { PluginsNav } = await import('../plugins-nav');
    const { PluginsAreaProvider } = await import('../area-data');
    const React = await import('react');
    const area = { installed: [], views: [], catalogOn: true } as never;
    await m.render(() => React.createElement(PluginsAreaProvider, { value: area },
      React.createElement(PluginsNav), React.createElement(ConnectorsHomeScreen)));
    await m.until(() => /Mine/.test(m.text()), 'the list');
    assert.doesNotMatch(m.text(), /Add an MCP server/);
    for (const label of ['Reconnect', 'Check settings', 'Connect', 'Edit', 'Delete']) assert.equal(m.button(label), undefined, label);
    assert.ok(!document.querySelector('[aria-label="Delete Mine"]'));
  } finally {
    await m.unmount();
  }
});

test('a section a plugin adds to mcp.featured is still painted', async () => {
  const { declareSlot, register, resetSlotsForTests } = await import('@/lib/plugin-host/slots');
  const { MCP_FEATURED_SLOT, useMcpTab } = await import('@/lib/mcp-tab-context');
  const React = await import('react');
  resetSlotsForTests();
  declareSlot(MCP_FEATURED_SLOT, 'list');
  const Third = () => {
    const tab = useMcpTab();
    return React.createElement('p', { 'data-third': '' }, `third party ${tab ? 'in the space' : 'outside'}`);
  };
  const dispose = register({ slot: MCP_FEATURED_SLOT, pluginId: 'acme' }, Third);
  const m = await mount('/plugins/connectors', world());
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => document.querySelector('[data-third]') !== null, 'the third-party section');
    assert.match(m.text(), /third party in the space/);
  } finally {
    dispose();
    await m.unmount();
    resetSlotsForTests();
  }
});

test('connecting asks who can use it, then writes only the chosen agents', async () => {
  const state = world();
  const m = await mount('/plugins/connectors/item/app-linear', state);
  try {
    const { ConnectorItemScreen } = await import('./screens/item-screen');
    await m.render(ConnectorItemScreen);
    await m.until(() => m.button('Connect') !== undefined, 'the connect button');
    await m.press(m.button('Connect'), 'Connect');
    await m.until(() => document.querySelector('[data-access-agent="zeus"]') !== null, 'the agents to choose from');
    assert.match(m.text(), /Who can use it\?/);
    assert.equal(m.calls.filter((c) => c.method !== 'GET').length, 0, 'nothing is created before the answer');
    assert.ok(!document.querySelector('[data-access-mode="all"]'), 'all of Timon takes more than managing agents');
    await m.press(document.querySelector('[data-access-agent="zeus"]'), 'zeus');
    await m.press(m.button('Continue to Linear Inc'), 'Continue');
    await m.until(() => m.opened.length === 1, 'the consent page');
    assert.deepEqual(
      m.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]),
      [
        ['POST', '/api/ui/mcp-apps/linear/connect', {}],
        ['PATCH', '/api/ui/agents/zeus/config', { mcp_servers: ['app-linear'] }],
        ['POST', '/api/ui/mcp/app-linear/oauth/start', { return_path: '/apps' }],
      ],
    );
    assert.deepEqual(m.opened, ['https://linear.example/authorize']);
  } finally {
    await m.unmount();
  }
});

const gmail: ServerSummary = { id: 'ext-claude.ai-gmail', name: 'claude.ai Gmail', transport_type: 'external', source: 'claude_ai' };

const accountWorld = (policy: 'blocked' | 'allowed' | 'removed', extra: Partial<World> = {}): World => world({
  servers: [gmail],
  account: { policy, locked: false, notes_connector: null },
  ...extra,
});

const writes = (calls: readonly Call[]): unknown[] => calls.filter((c) => c.method === 'PUT').map((c) => c.body);
const allowSwitch = (): HTMLButtonElement | null => document.querySelector('[data-account-connectors] [role="switch"]');

test('an account connector has no card: one row at the bottom says them all, allows and removes them', async () => {
  const m = await mount('/plugins/connectors', accountWorld('blocked'));
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => document.querySelector('[data-account-connectors="blocked"]') !== null, 'the row');
    assert.match(m.text(), /1 connector found/);
    assert.match(m.text(), /Blocked: no agent can use them/);
    assert.doesNotMatch(m.text(), /Gmail/, 'no card, and the names stay folded');
    await m.press(m.button('Show the list'), 'Show the list');
    assert.match(m.text(), /Gmail/);

    await m.press(allowSwitch(), 'Allow');
    await m.until(() => document.querySelector('[data-account-connectors="allowed"]') !== null, 'allowed');
    await m.press(m.button('Remove from Timon'), 'Remove');
    await m.until(() => document.querySelector('[data-account-connectors]') === null, 'the row gone');
    assert.deepEqual(writes(m.calls), [
      { key: 'TIMON_ACCOUNT_CONNECTORS', value: 'allowed' },
      { key: 'TIMON_ACCOUNT_CONNECTORS', value: 'removed' },
    ]);
  } finally {
    await m.unmount();
  }
});

test('an account without mcp:manage reads the row and cannot move it', async () => {
  const m = await mount('/plugins/connectors', accountWorld('blocked', { can: { 'mcp:manage': false } }));
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => allowSwitch() !== null, 'the row');
    assert.equal(allowSwitch()!.disabled, true);
    assert.equal(m.button('Remove from Timon'), undefined);
  } finally {
    await m.unmount();
  }
});

test('the Claude page is where removed account connectors are brought back, still blocked', async () => {
  const m = await mount('/settings', accountWorld('removed'));
  try {
    const { ClaudeAccountConnectorsPanel } = await import('@/plugins-client/backends/claude-account-connectors');
    await m.render(ClaudeAccountConnectorsPanel);
    await m.until(() => m.button('Bring them back') !== undefined, 'the way back');
    assert.equal(allowSwitch(), null);
    await m.press(m.button('Bring them back'), 'Bring them back');
    await m.until(() => document.querySelector('[data-account-connectors="blocked"]') !== null, 'blocked again');
    assert.deepEqual(writes(m.calls), [{ key: 'TIMON_ACCOUNT_CONNECTORS', value: 'blocked' }]);
  } finally {
    await m.unmount();
  }
});

test('a picker offers no account connector while they are blocked, save one already chosen', async () => {
  const { pickableServers } = await import('@/lib/account-connectors');
  const servers = [{ id: 'mine' }, { id: 'ext-a', source: 'claude_ai' }, { id: 'ext-b', source: 'claude_ai' }];
  const state = (policy: 'blocked' | 'allowed') => ({ policy, locked: false, notes_connector: null });
  assert.deepEqual(pickableServers({ servers, account_connectors: state('blocked') }, ['ext-b']).map((s) => s.id), ['mine', 'ext-b']);
  assert.equal(pickableServers({ servers, account_connectors: state('allowed') }).length, 3);
  assert.equal(pickableServers({ servers }).length, 3, 'a daemon without the switch blocks nothing');
});

/** May give a server to every agent: manages agents, their privileged config, and sees every project. */
const ADMIN = { 'mcp:manage': true, 'agents:manage': true, 'agents:privileged-config': true };

async function addWindow(state: World) {
  const m = await mount('/plugins/connectors?new=1', state);
  const { ConnectorsHomeScreen } = await import('./screens/home-screen');
  await m.render(ConnectorsHomeScreen);
  await m.until(() => document.querySelector('[data-add-server="form"]') !== null, 'the form');
  const paste = () => document.querySelector<HTMLTextAreaElement>('[data-add-server] textarea');
  return { ...m, paste };
}

test('a pasted command is read, tried, saved and given to all of Timon', async () => {
  const m = await addWindow(world({ can: ADMIN, check: { ok: true, tools: [{ name: 'read_file' }, { name: 'list', title: 'List files' }] } }));
  try {
    await m.type(m.paste(), 'npx -y @modelcontextprotocol/server-filesystem /tmp/notes');
    assert.match(m.text(), /Program run on this computer · npx/);
    assert.equal(m.writes().length, 0, 'pasting runs and sends nothing');
    await m.until(() => document.querySelector('[data-access-mode="all"][aria-checked="true"]') !== null, 'all of Timon, ticked');
    await m.press(m.button('Check and add'), 'Check and add');
    await m.until(() => document.querySelector('[data-add-server="done"]') !== null, 'the end');
    assert.match(m.text(), /Filesystem is ready/);
    assert.match(m.text(), /All your agents can use it\./);
    assert.match(m.text(), /2 tools found/);
    const transport = { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp/notes'], env: {} };
    assert.deepEqual(m.writes(), [
      ['POST', '/api/ui/mcp/check', { transport }],
      ['POST', '/api/ui/mcp', { id: 'filesystem', name: 'Filesystem', transport }],
      ['PUT', '/api/ui/mcp/filesystem/scope', { scope: 'all' }],
    ]);
  } finally {
    await m.unmount();
  }
});

test('a failed check says why, warns that a mission may differ, and can be passed over', async () => {
  const m = await addWindow(world({
    servers: [{ id: 'weather', name: 'Weather', transport_type: 'stdio' }],
    check: { ok: false, error: { code: 'command_not_found', message: 'spawn ENOENT' } },
  }));
  try {
    await m.type(m.paste(), 'uvx weather-mcp');
    assert.ok(!document.querySelector('[data-access-mode="all"]'));
    assert.equal((m.button('Check and add') as HTMLButtonElement).disabled, true, 'no agent chosen yet');
    await m.until(() => document.querySelector('[data-access-agent="athena"]') !== null, 'the agents');
    await m.press(document.querySelector('[data-access-agent="athena"]'), 'athena');
    await m.press(m.button('Check and add'), 'Check and add');
    await m.until(() => document.querySelector('[data-add-server="failed"]') !== null, 'the failure');
    assert.match(m.text(), /This computer doesn’t have the program the command starts\./);
    assert.match(m.text(), /tighter limits than a mission/);
    await m.press(m.button('Add anyway'), 'Add anyway');
    await m.until(() => document.querySelector('[data-add-server="done"]') !== null, 'the end');
    assert.deepEqual(m.writes().slice(1), [
      // A server of that name is already there: the new one takes the next identifier.
      ['POST', '/api/ui/mcp', { id: 'weather-2', name: 'Weather', transport: { type: 'stdio', command: 'uvx', args: ['weather-mcp'], env: {} } }],
      ['PATCH', '/api/ui/agents/athena/config', { mcp_servers: ['weather-2'] }],
    ]);
  } finally {
    await m.unmount();
  }
});

test('a real key pasted is masked on screen and still sent with the check', async () => {
  const m = await addWindow(world({ check: { ok: false, error: { code: 'key_refused', message: 'no' } } }));
  try {
    await m.type(m.paste(), 'claude mcp add --transport http acme https://mcp.acme.example/mcp --header "Authorization: Bearer sk-live-1234567890"');
    // Typed, not pasted: masked once the field is left.
    await m.leave(m.paste());
    await m.until(() => !m.paste()!.value.includes('sk-live'), 'the key gone from the text');
    assert.doesNotMatch(document.body.innerHTML.replace(/value="[^"]*"/g, ''), /sk-live/);
  } finally {
    await m.unmount();
  }
});

test('an account that does not manage agents is not asked who can use a new server', async () => {
  const m = await addWindow(world({ can: { 'mcp:manage': true, 'agents:manage': false }, check: { ok: true, tools: [] } }));
  try {
    await m.type(m.paste(), 'https://mcp.acme.example/mcp');
    assert.match(m.text(), /Online service · mcp\.acme\.example/);
    assert.doesNotMatch(m.text(), /Who can use it/);
    await m.press(m.button('Check and add'), 'Check and add');
    await m.until(() => document.querySelector('[data-add-server="done"]') !== null, 'the end');
    assert.deepEqual(m.writes().map((write) => write[1]), ['/api/ui/mcp/check', '/api/ui/mcp']);
  } finally {
    await m.unmount();
  }
});

test('a text Timon does not know offers the fields by hand', async () => {
  const m = await addWindow(world());
  try {
    await m.type(m.paste(), 'please add my server');
    assert.match(m.text(), /doesn’t recognise this text/);
    await m.press(m.button('Fill in by hand'), 'Fill in by hand');
    assert.ok(document.querySelector('[data-transport="stdio"]'), 'the settings are open, empty');
    assert.equal((m.button('Check and add') as HTMLButtonElement).disabled, true);
  } finally {
    await m.unmount();
  }
});

const stored = { id: 'mine', name: 'Mine', transport: { type: 'stdio', command: 'uvx', args: ['weather-mcp'], env: { API_KEY: '***' } } };
const mine = (extra: Partial<World> = {}): World => world({
  apps: [],
  servers: [{ id: 'mine', name: 'Mine', transport_type: 'stdio', last_status: 'connected' }],
  agents: [{ name: 'athena', mcp_servers: ['mine'] }, { name: 'zeus', mcp_servers: [], project: 'shop' }],
  detail: stored,
  ...extra,
});

test('a masked value is left alone, and replaced only when typed', async () => {
  const m = await mount('/plugins/connectors?edit=mine', mine());
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => document.querySelector('[data-server-editor="mine"] input[type="password"]') !== null, 'the masked key');
    await m.until(() => document.querySelector('[data-access-agent="athena"][aria-checked="true"]') !== null, 'who has it');
    await m.press(m.button('Save'), 'Save');
    await m.until(() => document.querySelector('[data-server-editor]') === null, 'closed');
    assert.deepEqual(m.writes(), [], 'nothing moved, nothing written');
  } finally {
    await m.unmount();
  }
  const again = await mount('/plugins/connectors?edit=mine', mine());
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await again.render(ConnectorsHomeScreen);
    await again.until(() => document.querySelector('[data-access-agent="zeus"]') !== null, 'the window');
    await again.type(document.querySelector('[data-server-editor] input[type="password"]'), 'new-key');
    await again.press(document.querySelector('[data-access-agent="zeus"]'), 'zeus');
    await again.press(again.button('Save'), 'Save');
    await again.until(() => document.querySelector('[data-server-editor]') === null, 'closed');
    assert.deepEqual(again.writes(), [
      ['POST', '/api/ui/mcp', { id: 'mine', name: 'Mine', transport: { type: 'stdio', command: 'uvx', args: ['weather-mcp'], env: { API_KEY: 'new-key' } } }],
      ['PATCH', '/api/ui/agents/zeus/config', { mcp_servers: ['mine'] }],
    ]);
  } finally {
    await again.unmount();
  }
});

test('a server given to all of Timon is said so, and an agent can be left out of it', async () => {
  const state = mine({
    can: ADMIN,
    servers: [{ id: 'mine', name: 'Mine', transport_type: 'stdio', scope: 'all' }],
    agents: [{ name: 'athena', mcp_servers: [], mcp_servers_global: ['mine'] }, { name: 'zeus', mcp_servers: [], mcp_servers_global: ['mine'], project: 'shop' }],
  });
  const m = await mount('/plugins/connectors/item/mine', state);
  try {
    const { ConnectorItemScreen } = await import('./screens/item-screen');
    await m.render(ConnectorItemScreen);
    await m.until(() => document.querySelector('[data-connector-holders="all"]') !== null, 'all of Timon');
    await m.press(Array.from(document.querySelectorAll('[role="tab"], button')).find((el) => el.textContent?.startsWith('Agents')), 'the Agents tab');
    await m.until(() => document.querySelector('[data-access-agent="zeus"][aria-checked="true"]') !== null, 'every agent ticked');
    await m.press(document.querySelector('[data-access-agent="zeus"]'), 'zeus');
    await m.until(() => m.writes().length === 1, 'one write');
    assert.deepEqual(m.writes(), [['PATCH', '/api/ui/agents/zeus/config', { excluded_mcp_servers: ['mine'] }]]);

    const { losingSentence } = await import('./actions');
    assert.equal(losingSentence({ holders: [], server: state.servers[0]! }), 'All your agents lose its tools at their next start.');
  } finally {
    await m.unmount();
  }
});

test('editing a server of all of Timon keeps its scope, even before the list of servers is in', async () => {
  // The list says nothing of the scope here: the window reads it with the declaration.
  const m = await mount('/plugins/connectors?edit=mine', mine({ can: ADMIN, detail: { ...stored, scope: 'all' } }));
  try {
    const { ConnectorsHomeScreen } = await import('./screens/home-screen');
    await m.render(ConnectorsHomeScreen);
    await m.until(() => document.querySelector('[data-access-mode="all"][aria-checked="true"]') !== null, 'all of Timon');
    await m.press(m.button('Save'), 'Save');
    await m.until(() => document.querySelector('[data-server-editor]') === null, 'closed');
    assert.deepEqual(m.writes(), [], 'nothing moved, nothing written');
  } finally {
    await m.unmount();
  }
});

test('the agents are searched and ticked from the keyboard', async () => {
  const m = await addWindow(world({
    agents: [{ name: 'athena', mcp_servers: [] }, { name: 'shop.coder', mcp_servers: [], project: 'shop' }, { name: 'shop.ops', mcp_servers: [], project: 'shop' }],
  }));
  try {
    await m.type(m.paste(), 'https://mcp.acme.example/mcp');
    await m.until(() => document.querySelector('[data-access-agent="athena"]') !== null, 'the agents');
    const search = document.querySelector<HTMLInputElement>('[data-connector-access] input[type="search"]')!;
    const line = (name: string) => document.querySelector<HTMLElement>(`[data-access-agent="${name}"]`)!;
    search.focus();
    await m.key(search, 'ArrowDown');
    assert.equal(document.activeElement, line('athena'));
    await m.key(line('athena'), 'ArrowDown');
    assert.equal(document.activeElement, line('shop.coder'));
    assert.equal(line('shop.coder').tabIndex, 0, 'one line takes Tab');
    assert.equal(line('athena').tabIndex, -1);

    await m.type(search, 'shop');
    assert.ok(!document.querySelector('[data-access-agent="athena"]'), 'a project name keeps its agents');
    await m.press(m.button('Whole project'), 'Whole project');
    assert.equal(line('shop.coder').getAttribute('aria-checked'), 'true');
    assert.equal(line('shop.ops').getAttribute('aria-checked'), 'true');
    await m.type(search, 'nobody-here');
    assert.match(m.text(), /No agent by that name\./);
  } finally {
    await m.unmount();
  }
});
