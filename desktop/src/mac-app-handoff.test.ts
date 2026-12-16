import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAC_APP_HANDOFF_MAX_BYTES, TIMON_ROUTE_FLAG, handoffCookies, isQuitHandoff, isRereadHandoff, parseMacAppHandoff, quitHandoff,
  rereadHandoff, routeArg, routeFromArgv,
} from './mac-app-handoff.js';

const handoff = {
  v: 1,
  origin: 'http://127.0.0.1:3000',
  cookies: [{ name: 'timon_session', value: 'abc-DEF_123', path: '/', secure: false, httpOnly: true, sameSite: 'lax' }],
  locale: 'fr',
  timon: { app: '/Applications/Timon.app', executable: '/Applications/Timon.app/Contents/MacOS/Timon' },
};

test('the handoff Timon writes on stdin reads back, and a second start passes the same object', () => {
  const read = parseMacAppHandoff(JSON.stringify(handoff));
  assert.deepEqual(read, handoff);
  assert.deepEqual(parseMacAppHandoff(handoff), handoff);
  assert.equal(read && isQuitHandoff(read), false);
  const withMail = { ...handoff, mailto: 'mailto:a@example.com?subject=Hi' };
  assert.deepEqual(parseMacAppHandoff(JSON.stringify(withMail)), withMail);
  assert.deepEqual(parseMacAppHandoff(JSON.stringify(quitHandoff())), { v: 1, quit: true });
});

test('Linux starts its app process without Timon\'s bundle, and a running app can be told to read its name again', () => {
  const { timon: _timon, ...linux } = handoff;
  assert.deepEqual(parseMacAppHandoff(JSON.stringify(linux)), linux);
  const reread = parseMacAppHandoff(JSON.stringify(rereadHandoff()));
  assert.deepEqual(reread, { v: 1, reread: true });
  assert.equal(reread && isRereadHandoff(reread), true);
  assert.equal(reread && isQuitHandoff(reread), false);
  const open = parseMacAppHandoff(linux);
  assert.equal(open && isRereadHandoff(open), false);
  assert.equal(parseMacAppHandoff({ v: 1, reread: false }), null);
  assert.equal(parseMacAppHandoff({ v: 1, reread: true, quit: true }), null);
});

test('anything else is no handoff: an app started by the Dock gets none', () => {
  assert.equal(parseMacAppHandoff(''), null);
  assert.equal(parseMacAppHandoff('not json'), null);
  assert.equal(parseMacAppHandoff(null), null);
  assert.equal(parseMacAppHandoff({ ...handoff, v: 2 }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, extra: true }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, origin: 'http://127.0.0.1:3000/path' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, origin: 'file:///etc' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, origin: 'http://user@127.0.0.1:3000' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, locale: 'fr; rm' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, mailto: 'https://example.com' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, mailto: 'mailto:a@b\nc' }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, timon: { app: 'Timon.app', executable: '/x' } }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, cookies: [{ ...handoff.cookies[0], value: 'a;b' }] }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, cookies: [{ ...handoff.cookies[0], name: 'a b' }] }), null);
  assert.equal(parseMacAppHandoff({ ...handoff, cookies: Array.from({ length: 65 }, () => handoff.cookies[0]) }), null);
  assert.equal(parseMacAppHandoff({ v: 1, quit: false }), null);
  assert.equal(parseMacAppHandoff(`{"v":1,"pad":"${'x'.repeat(MAC_APP_HANDOFF_MAX_BYTES)}"}`), null);
});

test('the cookies of the origin travel without their expiry, and one the grammar refuses stays behind', () => {
  const cookies = handoffCookies([
    { name: 'timon_session', value: 'tok', path: '/', secure: true, httpOnly: true, sameSite: 'strict' },
    { name: 'timon_locale', value: 'fr', sameSite: 'weird' },
    { name: 'bad name', value: 'x' },
    { name: 'quoted', value: '"a b"' },
  ]);
  assert.deepEqual(cookies, [
    { name: 'timon_session', value: 'tok', path: '/', secure: true, httpOnly: true, sameSite: 'strict' },
    { name: 'timon_locale', value: 'fr', path: '/', secure: false, httpOnly: false, sameSite: 'unspecified' },
  ]);
  assert.equal(Object.hasOwn(cookies[0] ?? {}, 'expirationDate'), false);
});

test('a page of Timon asked by the app travels as one flag on Timon\'s command line', () => {
  assert.equal(routeArg('/projects/x?tab=1'), `${TIMON_ROUTE_FLAG}/projects/x?tab=1`);
  assert.equal(routeFromArgv(['/Applications/Timon.app/Contents/MacOS/Timon', '--no-sandbox', `${TIMON_ROUTE_FLAG}/kanban`]), '/kanban');
  for (const bad of ['', 'kanban', '//evil.example/x', '/a\\b', '/a\nb', `/${'a'.repeat(2048)}`]) {
    assert.equal(routeArg(bad), null, bad);
    assert.equal(routeFromArgv([`${TIMON_ROUTE_FLAG}${bad}`]), null, bad);
  }
  assert.equal(routeFromArgv(['timon://app/app_0123456789abcdef']), null);
});
