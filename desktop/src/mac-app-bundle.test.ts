import assert from 'node:assert/strict';
import test from 'node:test';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePng, type Rasterize } from './app-icons.js';
import { AppInstallError } from './app-install.js';
import {
  MAC_APP_ID_KEY, MacAppBundleInstaller, asarIntegrityHash, bundleOfExecutable, helperSuffixes, lockHolder, macAppIdentity, macAppInfo,
  macAppProfileDir, macBundleId, macHelperInfo, macLauncherDirs, macSourceStamp, plistString, plistXml, type MacOps,
} from './mac-app-bundle.js';

const ID = 'app_0123456789abcdef';
const OTHER = 'app_fedcba9876543210';
const HASH = 'a'.repeat(64);
const RUNNING_PID = 4242;

const rasterize: Rasterize = async (_url, sizes) => new Map(sizes.map((size) => [size, encodePng(size, size, new Uint8Array(size * size * 4).fill(90))]));

function timonInfo(version = '0.1.14', hash = HASH): Record<string, unknown> {
  return {
    CFBundleDisplayName: 'Timon',
    CFBundleExecutable: 'Timon',
    CFBundleIconFile: 'icon.icns',
    CFBundleIdentifier: 'com.timon.desktop',
    CFBundleName: 'Timon',
    CFBundlePackageType: 'APPL',
    CFBundleVersion: version,
    CFBundleShortVersionString: version,
    CFBundleURLTypes: [{ CFBundleURLName: 'Timon app link', CFBundleURLSchemes: ['timon'] }, { CFBundleURLName: 'Email link', CFBundleURLSchemes: ['mailto'] }],
    CFBundleDocumentTypes: [{ CFBundleTypeName: 'Folder' }],
    ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash } },
    LSEnvironment: { MallocNanoZone: '0' },
    LSMinimumSystemVersion: '13.5',
    NSMicrophoneUsageDescription: 'Timon uses the microphone for voice dictation.',
    NSPrincipalClass: 'AtomApplication',
    NSHighResolutionCapable: true,
  };
}

/** A Timon.app with the shape of the real one; property lists stored as JSON, read back by the fake `plutil`. */
function fakeTimon(root: string, info = timonInfo()): string {
  const app = join(root, 'Applications', 'Timon.app');
  const contents = join(app, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), JSON.stringify(info));
  writeFileSync(join(contents, 'MacOS', 'Timon'), 'main-executable');
  const framework = join(contents, 'Frameworks', 'Electron Framework.framework');
  mkdirSync(join(framework, 'Versions', 'A', 'Resources'), { recursive: true });
  writeFileSync(join(framework, 'Versions', 'A', 'Electron Framework'), 'framework-binary');
  symlinkSync('A', join(framework, 'Versions', 'Current'));
  symlinkSync(join('Versions', 'Current', 'Electron Framework'), join(framework, 'Electron Framework'));
  mkdirSync(join(contents, 'Frameworks', 'Squirrel.framework'), { recursive: true });
  writeFileSync(join(contents, 'Frameworks', 'Squirrel.framework', 'Squirrel'), 'squirrel');
  for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
    const helper = join(contents, 'Frameworks', `Timon Helper${suffix}.app`, 'Contents');
    mkdirSync(join(helper, 'MacOS'), { recursive: true });
    writeFileSync(join(helper, 'MacOS', `Timon Helper${suffix}`), `helper${suffix}`);
    writeFileSync(join(helper, 'Info.plist'), JSON.stringify({
      CFBundleExecutable: `Timon Helper${suffix}`, CFBundleIdentifier: 'com.timon.desktop.helper', CFBundleName: `Electron Helper${suffix}`,
      CFBundleVersion: '0.1.14', LSUIElement: true, LSEnvironment: { MallocNanoZone: '0' },
    }));
  }
  mkdirSync(join(contents, 'Resources', 'locales', 'en'), { recursive: true });
  writeFileSync(join(contents, 'Resources', 'app.asar'), 'asar');
  writeFileSync(join(contents, 'Resources', 'locales', 'en', 'desktop.json'), '{}');
  mkdirSync(join(contents, 'Resources', 'orchestrator'), { recursive: true });
  writeFileSync(join(contents, 'Resources', 'orchestrator', 'boot.js'), 'daemon');
  mkdirSync(join(contents, 'Resources', 'fr.lproj'), { recursive: true });
  writeFileSync(join(contents, 'Resources', 'fr.lproj', 'InfoPlist.strings'), 'NSMicrophoneUsageDescription = "Timon";');
  return app;
}

