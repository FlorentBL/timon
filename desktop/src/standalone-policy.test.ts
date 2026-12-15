import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ASKED_PERMISSIONS, STANDALONE_APP_CHANNELS, STANDALONE_BADGE_MAX, STANDALONE_NOTIFY_BODY_MAX, STANDALONE_PERMISSIONS, STANDALONE_TITLE_MAX,
  badgeLabel, countBadgeSvg, effectivePermissions, needsAnswer, parseBadgeRequest, parseMailHandler, parseMailHandlerRequest,
  parseNotifyRequest, parseStandaloneBounds, parseStandaloneGrants, readStandaloneAppInfo, readStandaloneAppList, rememberStandaloneBounds,
  serializeMailHandler, serializeStandaloneBounds, serializeStandaloneGrants, standaloneNavigation, standalonePlacement,
  standaloneWebPermission, standaloneWindowTitle, standaloneWindowUrl,
  unityLauncherEntryArgs, windowsAppDetails, withLinuxIdentity, type LinuxIdentity,
} from './standalone-policy.js';

const daemon = await import(new URL('../../orchestrator/src/standalone-apps/format.ts', import.meta.url).href) as typeof import('../../orchestrator/src/standalone-apps/format.js');
const web = await import(new URL('../../app/src/lib/standalone-app.ts', import.meta.url).href) as typeof import('../../app/src/lib/standalone-app.js');

const ID = 'app_0123456789abcdef';

