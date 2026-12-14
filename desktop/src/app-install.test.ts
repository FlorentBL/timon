import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodePng, pngSize, pngTextValue, type Rasterize } from './app-icons.js';
import {
  AppInstallError, AppLauncherInstaller, desktopEntryAppId, desktopEntryText, desktopExecArg, launchCommand, launcherDirs,
  samePath, shortcutIsOf, targetIn, windowsArgs, writableDirs, type LauncherDirs, type ShortcutOps, type WindowsShortcut,
} from './app-install.js';

const ID = 'app_0123456789abcdef';
const OTHER = 'app_fedcba9876543210';
const LINK = `timon://app/${ID}?window=1`;

const rasterize: Rasterize = async (_url, sizes) => new Map(sizes.map((size) => [size, encodePng(size, size, new Uint8Array(size * size * 4).fill(90))]));

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), 'timon-app-install-'));
}

function linuxSetup(root: string, refreshed: { iconCache: boolean }[] = []) {
  const dirs = launcherDirs({
    platform: 'linux', env: { XDG_DATA_HOME: join(root, 'data') }, home: join(root, 'home'),
    appData: join(root, 'unused'), desktop: join(root, 'unused'), userData: join(root, 'shell'),
  });
  const installer = new AppLauncherInstaller({
    dirs, rasterize, command: { file: '/opt/Timon/timon-desktop', args: [] },
    refreshCaches: async (input) => { refreshed.push({ iconCache: input.iconCache }); },
  });
  return { dirs, installer };
}

/** `.lnk` files stood in for by JSON, as `shell.writeShortcutLink` and `readShortcutLink` would see them. */
const fakeShortcuts: ShortcutOps = {
  write: (path, shortcut) => writeFileSync(path, JSON.stringify(shortcut)),
  read: (path) => {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as WindowsShortcut;
      return { args: value.args, appUserModelId: value.appUserModelId };
    } catch {
      return null;
    }
  },
};

function windowsSetup(root: string) {
  const dirs: LauncherDirs = launcherDirs({
    platform: 'win32', env: {}, home: join(root, 'home'), appData: join(root, 'AppData', 'Roaming'),
    desktop: join(root, 'Desktop'), userData: join(root, 'AppData', 'Roaming', 'Timon'),
  });
  mkdirSync(dirs.desktop as string, { recursive: true });
  const installer = new AppLauncherInstaller({
    dirs, rasterize, shortcuts: fakeShortcuts, command: { file: join(root, 'Programs', 'Timon', 'Timon.exe'), args: [] },
  });
  return { dirs, installer };
}

function lnk(path: string): WindowsShortcut {
  return JSON.parse(readFileSync(path, 'utf8')) as WindowsShortcut;
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof AppInstallError && error.code === code);
}

test('the launcher folders follow XDG on Linux and the Start menu on Windows', () => {
  const linux = launcherDirs({ platform: 'linux', env: { XDG_DATA_HOME: 'relative' }, home: '/home/ana', appData: '', desktop: '', userData: '/home/ana/.config/Timon' });
  assert.equal(linux.applications, join('/home/ana', '.local', 'share', 'applications'));
  assert.equal(linux.iconTheme, join('/home/ana', '.local', 'share', 'icons', 'hicolor'));
  assert.equal(linux.record, join('/home/ana/.config/Timon', 'standalone-launchers.json'));
  const xdg = launcherDirs({ platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home: '/home/ana', appData: '', desktop: '', userData: '/u' });
  assert.equal(xdg.applications, join('/data', 'applications'));
  const win = launcherDirs({ platform: 'win32', env: {}, home: 'H', appData: '/AppData', desktop: '/Desk', userData: '/AppData/Timon' });
  assert.equal(win.startMenu, join('/AppData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Timon Apps'));
  assert.equal(win.applications, null);
  // The shell's data folder is not in the list: only its record is written there, at a fixed path.
  const expected = [join('/AppData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Timon Apps'), join('/AppData/Timon', 'app-icons'), '/Desk'];
  assert.deepEqual([...writableDirs(win)].sort(), expected.map((dir) => resolve(dir)).sort());
});