function fakeOps(calls: string[], opts: { failSign?: boolean; onQuit?: () => void } = {}): MacOps {
  return {
    readPlist: async (path) => {
      try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { return null; }
    },
    sign: async (bundle) => {
      calls.push(`sign ${bundle.split('/').slice(-1)[0]}`);
      if (opts.failSign) throw new Error('codesign failed');
    },
    verify: async (bundle) => { calls.push(`verify ${bundle.split('/').slice(-1)[0]}`); },
    clearQuarantine: async () => { calls.push('quarantine'); },
    register: async (bundle) => { calls.push(`register ${bundle.split('/').slice(-1)[0]}`); },
    unregister: async (bundle) => { calls.push(`unregister ${bundle.split('/').slice(-1)[0]}`); },
    quit: async (bundle) => { calls.push(`quit ${bundle.split('/').slice(-1)[0]}`); opts.onQuit?.(); },
  };
}

function setup(opts: { failSign?: boolean; info?: Record<string, unknown> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'timon-mac-bundle-'));
  const source = fakeTimon(root, opts.info);
  const dirs = macLauncherDirs({ home: join(root, 'home'), userData: join(root, 'home', '.timon', 'desktop-profile') });
  const calls: string[] = [];
  const make = (ops: MacOps = fakeOps(calls, opts)) => new MacAppBundleInstaller({
    dirs, source, home: join(root, 'home', '.timon'), rasterize, ops, alive: (pid) => pid === RUNNING_PID,
  });
  return { root, source, dirs, calls, installer: make(), make };
}

function markRunning(profiles: string, id: string): void {
  mkdirSync(join(profiles, id), { recursive: true });
  symlinkSync(`mac-mini.local-${RUNNING_PID}`, join(profiles, id, 'SingletonLock'));
}

const app = { id: ID, name: 'Mail Perso', logo: null };

test('a property list is written as XML that macOS reads, and our own keys read back', () => {
  const xml = plistXml({ B: true, A: 'x & <y> "z"', N: 3, R: 1.5, L: ['m'], D: { [MAC_APP_ID_KEY]: 'nested' }, [MAC_APP_ID_KEY]: ID });
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
  assert.match(xml, /<key>A<\/key>\n\t<string>x &amp; &lt;y&gt; &quot;z&quot;<\/string>/);
  assert.match(xml, /<true\/>/);
  assert.match(xml, /<integer>3<\/integer>/);
  assert.match(xml, /<real>1.5<\/real>/);
  assert.equal(plistString(xml, 'A'), 'x & <y> "z"');
  // Only the top level counts: a nested key of the same name is not the bundle's.
  assert.equal(plistString(xml, MAC_APP_ID_KEY), ID);
  assert.equal(plistString(xml, 'B'), null);
  assert.equal(plistString(xml, 'missing'), null);
  assert.throws(() => plistXml({ A: 'bell\u0007' }), AppInstallError);
});

test("the app's Info.plist keeps Timon's runtime keys and none of its identity, links or documents", () => {
  const info = macAppInfo(timonInfo(), {
    id: ID, name: 'Mail Perso', executable: 'Mail Perso', stamp: 'stamp', hostApp: '/Applications/Timon.app', hostBundleId: 'com.timon.desktop', home: '/Users/me/.timon',
  });
  assert.equal(info.CFBundleIdentifier, `com.timon.app.${ID}`);
  assert.equal(info.CFBundleName, 'Mail Perso');
  assert.equal(info.CFBundleDisplayName, 'Mail Perso');
  assert.equal(info.CFBundleExecutable, 'Mail Perso');
  assert.equal(info.CFBundleIconFile, 'app.icns');
  assert.deepEqual(info.ElectronAsarIntegrity, { 'Resources/app.asar': { algorithm: 'SHA256', hash: HASH } });
  assert.deepEqual(info.LSEnvironment, { MallocNanoZone: '0' });
  assert.equal(info.NSPrincipalClass, 'AtomApplication');
  // Never `timon://`: Timon alone receives its links.
  assert.deepEqual(info.CFBundleURLTypes, [{ CFBundleURLName: 'Email link', CFBundleURLSchemes: ['mailto'] }]);
  assert.equal(info.CFBundleDocumentTypes, undefined);
  assert.match(String(info.NSMicrophoneUsageDescription), /^Mail Perso /);
  assert.equal(info[MAC_APP_ID_KEY], ID);
  const xml = plistXml(info);
  assert.deepEqual(macAppIdentity(xml), { id: ID, name: 'Mail Perso', home: '/Users/me/.timon', hostApp: '/Applications/Timon.app', hostBundleId: 'com.timon.desktop' });
});

