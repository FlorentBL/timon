/**
 * The Google connector's page: the rules it paints accounts with (partial
 * grants, server assignments, local browsing), then the page itself in jsdom
 * against a fake daemon — the account list and its reconnect, the connect
 * dialog, a level change that needs a new consent, the agents of a service,
 * a plugin's grant withdrawn, the disconnect behind its confirmation, and a
 * plugin's request authorized or declined before anything reaches Google.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';
import type { GoogleAccount, GoogleAccountsAnswer } from './model';

function account(over: Partial<GoogleAccount> = {}): GoogleAccount {
  return {
    id: '0123456789abcdef', email: 'rom@example.com', state: 'connected', reconnect_reason: null,
    levels: { gmail: 'draft', calendar: 'read', drive: 'none' },
    granted: { gmail: 'draft', calendar: 'read', drive: 'none' },
    effective: { gmail: 'draft', calendar: 'read', drive: 'none' },
    granted_scopes: [], connected_at: 1, updated_at: 1,
    servers: { gmail: 'google-gmail-01234567', calendar: 'google-calendar-01234567' },
    ...over,
  };
}

const READY = { available: true, testing: false, vault: true };

test('a service reads its level, or the lower level Google granted, never an error', async () => {
  const { serviceState, accountTone, shownLevel, serviceLevels } = await import('./model');
  const partial = account({ levels: { gmail: 'organize', calendar: 'draft', drive: 'read' }, granted: { gmail: 'read', calendar: 'organize', drive: 'none' } });
  assert.deepEqual(serviceState(partial, 'gmail'), { kind: 'partial', level: 'read', asked: 'organize' });
  assert.deepEqual(serviceState(partial, 'calendar'), { kind: 'on', level: 'draft' }, 'Calendar\'s organize is its draft');
  assert.deepEqual(serviceState(partial, 'drive'), { kind: 'partial', level: 'none', asked: 'read' });
  assert.deepEqual(serviceState(account(), 'drive'), { kind: 'off' });
  assert.equal(accountTone(partial), 'action');
  assert.equal(accountTone(account()), 'ready');
  assert.equal(accountTone(account({ state: 'reconnect_required' })), 'action');
  assert.equal(shownLevel('drive', 'organize'), 'draft');
  assert.deepEqual(serviceLevels('calendar'), ['none', 'read', 'draft']);
  assert.deepEqual(serviceLevels('gmail'), ['none', 'read', 'draft', 'organize']);
});

test('choosing the agents of a server rewrites only the agents whose answer changed', async () => {
  const { serverAssignments, agentsWithServer, assignableAgents } = await import('./model');
  const agents = [
    { name: 'zeus', mcp_servers: ['github', 'google-gmail-01234567'] },
    { name: 'athena', mcp_servers: ['github'] },
    { name: 'hermes' },
    { name: 'scratch-1', ephemeral: true, mcp_servers: [] },
  ];
  assert.deepEqual(assignableAgents(agents).map((a) => a.name), ['athena', 'hermes', 'zeus']);
  assert.deepEqual(agentsWithServer(agents, 'google-gmail-01234567'), ['zeus']);
  assert.deepEqual(serverAssignments(agents, 'google-gmail-01234567', new Set(['athena', 'hermes'])), [
    { name: 'zeus', mcp_servers: ['github'] },
    { name: 'athena', mcp_servers: ['github', 'google-gmail-01234567'] },
    { name: 'hermes', mcp_servers: ['google-gmail-01234567'] },
  ]);
  assert.deepEqual(serverAssignments(agents, 'google-gmail-01234567', new Set(['zeus'])), [], 'nothing changed, nothing written');
});

test('the page groups a request\'s scopes by service', async () => {
  const { scopeService, scopesByService } = await import('./model');
  assert.equal(scopeService('https://www.googleapis.com/auth/gmail.compose'), 'gmail');
  assert.equal(scopeService('calendar.events'), 'calendar');
  assert.equal(scopeService('https://www.googleapis.com/auth/userinfo.email'), null);
  assert.deepEqual(scopesByService(['openid', 'drive.file', 'https://www.googleapis.com/auth/gmail.readonly', 'gmail.modify']), [
    { service: 'gmail', scopes: ['gmail.readonly', 'gmail.modify'] },
    { service: 'drive', scopes: ['drive.file'] },
  ]);
});

type Call = { method: string; url: string; body: unknown };
type Answer = (call: Call) => Response | undefined;

async function mount(answer: Answer) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/connectors/google', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  const win = dom.window as unknown as Record<string, unknown>;
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter',
    'HTMLInputElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, win[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const calls: Call[] = [];
  install('fetch', async (input: string, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return answer(call) ?? Response.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  });
  const opened: string[] = [];
  dom.window.open = ((url: string) => { opened.push(url); return null; }) as typeof dom.window.open;

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const confirm = await import('@/components/confirm-dialog/confirm-dialog-context');
  const confirmed: string[] = [];
  confirm.answerConfirmsForTests((request) => { confirmed.push(request.title); return true; });
  const page = await import('./google-page');

  const root = createRoot(document.getElementById('root')!);
  const moves: string[] = [];
  const render = async (search: string) => {
    const params = new URLSearchParams(search);
    await React.act(async () => {
      root.render(React.createElement(page.GoogleConnectorView, { params, go: (href: string) => { moves.push(href); } }));
    });
  };
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const text = () => document.body.textContent ?? '';
  const press = async (el: Element | null, what: string) => {
    assert.ok(el, what);
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const openMenu = async (trigger: Element | null) => {
    assert.ok(trigger, 'a menu trigger');
    await React.act(async () => {
      (trigger as HTMLElement).focus();
      trigger.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    try { await until(() => document.querySelectorAll('[role="menuitem"]').length > 0, 'the menu to open'); } catch (e) { console.log('DEBUG', Array.from(document.body.children).map((c) => c.outerHTML.slice(0, 300)).join('\n---\n')); throw e; }
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    confirm.answerConfirmsForTests(null);
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { React, render, until, text, press, openMenu, unmount, calls, opened, moves, confirmed };
}

function accountsAnswer(answer: GoogleAccountsAnswer): Answer {
  return (call) => (call.method === 'GET' && call.url === '/api/ui/google/accounts' ? Response.json(answer) : undefined);
}

test('the list: one row per account, a reconnect where Google ended the access, and a connect that opens Google', async () => {
  const lost = account({ id: 'fedcba9876543210', email: 'old@example.com', state: 'reconnect_required', reconnect_reason: 'invalid_grant' });
  const base = accountsAnswer({ connector: { ...READY, testing: true }, accounts: [account(), lost] });
  const m = await mount((call) => {
    if (call.method === 'POST' && call.url === '/api/ui/google/accounts/fedcba9876543210/scopes') {
      return Response.json({ authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=r', remote: false });
    }
    if (call.method === 'POST' && call.url === '/api/ui/google/accounts') {
      return Response.json({ authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=n', remote: false });
    }
    return base(call);
  });
  try {
    await m.render('');
    await m.until(() => document.querySelector('[data-google-account-row]') !== null, 'the account rows');
    assert.equal(document.querySelectorAll('[data-google-account-row]').length, 2);
    assert.match(m.text(), /1 account to reconnect/);
    assert.match(m.text(), /every 7 days/, 'Testing mode says why Google asks again');
    assert.match(m.text(), /Gmail, Calendar/);
    assert.match(m.text(), /Reconnect required: Google ended the access/);

    // The row's one action: reconnect asks the current levels again (no `levels` sent).
    await m.press(document.querySelector('[data-google-account-row="fedcba9876543210"] [data-row-reconnect]'), 'Reconnect');
    await m.until(() => m.opened.length === 1, 'the consent to open');
    const reconnect = m.calls.find((c) => c.url.endsWith('/scopes'))!;
    assert.deepEqual(reconnect.body, { return_path: '/connectors/google' });

    // Connect: straight to Google, no dialog, no levels sent (the daemon asks every service at its highest level).
    await m.until(() => !(document.querySelector('[data-google-connect]') as HTMLButtonElement).disabled, 'the reconnect to settle');
    await m.press(document.querySelector('[data-google-connect]'), 'Connect');
    await m.until(() => m.opened.length === 2, 'Google\'s consent');
    assert.ok(!document.querySelector('[role="dialog"]'), 'no dialog in between');
    const connect = m.calls.find((c) => c.method === 'POST' && c.url === '/api/ui/google/accounts')!;
    assert.deepEqual(connect.body, { return_path: '/connectors/google' });
    assert.equal(m.opened[1], 'https://accounts.google.com/o/oauth2/v2/auth?state=n');

    // A row opens the account's own view.
    await m.press(document.querySelector('[data-google-account-row="0123456789abcdef"] button'), 'the row');
    assert.deepEqual(m.moves.at(-1), '/connectors/google?account=0123456789abcdef');
  } finally {
    await m.unmount();
  }
});

test('a build without a Google client: the page is an unknown route, and the row is not there', async () => {
  const { connectorAbsent } = await import('./model');
  assert.equal(connectorAbsent({ available: false, client: 'none', testing: false, vault: true }), true);
  assert.equal(connectorAbsent({ available: false, testing: false, vault: true }), true, 'a daemon older than `client`');
  assert.equal(connectorAbsent({ available: false, client: 'misconfigured', misconfigured_setting: 'TIMON_GOOGLE_AGENT_CLIENT_SECRET', testing: false, vault: true }), false);
  assert.equal(connectorAbsent(READY), false);

  const m = await mount(accountsAnswer({ connector: { available: false, client: 'none', testing: false, vault: true }, accounts: [] }));
  try {
    await m.render('');
    await m.until(() => document.querySelector('[data-google-connector-absent]') !== null, 'the unknown route');
    assert.match(m.text(), /\/connectors\/google/);
    assert.doesNotMatch(m.text(), /Google|Gmail|build/, 'nothing says a connector exists');
    assert.ok(!document.querySelector('[data-google-connect]'), 'no connect button');
  } finally {
    await m.unmount();
  }
});

test('a malformed pair: the connector stays, says it is misconfigured, names the setting, and offers no connect', async () => {
  const m = await mount(accountsAnswer({
    connector: { available: false, client: 'misconfigured', misconfigured_setting: 'TIMON_GOOGLE_AGENT_CLIENT_SECRET', testing: false, vault: true },
    accounts: [],
  }));
  try {
    await m.render('');
    await m.until(() => document.querySelector('[data-google-connect]') !== null, 'the connect row');
    assert.match(m.text(), /Google client misconfigured/);
    assert.match(m.text(), /Check TIMON_GOOGLE_AGENT_CLIENT_SECRET/);
    assert.equal((document.querySelector('[data-google-connect]') as HTMLButtonElement).disabled, true);
  } finally {
    await m.unmount();
  }
});

test('an account: more access opens a new consent, agents are chosen per service, a plugin is withdrawn, the disconnect confirms first', async () => {
  let accounts = [account({ granted: { gmail: 'draft', calendar: 'organize', drive: 'none' }, levels: { gmail: 'draft', calendar: 'read', drive: 'read' } })];
  const agents = [{ name: 'zeus', mcp_servers: ['google-gmail-01234567'] }, { name: 'athena', mcp_servers: [] }];
  let grants = [{ plugin: 'timon-mail', scopes: ['gmail.readonly', 'gmail.compose'], granted_at: 1 }];
  const m = await mount((call) => {
    if (call.method === 'GET' && call.url === '/api/ui/google/accounts') return Response.json({ connector: READY, accounts });
    if (call.url === '/api/ui/google/accounts/0123456789abcdef/scopes') {
      return Response.json({ authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=more', remote: false, account: accounts[0] });
    }
    if (call.method === 'GET' && call.url === '/api/ui/agents') return Response.json({ agents });
    if (call.method === 'PATCH' && call.url.startsWith('/api/ui/agents/')) return Response.json({ ok: true });
    if (call.method === 'GET' && call.url === '/api/ui/google/accounts/0123456789abcdef/plugins') return Response.json({ plugins: grants });
    if (call.method === 'DELETE' && call.url === '/api/ui/google/accounts/0123456789abcdef/plugins/timon-mail') {
      grants = [];
      return Response.json({ ok: true });
    }
    if (call.method === 'DELETE' && call.url === '/api/ui/google/accounts/0123456789abcdef') {
      accounts = [];
      return Response.json({ revocation: { ok: false, retrying: true } });
    }
    return undefined;
  });
  try {
    await m.render('account=0123456789abcdef');
    await m.until(() => document.querySelector('[data-plugin-grant]') !== null && /zeus/.test(m.text()), 'the account view');
    assert.match(m.text(), /Read only, Draft was not granted|Not granted by Google/);
    assert.equal(document.querySelector('[data-access-service="drive"]')?.textContent?.includes('Not granted by Google'), true);
    assert.equal(document.querySelector('[data-agents-service="gmail"]')?.textContent?.includes('zeus'), true);
    assert.ok(!document.querySelector('[data-agents-service="drive"] [data-choose-agents]'), 'no server, no agent to choose');

    // Gmail up to organize: Google must consent to the whole set again.
    await m.openMenu(document.querySelector('[data-level-menu="gmail"]'));
    await m.press(document.querySelector('[role="menuitem"][data-level="organize"]'), 'Organize');
    await m.until(() => m.opened.length === 1, 'the consent for more');
    const more = m.calls.find((c) => c.url.endsWith('/scopes'))!;
    assert.deepEqual(more.body, { levels: { gmail: 'organize', calendar: 'read', drive: 'read' }, return_path: '/connectors/google' });

    // Agents with Gmail: athena in, zeus out, each written alone.
    await m.press(document.querySelector('[data-choose-agents="gmail"]'), 'Choose');
    await m.until(() => document.querySelector('[data-agent-choice="athena"]') !== null, 'the agents dialog');
    await m.press(document.querySelector('[data-agent-choice="athena"] [role="switch"]'), 'athena');
    await m.press(document.querySelector('[data-agent-choice="zeus"] [role="switch"]'), 'zeus');
    await m.press(document.querySelector('[data-google-agents-save]'), 'Save');
    await m.until(() => m.calls.filter((c) => c.method === 'PATCH').length === 2, 'two agents written');
    const patches = m.calls.filter((c) => c.method === 'PATCH').map((c) => [c.url, c.body]);
    assert.deepEqual(patches, [
      ['/api/ui/agents/athena/config', { mcp_servers: ['google-gmail-01234567'] }],
      ['/api/ui/agents/zeus/config', { mcp_servers: [] }],
    ]);

    // A plugin's grant, withdrawn after a confirmation.
    assert.match(document.querySelector('[data-plugin-grant="timon-mail"]')?.textContent ?? '', /gmail\.readonly, gmail\.compose/);
    await m.press(document.querySelector('[data-plugin-grant="timon-mail"] button'), 'Withdraw');
    await m.until(() => /No plugin has access/.test(m.text()), 'the grant gone');
    assert.match(m.confirmed.at(-1) ?? '', /Withdraw rom@example\.com from timon-mail/);

    // Disconnect: confirmed, then back to the list even when Google could not be reached.
    await m.press(document.querySelector('[data-google-disconnect]'), 'Disconnect');
    await m.until(() => m.moves.includes('/connectors/google'), 'back to the list');
    assert.match(m.confirmed.at(-1) ?? '', /Disconnect rom@example\.com\?/);
    assert.ok(m.calls.some((c) => c.method === 'DELETE' && c.url === '/api/ui/google/accounts/0123456789abcdef'));
  } finally {
    await m.unmount();
  }
});

test('a daemon without plugin grants: the Plugins section is not shown', async () => {
  const m = await mount((call) => {
    if (call.url === '/api/ui/google/accounts') return Response.json({ connector: READY, accounts: [account()] });
    if (call.url === '/api/ui/agents') return Response.json({ agents: [] });
    return undefined;
  });
  try {
    await m.render('account=0123456789abcdef');
    await m.until(() => document.querySelector('[data-google-disconnect]') !== null && m.calls.some((c) => c.url.endsWith('/plugins')), 'the account view');
    await m.until(() => true, 'the plugins answer');
    assert.ok(!document.querySelector('section[aria-label="Plugins"]'));
  } finally {
    await m.unmount();
  }
});

test('a plugin\'s request: shown with its plugin, account and scopes; only Authorize reaches Google', async () => {
  const request = { plugin: { id: 'timon-mail', name: 'Tmail' }, email: 'rom@example.com', account: null, scopes: ['openid', 'gmail.readonly', 'gmail.compose', 'calendar.events.readonly'] };
  const m = await mount((call) => {
    if (call.url === '/api/ui/google/accounts') return Response.json({ connector: READY, accounts: [] });
    if (call.url === '/api/ui/google/consents/req-1' && call.method === 'GET') return Response.json(request);
    if (call.url === '/api/ui/google/consents/req-1' && call.method === 'POST') {
      return Response.json({ authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=p', remote: false });
    }
    if (call.url === '/api/ui/google/consents/req-3' && call.method === 'POST') return Response.json({ authorize_url: null, remote: false });
    if (call.url === '/api/ui/google/consents/req-3') return Response.json({ ...request, remote: true });
    if (call.url === '/api/ui/google/consents/req-2' && call.method === 'DELETE') return Response.json({ ok: true });
    if (call.url === '/api/ui/google/consents/req-2') return Response.json(request);
    return undefined;
  });
  try {
    await m.render('consent=req-1');
    await m.until(() => document.querySelector('[data-consent-authorize]') !== null, 'the request');
    assert.match(m.text(), /Tmail asks for a Google account/);
    assert.match(m.text(), /rom@example\.com/);
    assert.match(document.querySelector('[data-consent-service="gmail"]')?.textContent ?? '', /gmail\.readonly, gmail\.compose/);
    assert.match(document.querySelector('[data-consent-service="calendar"]')?.textContent ?? '', /calendar\.events\.readonly/);
    assert.equal(m.opened.length, 0, 'nothing reaches Google before the answer');
    await m.press(document.querySelector('[data-consent-authorize]'), 'Authorize');
    await m.until(() => m.opened.length === 1, 'Google\'s consent');
    assert.equal(m.opened[0], 'https://accounts.google.com/o/oauth2/v2/auth?state=p');
    assert.deepEqual(m.calls.find((c) => c.method === 'POST')!.body, { return_path: '/connectors/google' });

    await m.render('consent=req-2');
    await m.until(() => document.querySelector('[data-plugin-consent="timon-mail"] [data-consent-decline]') !== null, 'the second request');
    await m.press(document.querySelector('[data-consent-decline]'), 'Decline');
    await m.until(() => m.calls.some((c) => c.method === 'DELETE' && c.url === '/api/ui/google/consents/req-2'), 'the refusal');
    assert.equal(m.opened.length, 1, 'declining opens nothing');

    // Google had already granted it all: the grant is set, nothing opens, back to the accounts.
    await m.render('consent=req-3');
    await m.until(() => document.querySelector('[data-google-remote]') !== null, 'the remote warning');
    const before = m.moves.length;
    await m.press(document.querySelector('[data-consent-authorize]'), 'Authorize');
    await m.until(() => m.moves.length > before, 'back to the list');
    assert.equal(m.opened.length, 1, 'no consent to open');

    await m.render('consent=expired');
    await m.until(() => document.querySelector('[data-plugin-consent="gone"]') !== null, 'the expired request');
  } finally {
    await m.unmount();
  }
});

test('the Connectors tab row matches its name and services, in English and in the viewer\'s words', async () => {
  const { googleRowMatches } = await import('./connector-row');
  for (const q of ['', 'goo', 'GMAIL', 'drive', 'Calendar']) assert.equal(googleRowMatches(q), true, q);
  assert.equal(googleRowMatches('github'), false);
});