test('a launcher file is a plain name inside a launcher folder, or nothing', () => {
  const allowed = new Set([resolve('/apps')]);
  assert.equal(targetIn(allowed, '/apps', 'Mail.lnk'), join(resolve('/apps'), 'Mail.lnk'));
  for (const name of ['', '.', '..', 'a/b', 'a\\b', 'nul\u0000']) {
    assert.throws(() => targetIn(allowed, '/apps', name), (error: unknown) => error instanceof AppInstallError && error.code === 'unsafe_path', name);
  }
  assert.throws(() => targetIn(allowed, '/elsewhere', 'Mail.lnk'), /not a launcher folder/);
  assert.throws(() => targetIn(allowed, '/apps/../etc', 'passwd'), /not a launcher folder/);
});

test('the Exec line quotes and escapes every argument the way the Desktop Entry spec reads it', () => {
  assert.equal(desktopExecArg('/opt/Timon/timon-desktop'), '/opt/Timon/timon-desktop');
  assert.equal(desktopExecArg(LINK), `"${LINK}"`);
  assert.equal(desktopExecArg('/home/ana dupont/Timon.AppImage'), '"/home/ana dupont/Timon.AppImage"');
  assert.equal(desktopExecArg('/a/$HOME/`x`/"q"/b\\c'), '"/a/\\$HOME/\\`x\\`/\\"q\\"/b\\\\c"');
  assert.equal(desktopExecArg('/a/50%/b'), '"/a/50%%/b"');
  assert.equal(desktopExecArg('/a b/%u'), '"/a b/%%u"');
  for (const bad of ['', 'a\nb', 'a\rb', 'a\u0000b', 'a\tb']) assert.throws(() => desktopExecArg(bad), /control character/);

  const entry = desktopEntryText({ id: ID, name: 'Mail \\ work', command: { file: '/home/a b/T\\imon', args: ['--x'] } });
  const lines = entry.split('\n');
  // The string escape doubles the backslashes the quoting wrote: four for one literal backslash.
  assert.ok(lines.includes(`Exec="/home/a b/T\\\\\\\\imon" --x "${LINK}"`), entry);
  assert.ok(lines.includes('Name=Mail \\\\ work'));
  assert.ok(lines.includes(`StartupWMClass=timon-app-${ID}`));
  assert.ok(lines.includes(`Icon=timon-app-${ID}`));
  assert.ok(lines.includes(`X-Timon-App-Id=${ID}`));
  assert.equal(lines[0], '[Desktop Entry]');
  assert.throws(() => desktopEntryText({ id: ID, name: 'a\nExec=evil', command: { file: '/x', args: [] } }), /control character/);
});

test('a .desktop names its app only by the key of its main group', () => {
  assert.equal(desktopEntryAppId(desktopEntryText({ id: ID, name: 'Mail', command: { file: '/x', args: [] } })), ID);
  assert.equal(desktopEntryAppId(`[Desktop Entry]\nName=Mine\n`), null);
  assert.equal(desktopEntryAppId(`[Desktop Entry]\nName=Mine\n[Desktop Action x]\nX-Timon-App-Id=${ID}\n`), null);
  assert.equal(desktopEntryAppId('[Desktop Entry]\nX-Timon-App-Id=app_../../x\n'), null);
});

test('the launch command is the package executable, the AppImage file, or Electron with the sources', () => {
  assert.deepEqual(launchCommand({ packaged: true, execPath: '/opt/Timon/timon-desktop', appPath: '/x' }), { file: '/opt/Timon/timon-desktop', args: [] });
  assert.deepEqual(launchCommand({ packaged: true, execPath: '/tmp/.mount_X/timon', appPath: '/x', appImage: '/home/a/Timon.AppImage' }), { file: '/home/a/Timon.AppImage', args: [] });
  assert.deepEqual(launchCommand({ packaged: true, execPath: '/e', appPath: '/x', appImage: 'relative.AppImage' }), { file: '/e', args: [] });
  assert.deepEqual(launchCommand({ packaged: false, execPath: '/electron', appPath: '/src/desktop' }), { file: '/electron', args: ['/src/desktop'] });
  assert.equal(windowsArgs(['C:\\Program Files\\Timon\\app', LINK]), `"C:\\Program Files\\Timon\\app" ${LINK}`);
  assert.throws(() => windowsArgs(['a"b']), /quote/);
  assert.equal(shortcutIsOf(ID, { args: LINK }), true);
  assert.equal(shortcutIsOf(ID, { args: `"C:\\src" ${LINK}` }), true);
  assert.equal(shortcutIsOf(ID, { args: `timon://app/${OTHER}?window=1` }), false);
  assert.equal(shortcutIsOf(ID, { args: `${LINK}x` }), false);
  assert.equal(shortcutIsOf(ID, null), false);
});