test("a bundle is the app's only with its id under both keys", () => {
  assert.equal(macAppIdentity(plistXml(timonInfo() as never)), null);
  assert.equal(macAppIdentity(plistXml({ CFBundleIdentifier: `com.timon.app.${OTHER}`, CFBundleName: 'X', [MAC_APP_ID_KEY]: ID })), null);
  assert.equal(macAppIdentity(plistXml({ CFBundleIdentifier: 'com.timon.app.bad', CFBundleName: 'X', [MAC_APP_ID_KEY]: 'bad' })), null);
  assert.equal(macAppIdentity(plistXml({ CFBundleIdentifier: `com.timon.app.${ID}`, CFBundleName: 'a/b', [MAC_APP_ID_KEY]: ID })), null);
  assert.throws(() => macBundleId('app_X'));
});

test('helpers are found by their names and renamed to the name Electron looks for first', () => {
  assert.deepEqual(helperSuffixes(['Timon Helper.app', 'Timon Helper (GPU).app', 'Timon Helper (Renderer).app', 'Electron Framework.framework', 'Timon Helper (x/y).app', 'Other Helper.app'], 'Timon'),
    ['', ' (GPU)', ' (Renderer)']);
  const helper = macHelperInfo({ CFBundleVersion: '1', LSEnvironment: { A: '1' }, CFBundleIdentifier: 'com.timon.desktop.helper' }, { id: ID, name: 'Mail', suffix: ' (Renderer)' });
  assert.equal(helper.CFBundleExecutable, 'Electron Helper (Renderer)');
  assert.equal(helper.CFBundleIdentifier, `com.timon.app.${ID}.helper.Renderer`);
  assert.equal(helper.LSUIElement, true);
  assert.deepEqual(helper.LSEnvironment, { A: '1' });
});

test("a bundle's stamp changes with Timon's version and with its code", () => {
  assert.equal(asarIntegrityHash(timonInfo()), HASH);
  assert.equal(asarIntegrityHash({}), null);
  assert.notEqual(macSourceStamp(timonInfo('0.1.14')), macSourceStamp(timonInfo('0.1.15')));
  assert.notEqual(macSourceStamp(timonInfo('0.1.14', HASH)), macSourceStamp(timonInfo('0.1.14', 'b'.repeat(64))));
});

test('the lock of a running app names its process', () => {
  const root = mkdtempSync(join(tmpdir(), 'timon-mac-lock-'));
  assert.equal(lockHolder(root), null);
  symlinkSync('host.local-4242', join(root, 'SingletonLock'));
  assert.equal(lockHolder(root, (pid) => pid === 4242), 4242);
  assert.equal(lockHolder(root, () => false), null);
  rmSync(join(root, 'SingletonLock'));
  symlinkSync('garbage', join(root, 'SingletonLock'));
  assert.equal(lockHolder(root, () => true), null);
  assert.equal(bundleOfExecutable('/Users/me/Applications/Timon Apps/Mail.app/Contents/MacOS/Mail'), '/Users/me/Applications/Timon Apps/Mail.app');
  assert.equal(macAppProfileDir('/u/.timon/desktop-profile', ID), `/u/.timon/desktop-profile/app-profiles/${ID}`);
});