test('an app window\'s preload invokes exactly its own channels, none of Timon\'s windows\'', () => {
  const preload = readFileSync(new URL('./standalone-preload.cts', import.meta.url), 'utf8');
  const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(invoked, Object.values(STANDALONE_APP_CHANNELS).sort());
  // What it hears: the two pushes the main process sends to every window.
  const heard = [...new Set([...preload.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((match) => match[1]))].sort();
  assert.deepEqual(heard, ['timon:ui-zoom-changed', 'timon:window-frame-changed']);
  assert.doesNotMatch(preload, /ipcRenderer\.(send|sendSync|postMessage)\b/);
});
const OTHER = 'app_fedcba9876543210';
const ORIGIN = 'http://127.0.0.1:3000';
const LOGO = 'data:image/png;base64,iVBORw0KGgo=';

test('the vocabulary and bounds are the daemon\'s and the window\'s', () => {
  assert.deepEqual([...STANDALONE_PERMISSIONS], [...daemon.STANDALONE_PERMISSIONS]);
  assert.deepEqual([...STANDALONE_PERMISSIONS], [...web.STANDALONE_PERMISSIONS]);
  assert.equal(STANDALONE_BADGE_MAX, web.STANDALONE_BADGE_MAX);
  assert.equal(STANDALONE_TITLE_MAX, web.STANDALONE_TITLE_MAX);
  assert.equal(STANDALONE_NOTIFY_BODY_MAX, web.STANDALONE_NOTIFY_BODY_MAX);
});

const answer = (overrides: Record<string, unknown> = {}, plugin: Record<string, unknown> = {}) => ({
  eligible: [{ pluginId: 'acme-mail', label: 'Mail', defaultName: 'Acme Mail', pagePath: '/acme-mail/inbox', permissions: ['badge', 'notifications', 'bogus'], minSize: { width: 480, height: 360 }, icon: null, ...plugin }],
  apps: [
    { id: OTHER, pluginId: 'other', name: 'Other', logo: null, available: true, updatedAt: 1 },
    { id: ID, pluginId: 'acme-mail', name: 'Acme Mail', logo: LOGO, createdAt: 1797062400000, updatedAt: 1797062400000, link: 'timon://app/x', windowRoute: '/standalone/x', available: true, ...overrides },
  ],
});

test('an app is read from the person\'s own answer, its permissions from its plugin\'s manifest only', () => {
  assert.deepEqual(readStandaloneAppInfo(answer(), ID), {
    id: ID, pluginId: 'acme-mail', name: 'Acme Mail', logo: LOGO, updatedAt: 1797062400000, available: true,
    pagePath: '/acme-mail/inbox', declared: ['notifications', 'badge'], minSize: { width: 480, height: 360 },
  });
  // Not one of this person's apps, or no answer to read.
  assert.equal(readStandaloneAppInfo(answer(), 'app_aaaaaaaaaaaaaaaa'), null);
  assert.equal(readStandaloneAppInfo({ error: 'unauthorized' }, ID), null);
  assert.equal(readStandaloneAppInfo(answer(), '../etc'), null);
  // A name the daemon would never have stored, a logo that is not an image address.
  assert.equal(readStandaloneAppInfo(answer({ name: 'a/b' }), ID), null);
  assert.equal(readStandaloneAppInfo(answer({ logo: 'https://example.com/x.png' }), ID)?.logo, null);
  // The plugin is off, or no longer offers the app: no page, no permission.
  for (const unavailable of [answer({ available: false }), answer({}, { pluginId: 'someone-else' }), answer({}, { pagePath: '//evil' })]) {
    const info = readStandaloneAppInfo(unavailable, ID);
    assert.equal(info?.available, false);
    assert.equal(info?.pagePath, null);
    assert.deepEqual(info?.declared, []);
  }
});

test('the daemon\'s whole list gives each app\'s id, name and logo, skipping what does not read', () => {
  const list = readStandaloneAppList({ eligible: [], apps: [...answer().apps, { id: 'nope', name: 'x', pluginId: 'p' }, { id: OTHER.replace('f', 'e'), name: 'CON', pluginId: 'p' }] });
  assert.deepEqual(list, [{ id: OTHER, name: 'Other', logo: null }, { id: ID, name: 'Acme Mail', logo: LOGO }]);
  assert.equal(readStandaloneAppList('nope'), null);
});

test('notifications wait for the person\'s answer; a badge, a tray icon and staying on top only for the manifest', () => {
  assert.deepEqual([...ASKED_PERMISSIONS], ['notifications']);
  const declared = ['notifications', 'badge', 'tray'] as const;
  assert.deepEqual([...effectivePermissions(declared, undefined)].sort(), ['badge', 'tray']);
  assert.deepEqual([...effectivePermissions(declared, { notifications: 'granted' })].sort(), ['badge', 'notifications', 'tray']);
  assert.deepEqual([...effectivePermissions(declared, { notifications: 'denied' })].sort(), ['badge', 'tray']);
  // Allowed once, then removed from the manifest: gone.
  assert.deepEqual([...effectivePermissions(['badge'], { notifications: 'granted' })], ['badge']);
  assert.equal(needsAnswer('notifications', declared, undefined), true);
  assert.equal(needsAnswer('notifications', declared, { notifications: 'denied' }), false, 'a refusal is not asked again');
  assert.equal(needsAnswer('notifications', ['badge'], undefined), false, 'never asked for what the manifest does not declare');
  assert.equal(needsAnswer('badge', declared, undefined), false);
});

test('the answers survive a round trip and nothing else does', () => {
  const grants = parseStandaloneGrants({
    version: 1,
    apps: { [ID]: { notifications: 'granted', badge: 'granted' }, [OTHER]: { notifications: 'maybe' }, '../x': { notifications: 'granted' } },
  });
  assert.deepEqual([...grants], [[ID, { notifications: 'granted' }], [OTHER, {}]]);
  assert.deepEqual(parseStandaloneGrants(JSON.parse(serializeStandaloneGrants(grants))), grants);
  assert.equal(parseStandaloneGrants({ version: 2, apps: {} }).size, 0);
  assert.equal(parseStandaloneGrants(null).size, 0);
});

test('the window stays on its app, signs in where it stands, and sends the rest away', () => {
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${ID}`, ORIGIN, ID), { kind: 'allow' });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${ID}#top`, ORIGIN, ID), { kind: 'allow' });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/login?next=%2Fstandalone%2F${ID}`, ORIGIN, ID), { kind: 'allow' });
  // Another app's window, or any page of the interface: Timon opens it.
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${OTHER}`, ORIGIN, ID), { kind: 'timon', route: `/standalone/${OTHER}` });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/acme-mail/inbox?m=1#x`, ORIGIN, ID), { kind: 'timon', route: '/acme-mail/inbox?m=1' });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${ID}/x`, ORIGIN, ID), { kind: 'timon', route: `/standalone/${ID}/x` });
  // A plugin's `ctx.navigate` (a load of the page): "Open Plugins", "Open Agents" go to Timon's window.
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/plugins`, ORIGIN, ID), { kind: 'timon', route: '/plugins' });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/agents?agent=mail`, ORIGIN, ID), { kind: 'timon', route: '/agents?agent=mail' });
  // The app's own page with a query (a `mailto` handed over) stays in its window.
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${ID}?mailto=mailto%3Aa%40b.c`, ORIGIN, ID), { kind: 'allow' });
  // Another origin: the system's browser for the web, nothing for the rest.
  assert.deepEqual(standaloneNavigation('https://example.com/a', ORIGIN, ID), { kind: 'external', url: 'https://example.com/a' });
  assert.deepEqual(standaloneNavigation(`http://127.0.0.1:3001/standalone/${ID}`, ORIGIN, ID), { kind: 'external', url: `http://127.0.0.1:3001/standalone/${ID}` });
  assert.deepEqual(standaloneNavigation('file:///etc/passwd', ORIGIN, ID), { kind: 'block' });
  assert.deepEqual(standaloneNavigation('javascript:alert(1)', ORIGIN, ID), { kind: 'block' });
  assert.deepEqual(standaloneNavigation('not a url', ORIGIN, ID), { kind: 'block' });
  assert.deepEqual(standaloneNavigation(`${ORIGIN}/standalone/${ID}`, '', ID), { kind: 'block' });
});

