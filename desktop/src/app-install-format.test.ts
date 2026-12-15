import assert from 'node:assert/strict';
import test from 'node:test';
import * as desktop from './app-install-format.js';

const daemon = await import(new URL('../../orchestrator/src/standalone-apps/format.ts', import.meta.url).href) as typeof import('../../orchestrator/src/standalone-apps/format.js');

const ID = 'app_0123456789abcdef';

test('the desktop copy of the standalone formats matches the daemon, value by value', () => {
  assert.equal(desktop.STANDALONE_APP_ID_RE.source, daemon.STANDALONE_APP_ID_RE.source);
  assert.equal(desktop.STANDALONE_LAUNCHER_FOLDER, daemon.STANDALONE_LAUNCHER_FOLDER);
  assert.equal(desktop.STANDALONE_APP_NAME_MAX, daemon.STANDALONE_APP_NAME_MAX);
  assert.equal(desktop.STANDALONE_APP_NAME_MAX_BYTES, daemon.STANDALONE_APP_NAME_MAX_BYTES);
  for (const window of [false, true]) assert.equal(desktop.standaloneAppLink(ID, { window }), daemon.standaloneAppLink(ID, { window }));
  assert.equal(desktop.windowsAppUserModelId(ID), daemon.windowsAppUserModelId(ID));
  assert.equal(desktop.linuxWmClass(ID), daemon.linuxWmClass(ID));
  assert.deepEqual(daemon.parseStandaloneAppLink(desktop.standaloneAppLink(ID, { window: true })), { id: ID, window: true });
  assert.throws(() => desktop.standaloneAppLink('app_../../etc'), /invalid standalone app id/);
});

test('the desktop refuses the same app names as the daemon', () => {
  const cp = (...points: number[]) => String.fromCodePoint(...points);
  const names = [
    'Acme Mail', '', ' Mail', 'Mail ', '.Mail', 'Mail.', 'CON', 'nul.txt', 'COM1', `LPT${cp(0xb9)}`, 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b',
    'a"b', 'a<b', 'a>b', 'a|b', `a${cp(0x0a)}b`, `a${cp(0x7f)}b`, `a${cp(0x85)}b`, `a${cp(0x200e)}b`, `a${cp(0x200f)}b`, `a${cp(0x202e)}b`,
    `a${cp(0x2066)}b`, `a${cp(0x2069)}b`, `a${cp(0x2070)}b`, 'x'.repeat(64), 'x'.repeat(65), cp(0x1f600).repeat(64), cp(0x1f600).repeat(65),
    `Caf${cp(0xe9)}`, 'Mail (work)', 'CONIN$', 'conout$.txt', 'CONIN', 'Price $',
    `a${cp(0x061c)}b`, `a${cp(0x2028)}b`, `a${cp(0x2029)}b`, `a${cp(0xfeff)}b`, `a${cp(0xfffe)}b`, `a${String.fromCharCode(0xd83d)}b`,
    cp(0x1f600).repeat(60), cp(0x1f600).repeat(61), cp(0x65e5).repeat(64),
  ];
  for (const name of names) {
    assert.equal(desktop.standaloneAppNameProblem(name), daemon.standaloneAppNameProblem(name), JSON.stringify(name));
  }
});