test("an install assembles the app's bundle from Timon.app, signs it and records it", async () => {
  const { dirs, calls, installer, source } = setup();
  const result = await installer.install(app);
  const bundle = join(dirs.bundles, 'Mail Perso.app');
  assert.deepEqual(result.files, [bundle]);
  assert.equal(result.iconSource, 'badge');
  const contents = join(bundle, 'Contents');
  assert.equal(readFileSync(join(contents, 'MacOS', 'Mail Perso'), 'utf8'), 'main-executable');
  assert.equal(statSync(join(contents, 'MacOS', 'Mail Perso')).mode & 0o777, 0o755);
  // The frameworks are copies (clones on APFS), their own links kept as they are.
  const framework = join(contents, 'Frameworks', 'Electron Framework.framework');
  assert.equal(readlinkSync(join(framework, 'Versions', 'Current')), 'A');
  assert.equal(lstatSync(framework).isSymbolicLink(), false);
  assert.equal(readFileSync(join(framework, 'Electron Framework'), 'utf8'), 'framework-binary');
  assert.ok(existsSync(join(contents, 'Frameworks', 'Squirrel.framework', 'Squirrel')));
  for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
    const helper = join(contents, 'Frameworks', `Electron Helper${suffix}.app`, 'Contents');
    assert.equal(readFileSync(join(helper, 'MacOS', `Electron Helper${suffix}`), 'utf8'), `helper${suffix}`);
    assert.equal(plistString(readFileSync(join(helper, 'Info.plist'), 'utf8'), 'CFBundleExecutable'), `Electron Helper${suffix}`);
  }
  assert.equal(existsSync(join(contents, 'Frameworks', 'Timon Helper.app')), false);
  assert.equal(readFileSync(join(contents, 'Resources', 'app.asar'), 'utf8'), 'asar');
  assert.ok(existsSync(join(contents, 'Resources', 'locales', 'en', 'desktop.json')));
  // The daemon and the web app stay Timon's.
  assert.equal(existsSync(join(contents, 'Resources', 'orchestrator')), false);
  // The localizations are declared, without Timon's strings.
  assert.deepEqual(readdirSync(join(contents, 'Resources', 'fr.lproj')), []);
  assert.equal(readFileSync(join(contents, 'Resources', 'app.icns')).toString('latin1', 0, 4), 'icns');
  const xml = readFileSync(join(contents, 'Info.plist'), 'utf8');
  assert.equal(macAppIdentity(xml)?.id, ID);
  assert.equal(macAppIdentity(xml)?.hostApp, source);
  assert.equal(readFileSync(join(contents, 'PkgInfo'), 'utf8'), 'APPL????');
  // Helpers signed before the bundle, the bundle checked, then registered; never half an app in the folder.
  assert.deepEqual(calls, [
    'quarantine', 'sign Electron Helper.app', 'sign Electron Helper (GPU).app', 'sign Electron Helper (Plugin).app', 'sign Electron Helper (Renderer).app',
    `sign ${calls[5]?.slice(5)}`, `verify ${calls[5]?.slice(5)}`, 'register Mail Perso.app',
  ]);
  assert.match(calls[5] ?? '', /^sign \.app_0123456789abcdef-[0-9a-f]{12}\.app$/);
  assert.deepEqual(readdirSync(dirs.bundles), ['Mail Perso.app']);
  assert.deepEqual(installer.installed(), [ID]);
  assert.deepEqual(installer.status(ID), { installed: true, missing: false, desktopShortcut: false });
  const record = JSON.parse(readFileSync(dirs.record, 'utf8')) as { apps: Record<string, { files: string[] }> };
  assert.deepEqual(record.apps[ID]?.files, [bundle]);
  assert.equal(statSync(dirs.record).mode & 0o777, 0o600);
  const state = await installer.state(ID);
  assert.deepEqual(state, { path: bundle, executable: join(contents, 'MacOS', 'Mail Perso'), stale: false, running: false });
});

test('a folder that is not this app\'s bundle is never replaced, and nothing is written', async () => {
  const { dirs, installer } = setup();
  mkdirSync(join(dirs.bundles, 'Mail Perso.app', 'Contents'), { recursive: true });
  writeFileSync(join(dirs.bundles, 'Mail Perso.app', 'Contents', 'Info.plist'), plistXml({ CFBundleIdentifier: 'com.example.mail', CFBundleName: 'Mail Perso' }));
  await assert.rejects(installer.install(app), (error: unknown) => error instanceof AppInstallError && error.code === 'launcher_conflict');
  // Another app's bundle is not this one's either.
  rmSync(join(dirs.bundles, 'Mail Perso.app'), { recursive: true });
  const other = setup();
  await other.installer.install({ id: OTHER, name: 'Mail Perso', logo: null });
  await assert.rejects(other.installer.install(app), (error: unknown) => error instanceof AppInstallError && error.code === 'launcher_conflict');
  assert.deepEqual(readdirSync(other.dirs.bundles), ['Mail Perso.app']);
  assert.deepEqual(installer.installed(), []);
});

