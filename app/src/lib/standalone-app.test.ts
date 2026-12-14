/**
 * The window of a standalone app, without React: the copies of the frozen
 * formats, the reading of `GET /api/standalone-apps` into what the window
 * paints, the sign-in that comes back to the window, and the bounds of what a
 * plugin hands `useStandaloneApp()`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  cleanBadgeCount, cleanNotification, cleanStandaloneTitle, isStandaloneAppId, isStandalonePath, loadStandaloneApp,
  readStandaloneApp, reconnectDelayMs, standaloneAppIdOf, standaloneDocumentTitle, standaloneLoginHref, standaloneWindowRoute,
  STANDALONE_PERMISSIONS,
} from './standalone-app';
import { loginReturnPath } from './auth';
import { safeRoute } from './machines/last-route';

const ID = 'app_0123456789abcdef';
const LOGO = 'data:image/svg+xml;base64,PHN2Zy8+';

function body(overrides: { app?: Record<string, unknown>; eligible?: Record<string, unknown>[] } = {}) {
  return {
    eligible: overrides.eligible ?? [{ pluginId: 'acme-mail', label: 'Acme Mail', defaultName: 'Acme Mail', pagePath: '/acme-mail/inbox', permissions: ['badge', 'notifications'], minSize: null, icon: null }],
    apps: [
      { id: 'app_ffffffffffffffff', pluginId: 'other', name: 'Other', logo: null, available: true },
      { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: LOGO, available: true, link: `timon://app/${ID}`, windowRoute: `/standalone/${ID}`, ...overrides.app },
    ],
  };
}

test('the copies of the frozen formats match the daemon\'s', () => {
  const daemon = readFileSync(join(process.cwd(), '../orchestrator/src/standalone-apps/format.ts'), 'utf8');
  assert.ok(daemon.includes('export const STANDALONE_APP_ID_RE = /^app_[a-z0-9]{16}$/;'), 'the id format moved: copy it here');
  assert.ok(daemon.includes('return `/standalone/${id}`;'), 'the window route moved: copy it here');
  assert.ok(daemon.includes("['notifications', 'badge', 'tray', 'alwaysOnTop'] as const"), 'the permissions moved: copy them here');
  assert.deepEqual([...STANDALONE_PERMISSIONS], ['notifications', 'badge', 'tray', 'alwaysOnTop']);
  assert.equal(standaloneWindowRoute(ID), `/standalone/${ID}`);
  assert.throws(() => standaloneWindowRoute('app_short'));
  assert.equal(isStandaloneAppId(ID), true);
  for (const bad of ['app_0123456789ABCDEF', 'app_0123456789abcde', 'xpp_0123456789abcdef', 7, null]) assert.equal(isStandaloneAppId(bad), false, String(bad));
});

test('only `/standalone/<id>` names an app; every page under `/standalone` is outside the main layout', () => {
  assert.equal(standaloneAppIdOf(`/standalone/${ID}`), ID);
  assert.equal(standaloneAppIdOf(`/standalone/${ID}/`), ID);
  for (const bad of [null, '', '/standalone', `/standalone/${ID}/inbox`, `/standalone/${ID}?x=1`, `//standalone/${ID}`, `/acme/standalone/${ID}`]) {
    assert.equal(standaloneAppIdOf(bad), null, String(bad));
  }
  assert.equal(isStandalonePath('/standalone'), true);
  assert.equal(isStandalonePath(`/standalone/${ID}`), true);
  assert.equal(isStandalonePath('/standalones'), false);
  assert.equal(isStandalonePath('/'), false);
  assert.equal(isStandalonePath(null), false);
});

test('a ready app names its page and keeps only the permissions the daemon knows', () => {
  const state = readStandaloneApp(body({ eligible: [{ pluginId: 'acme-mail', pagePath: '/acme-mail/inbox', permissions: ['badge', 'camera', 'notifications'] }] }), ID);
  assert.deepEqual(state, {
    kind: 'ready',
    app: { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: LOGO },
    pagePath: '/acme-mail/inbox',
    permissions: ['notifications', 'badge'],
  });
});

test('an app that is not offered right now is unavailable; one that is not the person\'s is unknown', () => {
  assert.equal(readStandaloneApp(body({ app: { available: false } }), ID).kind, 'unavailable');
  // Visible to the daemon, but not among the plugins this person may open.
  assert.equal(readStandaloneApp(body({ eligible: [] }), ID).kind, 'unavailable');
  assert.equal(readStandaloneApp(body(), 'app_aaaaaaaaaaaaaaaa').kind, 'unknown');
  assert.equal(readStandaloneApp({}, ID).kind, 'unknown');
  assert.equal(readStandaloneApp(null, ID).kind, 'unknown');
  assert.equal(readStandaloneApp(body({ app: { name: '  ' } }), ID).kind, 'unknown');
});

test('a page path that is not a manifest route leaves nothing to mount', () => {
  for (const pagePath of ['acme', '//evil.example', '/acme/../settings', '/acme?x=1', 'https://evil.example/', '/Acme', '/acme/', '/acme//inbox', '/\\evil']) {
    const state = readStandaloneApp(body({ eligible: [{ pluginId: 'acme-mail', pagePath, permissions: [] }] }), ID);
    assert.equal(state.kind, 'unavailable', pagePath);
  }
});

test('the window paints a logo only as a checked image address', () => {
  for (const logo of ['javascript:alert(1)', 'https://evil.example/logo.png', 'data:text/html;base64,PGh0bWw+', 'data:image/svg+xml,<svg onload=x>', 42]) {
    const state = readStandaloneApp(body({ app: { logo } }), ID);
    assert.equal(state.kind === 'ready' && state.app.logo, null, String(logo));
  }
});

test('the daemon\'s answers become the window\'s states', async () => {
  const answer = (status: number, payload: unknown = {}) => async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  assert.equal((await loadStandaloneApp(ID, answer(200, body()))).kind, 'ready');
  assert.equal((await loadStandaloneApp(ID, answer(401))).kind, 'signed-out');
  assert.equal((await loadStandaloneApp(ID, answer(502))).kind, 'unreachable');
  assert.equal((await loadStandaloneApp(ID, answer(500))).kind, 'unreachable');
  assert.equal((await loadStandaloneApp(ID, answer(404))).kind, 'unknown');
  assert.equal((await loadStandaloneApp(ID, answer(403))).kind, 'unknown');
  assert.equal((await loadStandaloneApp(ID, async () => { throw new TypeError('Failed to fetch'); })).kind, 'unreachable');
  assert.equal((await loadStandaloneApp(ID, async () => new Response('<html>', { status: 200 }))).kind, 'unreachable');
  let asked = 0;
  assert.equal((await loadStandaloneApp('../../api/x', async () => { asked += 1; return new Response('{}'); })).kind, 'unknown');
  assert.equal(asked, 0, 'a malformed id asks the daemon nothing');
});

test('the reconnection tries quickly at first, then every 15 seconds', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 40].map(reconnectDelayMs), [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
  assert.equal(reconnectDelayMs(-1), 1_000);
});

test('a window signs in where it stands and comes back to itself, and only there', () => {
  assert.equal(standaloneLoginHref(ID, true), `/login?reason=expired&next=%2Fstandalone%2F${ID}`);
  assert.equal(standaloneLoginHref(ID, false), `/login?next=%2Fstandalone%2F${ID}`);
  assert.equal(loginReturnPath(`/standalone/${ID}`), `/standalone/${ID}`);
  for (const bad of ['/standalone', `/standalone/${ID}/`, `/standalone/${ID}/x`, `/standalone/${ID}?x=1`, `//standalone/${ID}`, `https://evil.example/standalone/${ID}`, '/standalone/app_x']) {
    assert.equal(loginReturnPath(bad), null, bad);
  }
});

test('a main window never comes back to an app\'s window after a machine switch', () => {
  assert.equal(safeRoute(`/standalone/${ID}`), null);
  assert.equal(safeRoute('/standalone'), null);
  assert.equal(safeRoute('/standalones'), '/standalones');
});

test('what a plugin hands the hook is bounded before it reaches the window or the system', () => {
  assert.equal(standaloneDocumentTitle('My Mail', null), 'My Mail');
  assert.equal(standaloneDocumentTitle('My Mail', 'Inbox'), 'Inbox — My Mail');
  assert.equal(cleanStandaloneTitle('  Inbox\n\t(3) '), 'Inbox (3)');
  assert.equal(cleanStandaloneTitle(''), null);
  assert.equal(cleanStandaloneTitle(null), null);
  assert.equal(cleanStandaloneTitle(12), null);
  // Counted in characters, never cutting a pair of UTF-16 units in two.
  assert.equal([...cleanStandaloneTitle(String.fromCodePoint(0x1f4ec).repeat(300))!].length, 120);
  assert.equal(cleanBadgeCount(3.7), 3);
  assert.equal(cleanBadgeCount(null), 0);
  assert.equal(cleanBadgeCount(-4), 0);
  assert.equal(cleanBadgeCount(1e9), 9_999);
  assert.equal(cleanBadgeCount(Number.NaN), null);
  assert.equal(cleanBadgeCount('3'), null);
  assert.deepEqual(cleanNotification({ title: 'New mail', body: '  From Ada  ' }), { title: 'New mail', body: 'From Ada' });
  assert.deepEqual(cleanNotification({ title: 'New mail', body: '   ' }), { title: 'New mail' });
  assert.equal(cleanNotification({ body: 'no title' }), null);
  assert.equal(cleanNotification('New mail'), null);
  assert.equal(cleanNotification({ title: 'x', body: 'b'.repeat(900) })?.body?.length, 500);
});
