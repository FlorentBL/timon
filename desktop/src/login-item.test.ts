import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOGIN_ITEM_FILE, forgetLoginItemDecision, registerLoginItemOnce, type LoginItemApp } from './login-item.js';

/**
 * A stand-in for Electron's `app` that behaves like Windows: `Run` holds the
 * entry, `disabled` is the `StartupApproved` value Task Manager writes, and a
 * `setLoginItemSettings({ openAtLogin: true })` clears it, as Electron 45 does.
 */
function fakeOs(initial: { run: boolean; disabled?: boolean }) {
  const state = { run: initial.run, disabled: initial.disabled ?? false, sets: [] as boolean[] };
  const app: LoginItemApp = {
    getLoginItemSettings: () => ({ openAtLogin: state.run }),
    setLoginItemSettings: ({ openAtLogin }) => {
      state.sets.push(openAtLogin);
      state.run = openAtLogin;
      state.disabled = false;
    },
  };
  return { app, state };
}

function withHome(run: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'timon-login-item-'));
  try { run(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const platform of ['win32', 'darwin'] as const) {
  test(`${platform}: a first install registers the entry once, and later starts leave it alone`, () => withHome(home => {
    const { app, state } = fakeOs({ run: false });
    assert.equal(registerLoginItemOnce(app, home, platform), 'registered');
    assert.deepEqual(state.sets, [true]);
    assert.ok(existsSync(join(home, LOGIN_ITEM_FILE)));
    assert.equal(registerLoginItemOnce(app, home, platform), 'decided-before');
    assert.deepEqual(state.sets, [true], 'asked once only');
  }));

  test(`${platform}: an entry the person turned off stays off across restarts`, () => withHome(home => {
    const { app, state } = fakeOs({ run: false });
    registerLoginItemOnce(app, home, platform);
    // Task Manager → Disable, then the entry removed by hand: both are the person's choice.
    state.disabled = true;
    for (let start = 0; start < 2; start++) assert.equal(registerLoginItemOnce(app, home, platform), 'decided-before');
    assert.equal(state.disabled, true, 'StartupApproved is never wiped');
    state.run = false;
    registerLoginItemOnce(app, home, platform);
    assert.equal(state.run, false, 'a removed entry is not written back');
    assert.deepEqual(state.sets, [true]);
  }));
}

test('win32: an update from a version without the record keeps a Disabled entry as it is', () => withHome(home => {
  const { app, state } = fakeOs({ run: true, disabled: true });
  assert.equal(registerLoginItemOnce(app, home, 'win32'), 'kept');
  assert.deepEqual(state.sets, [], 'no write, so StartupApproved survives');
  assert.equal(state.disabled, true);
  assert.equal(registerLoginItemOnce(app, home, 'win32'), 'decided-before');
}));

test('linux: nothing to decide, nothing recorded', () => withHome(home => {
  const { app, state } = fakeOs({ run: false });
  assert.equal(registerLoginItemOnce(app, home, 'linux'), 'unsupported');
  assert.deepEqual(state.sets, []);
  assert.equal(existsSync(join(home, LOGIN_ITEM_FILE)), false);
}));

test('a record that cannot be written means no request at all', () => withHome(home => {
  const { app, state } = fakeOs({ run: false });
  assert.equal(registerLoginItemOnce(app, join(home, 'missing', 'dir'), 'win32'), 'unrecorded');
  assert.deepEqual(state.sets, [], 'asking without a record would ask again at every start');
}));

test('the uninstall forgets the decision, so a reinstall on the same data asks once more', () => withHome(home => {
  const { app, state } = fakeOs({ run: false });
  registerLoginItemOnce(app, home, 'win32');
  app.setLoginItemSettings({ openAtLogin: false });
  forgetLoginItemDecision(home);
  forgetLoginItemDecision(home);
  assert.equal(registerLoginItemOnce(app, home, 'win32'), 'registered');
  assert.deepEqual(state.sets, [true, false, true]);
}));