test('a symbolic link at the bundle\'s place, or as the folder of bundles, is refused', async () => {
  const { root, dirs, installer } = setup();
  mkdirSync(dirs.bundles, { recursive: true });
  symlinkSync(join(root, 'elsewhere'), join(dirs.bundles, 'Mail Perso.app'));
  await assert.rejects(installer.install(app), (error: unknown) => error instanceof AppInstallError && error.code === 'unsafe_path');
  const second = setup();
  mkdirSync(join(second.root, 'real'), { recursive: true });
  mkdirSync(join(second.root, 'home', 'Applications'), { recursive: true });
  symlinkSync(join(second.root, 'real'), second.dirs.bundles);
  await assert.rejects(second.installer.install(app), (error: unknown) => error instanceof AppInstallError && error.code === 'unsafe_path');
  assert.deepEqual(readdirSync(join(second.root, 'real')), []);
});

test('a failed signature leaves no bundle and no record', async () => {
  const { dirs, installer } = setup({ failSign: true });
  await assert.rejects(installer.install(app), /codesign failed/);
  assert.deepEqual(readdirSync(dirs.bundles), []);
  assert.deepEqual(installer.installed(), []);
});

test('installing again replaces the bundle in place; a rename moves it; a copy the person renamed goes too', async () => {
  const { dirs, calls, installer } = setup();
  await installer.install(app);
  await installer.install(app);
  assert.deepEqual(readdirSync(dirs.bundles), ['Mail Perso.app']);
  // The person duplicated it in Finder, under another name: same id inside.
  const { cpSync } = await import('node:fs');
  cpSync(join(dirs.bundles, 'Mail Perso.app'), join(dirs.bundles, 'Mail copy.app'), { recursive: true, verbatimSymlinks: true });
  calls.length = 0;
  await installer.install({ ...app, name: 'Courrier' });
  assert.deepEqual(readdirSync(dirs.bundles).sort(), ['Courrier.app']);
  assert.ok(calls.includes('unregister Mail Perso.app'));
  assert.ok(calls.includes('unregister Mail copy.app'));
  assert.equal(plistString(readFileSync(join(dirs.bundles, 'Courrier.app', 'Contents', 'Info.plist'), 'utf8'), 'CFBundleName'), 'Courrier');
});

test('a bundle made by another Timon is stale, and a repair rebuilds it unless the app runs', async () => {
  const setupA = setup();
  await setupA.installer.install(app);
  writeFileSync(join(setupA.source, 'Contents', 'Info.plist'), JSON.stringify(timonInfo('0.1.15')));
  const updated = setupA.make();
  assert.equal((await updated.state(ID))?.stale, true);
  markRunning(setupA.dirs.profiles, ID);
  assert.deepEqual(await updated.repair([app]), { repaired: [], failed: [] });
  assert.equal((await updated.state(ID))?.running, true);
  rmSync(join(setupA.dirs.profiles, ID, 'SingletonLock'));
  assert.deepEqual(await updated.repair([app]), { repaired: [ID], failed: [] });
  assert.equal((await updated.state(ID))?.stale, false);
  // Up to date and named alike: nothing to do. An app this system did not install: nothing either.
  assert.deepEqual(await updated.repair([app, { id: OTHER, name: 'Other', logo: null }]), { repaired: [], failed: [] });
  // Deleted by hand: written again.
  rmSync(join(setupA.dirs.bundles, 'Mail Perso.app'), { recursive: true });
  assert.equal(updated.status(ID).missing, true);
  assert.deepEqual(await updated.repair([app]), { repaired: [ID], failed: [] });
  assert.equal(updated.status(ID).missing, false);
});

test('a reinstall over a running app of another build asks it to quit first, and refuses while it runs', async () => {
  const { dirs, calls, source, make } = setup();
  await make().install(app);
  writeFileSync(join(source, 'Contents', 'Info.plist'), JSON.stringify(timonInfo('0.1.15')));
  markRunning(dirs.profiles, ID);
  calls.length = 0;
  await assert.rejects(make().install(app), (error: unknown) => error instanceof AppInstallError && error.code === 'launcher_conflict');
  assert.ok(calls.includes('quit Mail Perso.app'));
  assert.deepEqual(readdirSync(dirs.bundles), ['Mail Perso.app']);
  // It quits when asked: the bundle is replaced.
  const quitting = make(fakeOps(calls, { onQuit: () => rmSync(join(dirs.profiles, ID, 'SingletonLock')) }));
  await quitting.install(app);
  assert.equal((await quitting.state(ID))?.stale, false);
  // Same build, same place: a new logo lands under the running app.
  markRunning(dirs.profiles, ID);
  calls.length = 0;
  await make().install({ ...app, logo: null });
  assert.equal(calls.some((call) => call.startsWith('quit')), false);
});

