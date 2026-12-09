/**
 * Pairing the Chrome extension from the web app: the id rule, the message the
 * extension gets, and that a token is never kept or shown.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  actionOf, authorizeExtension, extensionIdFromSearch, getProfiles, isExtensionId, listExtensionTokens, needsConnectCard, sendPairToken, setAutonomy, setEverywhere,
} from './pairing';

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const g = globalThis as Record<string, unknown>;

async function withGlobals(env: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, g[key]]));
  for (const [key, value] of Object.entries(env)) Object.defineProperty(g, key, { value, configurable: true, writable: true });
  try { await run(); } finally {
    for (const [key, value] of Object.entries(saved)) Object.defineProperty(g, key, { value, configurable: true, writable: true });
  }
}

test('an extension id is 32 letters from a to p', () => {
  assert.equal(isExtensionId(ID), true);
  assert.equal(isExtensionId(ID.slice(1)), false);
  assert.equal(isExtensionId(`${ID.slice(1)}z`), false);
  assert.equal(extensionIdFromSearch(`?extension_id=${ID}`), ID);
  assert.equal(extensionIdFromSearch('?extension_id=nope'), '');
  assert.equal(extensionIdFromSearch(''), '');
});

test('without chrome.runtime the hand-over says so', async () => {
  await withGlobals({ chrome: undefined }, async () => {
    assert.equal(await sendPairToken(ID, 'tcx_secret', 'http://localhost'), 'unavailable');
  });
});

test('authorize posts the id, sends the token to the extension and returns none of it', async () => {
  const sent: unknown[] = [];
  const calls: { url: string; body: unknown }[] = [];
  const chrome = { runtime: {
    lastError: undefined,
    sendMessage: (id: string, message: unknown, cb: (r?: unknown) => void) => { sent.push([id, message]); cb({ ok: true }); },
  } };
  const fetchStub = async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ id: 'x', token: 'tcx_secret', base_url: 'http://127.0.0.1:3200' }), { status: 201 });
  };
  await withGlobals({ chrome, fetch: fetchStub, location: { origin: 'http://localhost:3000' } }, async () => {
    const result = await authorizeExtension({ extensionId: ID, name: '  Laptop ' });
    assert.deepEqual(result, { ok: true });
  });
  assert.deepEqual(calls, [{ url: '/api/ui/chrome-extension/authorize', body: { extension_id: ID, name: 'Laptop' } }]);
  assert.deepEqual(sent, [[ID, { type: 'timon-pair', token: 'tcx_secret', base_url: 'http://127.0.0.1:3200' }]]);
});

test('an absent extension (lastError) is reported, not thrown', async () => {
  const chrome = { runtime: {
    lastError: { message: 'Could not establish connection' },
    sendMessage: (_id: string, _m: unknown, cb: (r?: unknown) => void) => { cb(undefined); },
  } };
  await withGlobals({ chrome }, async () => {
    assert.equal(await sendPairToken(ID, 'tcx_secret', 'http://localhost'), 'no_extension');
  });
});

test('an invalid id never reaches the daemon', async () => {
  let called = false;
  await withGlobals({ fetch: async () => { called = true; return new Response('{}'); } }, async () => {
    assert.deepEqual(await authorizeExtension({ extensionId: 'bad', name: '' }), { ok: false, reason: 'invalid_id' });
  });
  assert.equal(called, false);
});

test('the list hides revoked tokens', async () => {
  const rows = [
    { id: 'a', name: 'A', extension_id: ID, created_at: 1, last_seen_at: null, revoked_at: null },
    { id: 'b', name: 'B', extension_id: ID, created_at: 1, last_seen_at: null, revoked_at: 5 },
  ];
  await withGlobals({ fetch: async () => new Response(JSON.stringify({ tokens: rows })) }, async () => {
    assert.deepEqual((await listExtensionTokens())?.map((r) => r.id), ['a']);
  });
});

test('an extension refusal with a reason is reported as that reason', async () => {
  for (const [reason, expected] of [['verify', 'rejected_verify'], ['existing', 'rejected_existing'], ['origin', 'rejected_origin'], ['unreachable', 'rejected_unreachable'], ['whatever', 'rejected']] as const) {
    const chrome = { runtime: { lastError: undefined, sendMessage: (_id: string, _m: unknown, cb: (r?: unknown) => void) => cb({ ok: false, reason }) } };
    await withGlobals({ chrome }, async () => {
      assert.equal(await sendPairToken(ID, 'tcx_secret', 'http://127.0.0.1:3000'), expected);
    });
  }
});

// ── The one screen ──

const row = (state: 'connected' | 'paired' | 'installed' | 'not_installed', extra: { adding?: boolean; failed?: 'open' | 'timeout' | null } = {}) => ({ state, adding: false, failed: null, ...extra });

test('each profile carries one action, chosen from its state alone', () => {
  assert.equal(actionOf(row('not_installed')), 'add');
  assert.equal(actionOf(row('installed')), 'pair');
  assert.equal(actionOf(row('not_installed', { adding: true })), 'waiting');
  assert.equal(actionOf(row('not_installed', { failed: 'timeout' })), 'retry');
  assert.equal(actionOf(row('connected')), null, 'nothing to do once connected');
  assert.equal(actionOf(row('paired')), null);
  assert.equal(actionOf(row('connected', { adding: true })), null, 'a connected row never shows a stale wait');
});

test('the home card shows only while nothing is connected, and not before the list was read', () => {
  const profile = (state: 'connected' | 'paired' | 'installed' | 'not_installed') => ({ id: state, browser: 'Chrome', name: 'a', email: '', state, adding: false, failed: null, autonomy: null });
  assert.equal(needsConnectCard(null), false);
  assert.equal(needsConnectCard([]), true);
  assert.equal(needsConnectCard([profile('not_installed'), profile('installed')]), true);
  assert.equal(needsConnectCard([profile('not_installed'), profile('paired')]), false);
  assert.equal(needsConnectCard([profile('connected')]), false);
});

test('switching the agents on sends the consent only when it was given, and tells when the daemon asks for it', async () => {
  const bodies: unknown[] = [];
  const fake = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { enabled: boolean; consent?: boolean };
    bodies.push(body);
    if (body.enabled && body.consent !== true) return new Response(JSON.stringify({ code: 'consent_required' }), { status: 400 });
    return new Response(JSON.stringify({ enabled: body.enabled, consented_at: 1 }), { status: 200 });
  };
  await withGlobals({ fetch: fake }, async () => {
    assert.deepEqual(await setAutonomy(true, false), { ok: false, consentRequired: true });
    assert.deepEqual(await setAutonomy(true, true), { ok: true, state: { enabled: true, consented_at: 1 } });
    assert.deepEqual(await setAutonomy(false, false), { ok: true, state: { enabled: false, consented_at: 1 } });
  });
  assert.deepEqual(bodies, [{ enabled: true }, { enabled: true, consent: true }, { enabled: false }]);
});

test('an unreadable profile list is null, never an empty list that would show the card by mistake', async () => {
  await withGlobals({ fetch: async () => new Response('{}', { status: 502 }) }, async () => { assert.equal(await getProfiles(), null); });
  await withGlobals({ fetch: async () => new Response('{"profiles":3}', { status: 200 }) }, async () => { assert.equal(await getProfiles(), null); });
});

test('the connect screen never asks for an extension id, the manual form is folded under Advanced', () => {
  const dir = new URL('../../plugins-client/chrome-extension/', import.meta.url);
  const panel = readFileSync(new URL('connect-chrome.tsx', dir), 'utf8');
  assert.doesNotMatch(panel, /isExtensionId|extensionId|<input[^>]*type="text"|idLabel/, 'no id to type on the one screen');
  const settings = readFileSync(new URL('settings.tsx', dir), 'utf8');
  const advanced = settings.indexOf('<details');
  assert.ok(advanced > settings.indexOf('<ConnectChromePanel />'), 'the connect screen comes first');
  assert.ok(settings.indexOf("chromeExtension.authorize.idLabel") > advanced, 'the id field is inside the folded Advanced section');
  assert.doesNotMatch(settings, /createPairingCode|chromeExtension\.code\./, 'the one-time code is no longer under Advanced');
  assert.match(settings.slice(advanced), /<TokenList/, 'the tokens to revoke stay under Advanced');
});

test('the requests to approve and the one-time code sit in the same block, at the top of the connect screen', () => {
  const dir = new URL('../../plugins-client/chrome-extension/', import.meta.url);
  const block = readFileSync(new URL('connect-browser.tsx', dir), 'utf8');
  assert.ok(block.indexOf('<PairRequests />') > 0 && block.indexOf('<PairRequests />') < block.indexOf('<CodeSteps />'), 'requests first, then the code steps');
  assert.match(block, /createPairingCode/);
  assert.match(block, /code\.baseUrl/, 'the address shown is the daemon\'s own');
  assert.match(block, /clipboard\.writeText/, 'each value can be copied');
  const panel = readFileSync(new URL('connect-chrome.tsx', dir), 'utf8');
  const render = panel.indexOf('<ConnectBrowserBlock');
  assert.ok(render > 0 && render < panel.indexOf('<EverywhereBox everywhere') && render < panel.indexOf('<AutonomySwitch profiles'), 'the block comes before the rest');
  assert.doesNotMatch(panel.slice(render), /<PairRequests \/>[\s\S]*<AutonomySwitch profiles=\{view/, 'no second request list on the screen');
});

test('add to all my profiles: POST to add, DELETE to remove, null when the daemon refuses (no store id yet)', async () => {
  const seen: string[] = [];
  const fake = async (url: unknown, init?: RequestInit) => {
    seen.push(`${init?.method} ${String(url)}`);
    return init?.method === 'POST' ? new Response('{"code":"no_extension_source"}', { status: 409 }) : new Response('{"available":true,"placed":false,"browsers":[]}', { status: 200 });
  };
  await withGlobals({ fetch: fake }, async () => {
    assert.equal(await setEverywhere(true), null);
    assert.deepEqual(await setEverywhere(false), { available: true, placed: false, browsers: [] });
  });
  assert.deepEqual(seen, ['POST /api/ui/chrome-extension/everywhere', 'DELETE /api/ui/chrome-extension/everywhere']);
});

test('a daemon that does not report the offer yet reads as "not available", never as placed', async () => {
  const body = { profiles: [], install: { store: false, url: 'x' } };
  await withGlobals({ fetch: async () => new Response(JSON.stringify(body), { status: 200 }) }, async () => {
    assert.deepEqual((await getProfiles())?.everywhere, { available: false, placed: false, browsers: [] });
  });
});

test('the main button is disabled with the publication notice while no store id exists, and removal appears only once placed', () => {
  const dir = new URL('../../plugins-client/chrome-extension/', import.meta.url);
  const panel = readFileSync(new URL('connect-chrome.tsx', dir), 'utf8');
  assert.match(panel, /disabled=\{!everywhere\.available \|\| busy \|\| everywhere\.placed\}/);
  assert.match(panel, /\{!everywhere\.available && <p[^>]*>\{t\('chromeExtension\.connect\.everywhere\.unavailable'\)\}/);
  assert.match(panel, /\{everywhere\.placed && \(\s*<Button/);
  const locale = JSON.parse(readFileSync(new URL('../../locales/en/chromeExtension.json', import.meta.url), 'utf8')) as { chromeExtension: { connect: { everywhere: Record<string, string> } } };
  assert.match(locale.chromeExtension.connect.everywhere.unavailable!, /Chrome Web Store/);
  assert.match(locale.chromeExtension.connect.everywhere.intro!, /enable the extension in each profile/);
  assert.match(locale.chromeExtension.connect.everywhere.removeHint!, /already installed stays/);
});