test('an app\'s window gets the clipboard write of the interface and the notifications it was allowed, nothing more', () => {
  const asker = { isMainFrame: true, origin: `${ORIGIN}/standalone/${ID}`, windowOrigin: ORIGIN };
  const none = new Set<never>();
  assert.equal(standaloneWebPermission(asker, 'clipboard-sanitized-write', none), true);
  assert.equal(standaloneWebPermission(asker, 'notifications', none), false);
  assert.equal(standaloneWebPermission(asker, 'notifications', new Set(['notifications'] as const)), true);
  for (const permission of ['media', 'clipboard-read', 'fullscreen', 'geolocation', 'openExternal', 'pointerLock', 'display-capture']) {
    assert.equal(standaloneWebPermission(asker, permission, new Set(STANDALONE_PERMISSIONS)), false, permission);
  }
  // A frame, or another origin, gets nothing.
  assert.equal(standaloneWebPermission({ ...asker, isMainFrame: false }, 'clipboard-sanitized-write', none), false);
  assert.equal(standaloneWebPermission({ ...asker, origin: 'https://example.com' }, 'clipboard-sanitized-write', none), false);
  assert.equal(standaloneWebPermission({ ...asker, origin: 'data:text/html,x' }, 'clipboard-sanitized-write', none), false);
  assert.equal(standaloneWebPermission({ ...asker, windowOrigin: '' }, 'clipboard-sanitized-write', none), false);
});