test('ready() rebuilds a stale bundle before it starts, and starts a running one as it is', async () => {
  const { dirs, source, make } = setup();
  const installer = make();
  assert.equal(await installer.ready(ID, app), null);
  await installer.install(app);
  writeFileSync(join(source, 'Contents', 'Info.plist'), JSON.stringify(timonInfo('0.1.15')));
  const updated = make();
  assert.equal((await updated.ready(ID, null))?.stale, true);
  assert.equal((await updated.ready(ID, app))?.stale, false);
  writeFileSync(join(source, 'Contents', 'Info.plist'), JSON.stringify(timonInfo('0.1.16')));
  markRunning(dirs.profiles, ID);
  const later = make();
  assert.deepEqual(await later.ready(ID, app), { ...(await later.state(ID)), stale: true, running: true });
});

test('an uninstall removes only bundles that carry the app id, its data, and the folder once empty', async () => {
  const { dirs, calls, installer } = setup();
  await installer.install(app);
  mkdirSync(join(dirs.profiles, ID, 'Local Storage'), { recursive: true });
  // The person renamed the bundle: found by its id.
  const { renameSync } = await import('node:fs');
  renameSync(join(dirs.bundles, 'Mail Perso.app'), join(dirs.bundles, 'Renamed.app'));
  // Someone else's app under the canonical name stays.
  mkdirSync(join(dirs.bundles, 'Mail Perso.app', 'Contents'), { recursive: true });
  writeFileSync(join(dirs.bundles, 'Mail Perso.app', 'Contents', 'Info.plist'), plistXml({ CFBundleIdentifier: 'com.example.mail', CFBundleName: 'Mail Perso' }));
  const result = await installer.uninstall({ id: ID, name: 'Mail Perso' });
  assert.deepEqual(result.removed, [join(dirs.bundles, 'Renamed.app')]);
  assert.deepEqual(result.kept, [join(dirs.bundles, 'Mail Perso.app')]);
  assert.ok(calls.includes('unregister Renamed.app'));
  assert.equal(existsSync(join(dirs.profiles, ID)), false);
  assert.deepEqual(installer.installed(), []);
  assert.deepEqual(readdirSync(dirs.bundles), ['Mail Perso.app']);
  rmSync(join(dirs.bundles, 'Mail Perso.app'), { recursive: true });
  // Twice is a no-op; the last bundle takes the folder with it.
  await installer.install(app);
  await installer.uninstall({ id: ID });
  assert.equal(existsSync(dirs.bundles), false);
  assert.deepEqual(await installer.uninstall({ id: ID }), { id: ID, removed: [], kept: [] });
});

test('an uninstall asks a running app to quit before its bundle goes', async () => {
  const { dirs, calls, make } = setup();
  const installer = make(fakeOps([], {}));
  await installer.install(app);
  markRunning(dirs.profiles, ID);
  const quitting = make(fakeOps(calls, { onQuit: () => rmSync(join(dirs.profiles, ID, 'SingletonLock')) }));
  await quitting.uninstall({ id: ID });
  assert.ok(calls.includes('quit Mail Perso.app'));
  assert.equal(existsSync(join(dirs.bundles, 'Mail Perso.app')), false);
});

test('a record edited to point outside the folder of bundles is ignored', async () => {
  const { root, dirs, installer } = setup();
  mkdirSync(join(root, 'victim.app'), { recursive: true });
  mkdirSync(join(dirs.record, '..'), { recursive: true });
  writeFileSync(dirs.record, JSON.stringify({ version: 1, apps: { [ID]: { name: 'X', files: [join(root, 'victim.app')], desktopShortcut: false } } }));
  assert.deepEqual(installer.installed(), []);
  await installer.uninstall({ id: ID });
  assert.ok(existsSync(join(root, 'victim.app')));
});

test("the installer never touches Timon.app through Electron's asar-aware fs", () => {
  // Inside Electron, `node:fs` clones `app.asar` as a folder: the bundle would not start
  // (mac-app-bundle-smoke.test.ts proves it in a real Electron, opt-in).
  const source = readFileSync(new URL('./mac-app-bundle.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'node:fs(\/promises)?'/);
  assert.match(source, /process\.versions\.electron \? 'original-fs' : 'node:fs'/);
});