test('Linux: install writes the entry and tagged icons, a rename rewrites them, a repair restores them, uninstall removes them twice over', async () => {
  const root = sandbox();
  try {
    const refreshed: { iconCache: boolean }[] = [];
    const { dirs, installer } = linuxSetup(root, refreshed);
    const result = await installer.install({ id: ID, name: 'Acme Mail', logo: null });
    assert.equal(result.files.length, 9);
    const entry = join(dirs.applications as string, `timon-app-${ID}.desktop`);
    assert.match(readFileSync(entry, 'utf8'), /^Name=Acme Mail$/m);
    for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
      const png = readFileSync(join(dirs.iconTheme as string, `${size}x${size}`, 'apps', `timon-app-${ID}.png`));
      assert.deepEqual(pngSize(png), { width: size, height: size });
      assert.equal(pngTextValue(png, 'Timon-App'), ID);
    }
    assert.deepEqual(refreshed, [{ iconCache: false }]);
    assert.deepEqual(installer.installed(), [ID]);
    assert.deepEqual(readdirSync(dirs.applications as string), [`timon-app-${ID}.desktop`], 'no temporary file left');

    // An existing user cache is refreshed; none is ever created.
    writeFileSync(join(dirs.iconTheme as string, 'icon-theme.cache'), '');
    await installer.install({ id: ID, name: 'Acme Inbox', logo: null });
    assert.match(readFileSync(entry, 'utf8'), /^Name=Acme Inbox$/m);
    assert.deepEqual(refreshed.at(-1), { iconCache: true });

    assert.deepEqual(installer.status(ID), { installed: true, missing: false, desktopShortcut: false });
    assert.deepEqual(installer.status(OTHER), { installed: false, missing: false, desktopShortcut: false });
    assert.deepEqual(installer.status('../x'), { installed: false, missing: false, desktopShortcut: false });
    unlinkSync(entry);
    assert.deepEqual(installer.status(ID), { installed: true, missing: true, desktopShortcut: false }, 'a launcher deleted by hand asks for a repair');
    assert.deepEqual(await installer.repair([{ id: ID, name: 'Acme Inbox', logo: null }, { id: OTHER, name: 'Never here', logo: null }]), { repaired: [ID], failed: [] });
    assert.ok(existsSync(entry));
    assert.ok(!existsSync(join(dirs.applications as string, `timon-app-${OTHER}.desktop`)), 'an app this system never installed gets nothing');
    assert.deepEqual((await installer.repair([{ id: ID, name: 'Acme Inbox', logo: null }])).repaired, [], 'nothing missing, nothing rewritten');

    const gone = await installer.uninstall({ id: ID });
    assert.equal(gone.removed.length, 9);
    assert.deepEqual(gone.kept, []);
    assert.ok(!existsSync(entry));
    assert.deepEqual(installer.installed(), []);
    assert.deepEqual(await installer.uninstall({ id: ID }), { id: ID, removed: [], kept: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A symbolic link needs a privilege on Windows: the Linux rules are proven on the systems that run them.
test('Linux: a launcher the person made, or a link, is never replaced nor removed', { skip: process.platform === 'win32' }, async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = linuxSetup(root);
    const applications = dirs.applications as string;
    mkdirSync(applications, { recursive: true });
    const entry = join(applications, `timon-app-${ID}.desktop`);
    writeFileSync(entry, '[Desktop Entry]\nName=Mine\nExec=mine\n');
    await rejectsWith(installer.install({ id: ID, name: 'Mail', logo: null }), 'launcher_conflict');
    assert.equal(readFileSync(entry, 'utf8'), '[Desktop Entry]\nName=Mine\nExec=mine\n');
    assert.ok(!existsSync(dirs.iconTheme as string), 'nothing written before the conflict was found');
    assert.deepEqual((await installer.uninstall({ id: ID })).kept, [entry]);
    assert.ok(existsSync(entry));
    unlinkSync(entry);

    // A link at the entry's place: neither written through nor removed.
    const outside = join(root, 'outside.desktop');
    writeFileSync(outside, 'precious');
    symlinkSync(outside, entry);
    await rejectsWith(installer.install({ id: ID, name: 'Mail', logo: null }), 'unsafe_path');
    assert.equal(readFileSync(outside, 'utf8'), 'precious');
    await installer.uninstall({ id: ID });
    assert.equal(readFileSync(outside, 'utf8'), 'precious');
    unlinkSync(entry);

    // A folder of the icon theme that is a link: refused before anything lands through it.
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(dirs.iconTheme as string, { recursive: true });
    symlinkSync(elsewhere, join(dirs.iconTheme as string, '512x512'));
    await rejectsWith(installer.install({ id: ID, name: 'Mail', logo: null }), 'unsafe_path');
    assert.deepEqual(readdirSync(elsewhere), []);
    assert.ok(!existsSync(join(dirs.iconTheme as string, '16x16', 'apps', `timon-app-${ID}.png`)), 'no icon written before the refusal');
    assert.ok(!existsSync(entry));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a record edited by hand cannot make the shell remove a file outside the launcher folders', async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = linuxSetup(root);
    const victim = join(root, 'victim.desktop');
    writeFileSync(victim, `[Desktop Entry]\nX-Timon-App-Id=${ID}\n`);
    mkdirSync(join(root, 'shell'), { recursive: true });
    writeFileSync(dirs.record, JSON.stringify({ version: 1, apps: { [ID]: { name: 'Mail', files: [victim], desktopShortcut: false } } }));
    assert.deepEqual(installer.installed(), []);
    await installer.uninstall({ id: ID });
    assert.ok(existsSync(victim));
    writeFileSync(dirs.record, '{ not json');
    assert.deepEqual(installer.installed(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an invalid id or name is refused before anything is written', async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = linuxSetup(root);
    await rejectsWith(installer.install({ id: '../../etc', name: 'Mail', logo: null }), 'invalid_app');
    await rejectsWith(installer.install({ id: ID, name: 'CON', logo: null }), 'invalid_app');
    await rejectsWith(installer.install({ id: ID, name: 'a/b', logo: null }), 'invalid_app');
    await rejectsWith(installer.uninstall({ id: 'app_x' }), 'invalid_app');
    assert.ok(!existsSync(dirs.applications as string));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Windows: Start menu shortcut with the app identity and icon, optional Desktop copy, rename, and a clean uninstall', async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = windowsSetup(root);
    const startMenu = dirs.startMenu as string;
    const desktop = dirs.desktop as string;
    await installer.install({ id: ID, name: 'Acme Mail', logo: null }, { desktopShortcut: true });
    const shortcut = lnk(join(startMenu, 'Acme Mail.lnk'));
    assert.equal(shortcut.args, LINK);
    assert.equal(shortcut.appUserModelId, `com.timon.app.${ID}`);
    assert.equal(shortcut.icon, join(dirs.iconStore, `${ID}.ico`));
    assert.equal(shortcut.target, join(root, 'Programs', 'Timon', 'Timon.exe'));
    const ico = readFileSync(shortcut.icon);
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 7]);
    assert.ok(existsSync(join(desktop, 'Acme Mail.lnk')));

    // The person copies the Desktop shortcut under a name of their own: it is theirs from now on.
    cpSync(join(desktop, 'Acme Mail.lnk'), join(desktop, 'My mail.lnk'));
    // A rename keeps the Desktop choice and moves both shortcuts.
    await installer.install({ id: ID, name: 'Inbox', logo: null });
    assert.deepEqual(readdirSync(startMenu), ['Inbox.lnk']);
    assert.deepEqual(readdirSync(desktop).sort(), ['Inbox.lnk', 'My mail.lnk']);
    await installer.install({ id: ID, name: 'Inbox', logo: null }, { desktopShortcut: false });
    assert.deepEqual(readdirSync(desktop), ['My mail.lnk']);

    // Another app, or the person, holds the name: refused, nothing replaced.
    writeFileSync(join(startMenu, 'Taken.lnk'), JSON.stringify({ args: `timon://app/${OTHER}?window=1` }));
    await rejectsWith(installer.install({ id: ID, name: 'Taken', logo: null }), 'launcher_conflict');
    assert.match(readFileSync(join(startMenu, 'Taken.lnk'), 'utf8'), new RegExp(OTHER));
    assert.ok(existsSync(join(startMenu, 'Inbox.lnk')), 'the failed rename left the app as it was');
    unlinkSync(join(startMenu, 'Taken.lnk'));

    unlinkSync(join(startMenu, 'Inbox.lnk'));
    assert.deepEqual((await installer.repair([{ id: ID, name: 'Inbox', logo: null }])).repaired, [ID]);
    assert.ok(existsSync(join(startMenu, 'Inbox.lnk')));

    const gone = await installer.uninstall({ id: ID });
    assert.deepEqual(gone.removed.sort(), [join(dirs.iconStore, `${ID}.ico`), join(startMenu, 'Inbox.lnk')].sort());
    assert.ok(!existsSync(startMenu), 'the Timon Apps folder goes with its last shortcut');
    assert.deepEqual(readdirSync(desktop), ['My mail.lnk'], 'the copy the person renamed stays');
    assert.deepEqual(await installer.uninstall({ id: ID }), { id: ID, removed: [], kept: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Windows folds the case of a path, Linux does not', () => {
  assert.ok(samePath('win32', join('/S', 'Timon Apps', 'notes.lnk'), join('/S', 'Timon Apps', 'Notes.lnk')));
  assert.ok(samePath('win32', join('/S', 'a', '..', 'Notes.lnk'), join('/S', 'NOTES.LNK')));
  assert.ok(!samePath('win32', join('/S', 'notes.lnk'), join('/S', 'notes2.lnk')));
  assert.ok(!samePath('linux', join('/S', 'notes.lnk'), join('/S', 'Notes.lnk')));
  assert.ok(samePath('linux', join('/S', 'a', '..', 'Notes.lnk'), join('/S', 'Notes.lnk')));
});

test('Windows: a rename that only changes case keeps the shortcut, under its new name', async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = windowsSetup(root);
    const startMenu = dirs.startMenu as string;
    const desktop = dirs.desktop as string;
    await installer.install({ id: ID, name: 'notes', logo: null }, { desktopShortcut: true });
    const result = await installer.install({ id: ID, name: 'Notes', logo: null });
    assert.deepEqual(result.files, [join(dirs.iconStore, `${ID}.ico`), join(startMenu, 'Notes.lnk'), join(desktop, 'Notes.lnk')]);
    // On NTFS `notes.lnk` and `Notes.lnk` are one file: the old name is renamed to the new
    // one before the shortcut is written, then never removed. Here (case-sensitive) the
    // rename leaves the new name alone too, which is what Windows shows.
    assert.deepEqual(readdirSync(startMenu), ['Notes.lnk']);
    assert.deepEqual(readdirSync(desktop), ['Notes.lnk']);
    assert.equal(lnk(join(startMenu, 'Notes.lnk')).args, LINK);
    const record = JSON.parse(readFileSync(dirs.record, 'utf8')) as { apps: Record<string, { name: string; files: string[] }> };
    assert.equal(record.apps[ID]?.name, 'Notes');
    assert.deepEqual(record.apps[ID]?.files, result.files);
    assert.deepEqual((await installer.repair([{ id: ID, name: 'Notes', logo: null }])).repaired, [], 'nothing is missing');

    // NTFS, played with a hard link: `NOTES.lnk` and `Notes.lnk` are two names of one file.
    // Back to the old case, then forward again: the name that differs only by case is never
    // deleted, since on Windows that would delete the shortcut just written.
    await installer.install({ id: ID, name: 'NOTES', logo: null }, { desktopShortcut: false });
    linkSync(join(startMenu, 'NOTES.lnk'), join(startMenu, 'Notes.lnk'));
    await installer.install({ id: ID, name: 'Notes', logo: null });
    assert.deepEqual(readdirSync(startMenu).sort(), ['NOTES.lnk', 'Notes.lnk']);
    assert.equal(lnk(join(startMenu, 'Notes.lnk')).description, 'Notes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Windows: a shortcut whose record was lost is found again by its name, and only if it is the app\'s', async () => {
  const root = sandbox();
  try {
    const { dirs, installer } = windowsSetup(root);
    await installer.install({ id: ID, name: 'Mail', logo: null });
    rmSync(dirs.record);
    assert.deepEqual((await installer.uninstall({ id: ID })).removed, [join(dirs.iconStore, `${ID}.ico`)]);
    assert.ok(existsSync(join(dirs.startMenu as string, 'Mail.lnk')), 'without its name, the shortcut is not guessed');
    await installer.uninstall({ id: ID, name: 'Mail' });
    assert.ok(!existsSync(join(dirs.startMenu as string, 'Mail.lnk')));
    mkdirSync(dirs.startMenu as string, { recursive: true });
    writeFileSync(join(dirs.startMenu as string, 'Mail.lnk'), JSON.stringify({ args: 'something else' }));
    assert.deepEqual((await installer.uninstall({ id: ID, name: 'Mail' })).kept, [join(dirs.startMenu as string, 'Mail.lnk')]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
