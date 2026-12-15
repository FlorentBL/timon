import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { AppInstallError, type AppLauncherInput } from './app-install.js';
import {
  parseAppIdRequest, parseInstallRequest, STANDALONE_INSTALL_CHANNELS, standaloneAppIds, standaloneInstallHandlers, startupLauncherPlan,
  type StandaloneInstallDeps,
} from './standalone-install-ipc.js';

const ID = 'app_0123456789abcdef';
const OTHER = 'app_fedcba9876543210';

test('a request names an app by its id and nothing else', () => {
  assert.deepEqual(parseAppIdRequest({ id: ID }), { id: ID });
  assert.deepEqual(parseInstallRequest({ id: ID }), { id: ID });
  assert.deepEqual(parseInstallRequest({ id: ID, desktopShortcut: true }), { id: ID, desktopShortcut: true });
  for (const bad of [null, ID, {}, { id: 'app_0123' }, { id: `${ID} ` }, { id: '../app_0123456789abcdef' }, { id: ID, name: 'Mail' },
    { id: ID, logo: 'data:image/png;base64,AAAA' }, { id: ID, path: '/tmp/x' }]) {
    assert.equal(parseAppIdRequest(bad), null, JSON.stringify(bad));
    assert.equal(parseInstallRequest(bad), null, JSON.stringify(bad));
  }
  assert.equal(parseInstallRequest({ id: ID, desktopShortcut: 'yes' }), null);
});

interface Calls { installed: { app: AppLauncherInput; opts: object }[]; uninstalled: object[]; forgotten: string[]; reread: string[]; logs: string[] }

function setup(over: Partial<StandaloneInstallDeps<string>> = {}) {
  const calls: Calls = { installed: [], uninstalled: [], forgotten: [], reread: [], logs: [] };
  const deps: StandaloneInstallDeps<string> = {
    installer: {
      install: async (app, opts = {}) => { calls.installed.push({ app, opts }); return { id: app.id, files: ['a'], iconSource: 'logo' }; },
      uninstall: async (app) => { calls.uninstalled.push(app); return { id: app.id, removed: ['a', 'b'], kept: ['c'] }; },
      status: (id) => ({ installed: id === ID, missing: id === ID, desktopShortcut: false }),
    },
    // Only the person signed in as "rom" owns the app.
    appOf: async (caller, id) => (caller === 'rom' && id === ID ? { id, name: 'Acme Mail', logo: null } : null),
    isOpen: (id) => id === ID,
    open: async (id) => id === ID,
    reread: (id) => { calls.reread.push(id); },
    forget: (id) => { calls.forgotten.push(id); },
    log: (message) => { calls.logs.push(message); },
    ...over,
  };
  return { calls, handlers: standaloneInstallHandlers(deps) };
}

test('install takes the name and logo from the caller\'s own session, never from the page', async () => {
  const { calls, handlers } = setup();
  assert.deepEqual(await handlers.install('rom', { id: ID, desktopShortcut: true }), { status: 'installed', iconSource: 'logo' });
  assert.deepEqual(calls.installed, [{ app: { id: ID, name: 'Acme Mail', logo: null }, opts: { desktopShortcut: true } }]);
  assert.deepEqual(calls.reread, [ID], 'an open window shows the new name');
  assert.deepEqual(await handlers.install('rom', { id: ID }), { status: 'installed', iconSource: 'logo' });
  assert.deepEqual(calls.installed[1]?.opts, {}, 'an update keeps the previous Desktop choice');
  assert.deepEqual(await handlers.install('eve', { id: ID }), { status: 'unknown_app' }, 'another person\'s app');
  assert.deepEqual(await handlers.install('rom', { id: OTHER }), { status: 'unknown_app' });
  assert.equal(calls.installed.length, 2);
  await assert.rejects(handlers.install('rom', { id: ID, name: 'Evil' }));
});

test('a failed install gives the page a code, and the log the message', async () => {
  const { calls, handlers } = setup({
    installer: {
      install: async () => { throw new AppInstallError('launcher_conflict', '/home/someone/.local/share/applications/x.desktop exists'); },
      uninstall: async () => { throw new Error('/home/someone/secret'); },
      status: () => ({ installed: false, missing: false, desktopShortcut: false }),
    },
  });
  assert.deepEqual(await handlers.install('rom', { id: ID }), { status: 'failed', code: 'launcher_conflict' });
  assert.deepEqual(await handlers.uninstall('rom', { id: ID }), { status: 'failed', code: null });
  assert.equal(calls.forgotten.length, 0, 'a failed uninstall keeps the window and its answers');
  assert.equal(calls.logs.length, 2);
  assert.match(calls.logs[0] ?? '', /x\.desktop exists/);
});

test('uninstall removes the launchers, closes the window and forgets the app, even once the app is deleted', async () => {
  const { calls, handlers } = setup();
  assert.deepEqual(await handlers.uninstall('rom', { id: ID }), { status: 'uninstalled', removed: 2, kept: 1 });
  assert.deepEqual(await handlers.uninstall('rom', { id: OTHER }), { status: 'uninstalled', removed: 2, kept: 1 });
  assert.deepEqual(calls.uninstalled, [{ id: ID, name: 'Acme Mail' }, { id: OTHER }]);
  assert.deepEqual(calls.forgotten, [ID, OTHER]);
});

test('the state says whether launchers exist, one is missing, and the window is open; macOS answers unsupported', async () => {
  const { handlers } = setup();
  assert.deepEqual(handlers.state({ id: ID }), { supported: true, installed: true, launcherMissing: true, desktopShortcut: false, windowOpen: true });
  assert.deepEqual(handlers.state({ id: OTHER }), { supported: true, installed: false, launcherMissing: false, desktopShortcut: false, windowOpen: false });
  assert.throws(() => handlers.state({ id: 'nope' }));
  assert.deepEqual(await handlers.open({ id: ID }), { opened: true });

  const mac = setup({ installer: null }).handlers;
  assert.deepEqual(mac.state({ id: ID }), { supported: false, windowOpen: true });
  assert.deepEqual(await mac.install('rom', { id: ID }), { status: 'unsupported' });
  assert.deepEqual(await mac.uninstall('rom', { id: ID }), { status: 'unsupported' });
});

test('at startup, launchers are repaired for apps still listed and removed for apps deleted meanwhile', () => {
  const third = 'app_aaaaaaaaaaaaaaaa';
  const body = { apps: [{ id: ID, name: 'Acme Mail' }, { id: third, name: '' }, { broken: true }, 'x'] };
  const known = standaloneAppIds(body);
  assert.deepEqual(known, new Set([ID, third]));
  assert.equal(standaloneAppIds({ error: 'down' }), null);
  assert.equal(standaloneAppIds(null), null);
  const plan = startupLauncherPlan([ID, OTHER, third], known as Set<string>, [{ id: ID, name: 'Acme Mail', logo: null }]);
  assert.deepEqual(plan.repair.map((app) => app.id), [ID]);
  assert.deepEqual(plan.remove, [OTHER], 'an entry the list holds but cannot read is not a deletion');
});

test('the main window\'s preload invokes exactly these channels for the app launchers', () => {
  const preload = readFileSync(new URL('./preload.cts', import.meta.url), 'utf8');
  for (const channel of Object.values(STANDALONE_INSTALL_CHANNELS)) assert.ok(preload.includes(`'${channel}'`), channel);
});
