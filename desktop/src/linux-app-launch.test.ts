import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LINUX_APP_FLAG, LinuxAppProcesses, inheritedSwitches, linuxAppArg, linuxAppFromArgv } from './linux-app-launch.js';
import { parseMacAppHandoff, type MacAppHandoff } from './mac-app-handoff.js';

const ID = 'app_0123456789abcdef';

test('the flag names one app id, and anything else starts no app', () => {
  assert.equal(linuxAppArg(ID), `${LINUX_APP_FLAG}${ID}`);
  assert.throws(() => linuxAppArg('../x'));
  assert.equal(linuxAppFromArgv(['/opt/Timon/timon-desktop', `--timon-app=${ID}`]), ID);
  assert.equal(linuxAppFromArgv(['/usr/bin/electron', '/src/dist/main.js', `--timon-app=${ID}`]), ID);
  assert.equal(linuxAppFromArgv(['/opt/Timon/timon-desktop', `timon://app/${ID}?window=1`]), undefined, 'a launcher\'s link starts Timon itself');
  assert.equal(linuxAppFromArgv(['/opt/Timon/timon-desktop']), undefined);
  for (const bad of ['', 'app_x', '../../etc', `${ID}/..`, 'APP_0123456789ABCDEF']) {
    assert.equal(linuxAppFromArgv([`--timon-app=${bad}`]), null, bad);
  }
});

function fixture(running: Set<string> = new Set()) {
  const userData = mkdtempSync(join(tmpdir(), 'timon-linux-apps-'));
  const starts: Array<{ file: string; args: readonly string[]; handoff: MacAppHandoff }> = [];
  const apps = new LinuxAppProcesses({
    userData,
    command: { file: '/home/ada/Timon.AppImage', args: [] },
    start: async (file, handoff, args) => {
      starts.push({ file, args, handoff });
      // A quit handoff reaches the running process, which leaves.
      if ('quit' in handoff) for (const id of running) running.delete(id);
      return { exited: Promise.resolve() };
    },
    holder: (profile) => ([...running].some((id) => profile.endsWith(id)) ? 4242 : null),
    sleep: async () => undefined,
    log: () => undefined,
  });
  return { userData, starts, apps, running };
}

test('an app\'s process is Timon as its launchers start it, with the app\'s flag and the handoff', async () => {
  const { userData, starts, apps } = fixture();
  try {
    const handoff = parseMacAppHandoff({ v: 1, origin: 'http://127.0.0.1:3000', cookies: [], locale: 'fr' });
    assert.ok(handoff);
    await apps.start(ID, handoff);
    assert.deepEqual(starts, [{ file: '/home/ada/Timon.AppImage', args: [`--timon-app=${ID}`], handoff }]);
    assert.equal(apps.profile(ID), join(userData, 'app-profiles', ID));
    assert.equal(apps.running(ID), false);
    assert.equal(apps.running('not-an-id'), false);
    // Nothing runs: no one to tell of a rename.
    await apps.reread(ID);
    assert.equal(starts.length, 1);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test('from the sources, Electron starts with the script, then the flag', async () => {
  const starts: Array<readonly string[]> = [];
  const apps = new LinuxAppProcesses({
    userData: '/nowhere', command: { file: '/src/node_modules/electron/dist/electron', args: ['/src/desktop/dist/main.js'] },
    start: async (_file, _handoff, args) => { starts.push(args); return { exited: Promise.resolve() }; },
    holder: () => 1234, log: () => undefined,
  });
  await apps.reread(ID);
  assert.deepEqual(starts, [['/src/desktop/dist/main.js', `--timon-app=${ID}`]]);
});

test('a running app is told of a rename, and an uninstall makes it quit before its folder goes', async () => {
  const { userData, starts, apps, running } = fixture(new Set([ID]));
  try {
    const profile = apps.profile(ID);
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'standalone-windows.json'), '{}');
    await apps.reread(ID);
    assert.deepEqual(starts.map((s) => s.handoff), [{ v: 1, reread: true }]);
    await apps.forget(ID);
    assert.deepEqual(starts.map((s) => s.handoff), [{ v: 1, reread: true }, { v: 1, quit: true }]);
    assert.equal(running.size, 0);
    assert.equal(existsSync(profile), false);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test('an app that will not quit keeps its folder; a link in its place is removed, never followed', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'timon-linux-apps-'));
  try {
    const stubborn = new LinuxAppProcesses({
      userData, command: { file: '/opt/Timon/timon-desktop', args: [] },
      start: async () => ({ exited: Promise.resolve() }),
      holder: () => 99, sleep: async () => undefined, log: () => undefined,
    });
    mkdirSync(stubborn.profile(ID), { recursive: true });
    await stubborn.forget(ID);
    assert.equal(existsSync(stubborn.profile(ID)), true);

    const outside = join(userData, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'x');
    rmSync(stubborn.profile(ID), { recursive: true });
    symlinkSync(outside, stubborn.profile(ID));
    const gone = new LinuxAppProcesses({
      userData, command: { file: '/opt/Timon/timon-desktop', args: [] },
      start: async () => ({ exited: Promise.resolve() }), holder: () => null, log: () => undefined,
    });
    await gone.forget(ID);
    assert.equal(existsSync(stubborn.profile(ID)), false);
    assert.equal(existsSync(join(outside, 'keep')), true);
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test('a start that dies before its lock is caught; a relay or a slow start is not', async () => {
  let holder: number | null = null;
  let polls = 0;
  const apps = new LinuxAppProcesses({
    userData: '/nowhere', command: { file: '/opt/Timon/timon-desktop', args: [] },
    start: async () => ({ exited: Promise.resolve() }),
    holder: () => holder,
    sleep: async () => { polls += 1; },
    log: () => undefined,
  });
  // Died at once (a sandbox it could not start), and nothing else holds the app.
  assert.equal(await apps.started(ID, Promise.resolve()), false);
  // A relay: it leaves at once, the running process keeps the lock.
  holder = 77;
  assert.equal(await apps.started(ID, Promise.resolve()), true);
  // Still starting when the budget ends: it counts as started, never a second window.
  holder = null;
  polls = 0;
  assert.equal(await apps.started(ID, new Promise<void>(() => undefined)), true);
  assert.ok(polls > 10);
});

test('a Timon run without Chromium\'s sandbox starts its apps the same way', () => {
  assert.deepEqual(inheritedSwitches((name) => name === 'no-sandbox'), ['--no-sandbox']);
  assert.deepEqual(inheritedSwitches(() => false), []);
});