test('the bridge takes a count and a notification of the page\'s own bounds, nothing else', () => {
  assert.equal(parseBadgeRequest({ count: 0 }), 0);
  assert.equal(parseBadgeRequest({ count: 9999 }), 9999);
  for (const bad of [{ count: 10_000 }, { count: -1 }, { count: 1.5 }, { count: Number.NaN }, { count: '3' }, { count: 3, extra: 1 }, 3, null, undefined, []]) {
    assert.equal(parseBadgeRequest(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(parseNotifyRequest({ title: 'New mail', body: 'From Ada\r\nHello\u0007there' }), { title: 'New mail', body: 'From Ada\nHello there' });
  assert.deepEqual(parseNotifyRequest({ title: ' Hi ', body: '   ' }), { title: 'Hi' });
  assert.deepEqual(parseNotifyRequest({ title: 'x'.repeat(STANDALONE_TITLE_MAX) }), { title: 'x'.repeat(STANDALONE_TITLE_MAX) });
  for (const bad of [
    { title: '' }, { title: '   ' }, { title: 'a\nb' }, { title: 'x'.repeat(STANDALONE_TITLE_MAX + 1) }, { title: 'a', body: 'x'.repeat(STANDALONE_NOTIFY_BODY_MAX + 1) },
    { title: 'a', icon: 'file:///etc/passwd' }, { title: 'a', body: 3 }, { body: 'b' }, 'a', null,
  ]) {
    assert.equal(parseNotifyRequest(bad), null, JSON.stringify(bad));
  }
});

test('the window title is one bounded line, the app\'s name when the page leaves none', () => {
  assert.equal(standaloneWindowTitle('Inbox — Acme Mail', 'Acme Mail'), 'Inbox — Acme Mail');
  assert.equal(standaloneWindowTitle('  a\n\tb  ', 'Acme Mail'), 'a b');
  assert.equal(standaloneWindowTitle(' \u0000 ', 'Acme Mail'), 'Acme Mail');
  assert.equal([...standaloneWindowTitle('é'.repeat(1000), 'A')].length, 187); // french-ok: an accented letter proves the bound counts code points
});

test('the badge reads the count up to 99, and its overlay is drawn from digits only', () => {
  assert.equal(badgeLabel(0), null);
  assert.equal(badgeLabel(-3), null);
  assert.equal(badgeLabel(1), '1');
  assert.equal(badgeLabel(99), '99');
  assert.equal(badgeLabel(100), '99+');
  assert.match(countBadgeSvg('7'), /^<svg [^>]*>.*>7<\/text><\/svg>$/);
  assert.doesNotMatch(countBadgeSvg('<script>'), /script/);
});

test('a Windows window gets the app\'s identity, and pinning it relaunches the app\'s link', () => {
  const link = `timon://app/${ID}?window=1`;
  assert.deepEqual(windowsAppDetails({
    appUserModelId: `com.timon.app.${ID}`, name: 'Acme Mail', link, icon: 'C:\\Users\\a\\Timon\\app-icons\\x.ico',
    command: { file: 'C:\\Program Files\\Timon\\Timon.exe', args: [] },
  }), {
    appId: `com.timon.app.${ID}`, appIconPath: 'C:\\Users\\a\\Timon\\app-icons\\x.ico', appIconIndex: 0,
    relaunchCommand: `"C:\\Program Files\\Timon\\Timon.exe" ${link}`, relaunchDisplayName: 'Acme Mail',
  });
  // From the sources: Electron and the script; no icon written yet.
  const dev = windowsAppDetails({ appUserModelId: 'id', name: 'A', link, icon: null, command: { file: 'C:\\e\\electron.exe', args: ['C:\\my repo\\dist\\main.js'] } });
  assert.equal(dev.relaunchCommand, `"C:\\e\\electron.exe" "C:\\my repo\\dist\\main.js" ${link}`);
  assert.equal(dev.appIconPath, undefined);
});

test('a Linux window is made under the app\'s class, and the shell gets its own back, even on a throw', () => {
  let current: LinuxIdentity = { name: 'timon-desktop', desktop: 'timon-desktop.desktop' };
  const seen: LinuxIdentity[] = [];
  const access = { get: () => current, set: (value: LinuxIdentity) => { current = value; } };
  const made = withLinuxIdentity({ name: `timon-app-${ID}`, desktop: `timon-app-${ID}.desktop` }, access, () => { seen.push(current); return 'window'; });
  assert.equal(made, 'window');
  assert.deepEqual(seen, [{ name: `timon-app-${ID}`, desktop: `timon-app-${ID}.desktop` }]);
  assert.deepEqual(current, { name: 'timon-desktop', desktop: 'timon-desktop.desktop' });
  assert.throws(() => withLinuxIdentity({ name: 'x', desktop: undefined }, access, () => { throw new Error('no window'); }), /no window/);
  assert.deepEqual(current, { name: 'timon-desktop', desktop: 'timon-desktop.desktop' });
});

test('each app\'s window opens where it was, on a display still there, never under its minimum', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(standalonePlacement(null, [display], null), { width: 1100, height: 760, maximized: false });
  assert.deepEqual(standalonePlacement(null, [{ x: 0, y: 0, width: 1024, height: 600 }], { width: 480, height: 360 }), { width: 1024, height: 600, maximized: false });
  assert.deepEqual(standalonePlacement(null, [display], { width: 1400, height: 900 }), { width: 1400, height: 900, maximized: false });
  const saved = { bounds: { x: 100, y: 80, width: 600, height: 400 }, maximized: true };
  assert.deepEqual(standalonePlacement(saved, [display], null), { width: 600, height: 400, x: 100, y: 80, maximized: true });
  // Its display was unplugged: the size stays, the system places it.
  assert.deepEqual(standalonePlacement({ ...saved, bounds: { ...saved.bounds, x: 4000 } }, [display], null), { width: 600, height: 400, maximized: true });
  // The manifest now asks for more than the remembered size.
  assert.deepEqual(standalonePlacement(saved, [display], { width: 800, height: 600 }), { width: 800, height: 600, maximized: true });
});

test('the places are kept per app, bounded, and an entry that does not read is forgotten', () => {
  const entry = { bounds: { x: 1, y: 2, width: 640, height: 480 }, maximized: false };
  let all = parseStandaloneBounds({ version: 1, apps: { [ID]: entry, [OTHER]: { bounds: { x: 0, y: 0, width: 10, height: 10 } }, nope: entry } });
  assert.deepEqual([...all], [[ID, entry]]);
  all = rememberStandaloneBounds(all, OTHER, { ...entry, maximized: true });
  all = rememberStandaloneBounds(all, ID, entry);
  assert.deepEqual([...all.keys()], [OTHER, ID]);
  assert.deepEqual(parseStandaloneBounds(JSON.parse(serializeStandaloneBounds(all))), all);
  for (let i = 0; i < 80; i++) all = rememberStandaloneBounds(all, `app_${String(i).padStart(16, '0')}`, entry);
  assert.equal(all.size, 64);
  assert.equal(all.has(ID), false, 'the oldest went first');
  assert.equal(parseStandaloneBounds({ version: 2, apps: {} }).size, 0);
});

test('a Linux launcher\'s badge is a Unity signal naming the app\'s own entry, on a valid object path', () => {
  assert.deepEqual(unityLauncherEntryArgs(`timon-app-${ID}`, 3), [
    'emit', '--session', '--object-path', `/com/timon/LauncherEntry/timon_app_${ID}`,
    '--signal', 'com.canonical.Unity.LauncherEntry.Update', `application://timon-app-${ID}.desktop`,
    "{'count': <int64 3>, 'count-visible': <true>}",
  ]);
  assert.equal(unityLauncherEntryArgs(`timon-app-${ID}`, 0).at(-1), "{'count': <int64 0>, 'count-visible': <false>}");
  assert.equal(unityLauncherEntryArgs(`timon-app-${ID}`, Number.NaN).at(-1), "{'count': <int64 0>, 'count-visible': <false>}");
  assert.equal(unityLauncherEntryArgs(`timon-app-${ID}`, 1e9).at(-1), "{'count': <int64 9999>, 'count-visible': <true>}");
});

test('the email app is one app id, turned on or off by { enabled }, and its link reaches the page as ?mailto=', () => {
  assert.equal(parseMailHandler(JSON.parse(serializeMailHandler(ID))), ID);
  for (const bad of [null, {}, { version: 1 }, { version: 2, appId: ID }, { version: 1, appId: 'app_x' }, { version: 1, appId: ID, extra: 1 }, [ID]]) {
    assert.equal(parseMailHandler(bad), null, JSON.stringify(bad));
  }
  assert.throws(() => serializeMailHandler('../x'));
  assert.equal(parseMailHandlerRequest({ enabled: true }), true);
  assert.equal(parseMailHandlerRequest({ enabled: false }), false);
  for (const bad of [true, null, {}, { enabled: 'yes' }, { enabled: true, appId: ID }]) assert.equal(parseMailHandlerRequest(bad), null);

  const ORIGIN = 'http://127.0.0.1:3000';
  assert.equal(standaloneWindowUrl(ORIGIN, ID), `${ORIGIN}/standalone/${ID}`);
  const mail = 'mailto:ada@example.org?subject=Hi&body=a%20b#x';
  const url = new URL(standaloneWindowUrl(ORIGIN, ID, mail));
  assert.equal(url.pathname, `/standalone/${ID}`);
  assert.equal(url.hash, '', 'the link stays whole inside its parameter');
  assert.equal(url.searchParams.get('mailto'), mail, 'what the page reads back is the link as given');
  assert.deepEqual(standaloneNavigation(url.href, ORIGIN, ID), { kind: 'allow' });
});
