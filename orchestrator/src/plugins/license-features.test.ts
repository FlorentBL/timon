/**
 * Licence features a plugin needs (`license.features`, API 32): the manifest
 * names them, the loader mounts the plugin only while the licence in force
 * grants every one, and `ctx.license.entitled` answers for one of them, live.
 * Free — no licence, an expired, revoked or deactivated one — never grants a
 * feature, although its edition is `expert`: the hole this closes.
 */
import '../test-home.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createHttpPlugin } = await import('../kernel/http-service.js');
const { PluginLoader } = await import('./loader.js');
const { readManifest, PLUGIN_API_VERSION, LICENSE_FEATURES_API_VERSION } = await import('./manifest.js');
const { createPluginContext, daemonHost, PluginPermissionError, PluginCallerError, PluginAdminError } = await import('./context.js');
const { runPluginRequest } = await import('./als.js');
const { setLicenseState, licenseState } = await import('../license/runtime.js');
const { unlicensed } = await import('../license/license.js');
const { entitledTo, whiteLabelAllowed, WHITE_LABEL_FEATURE } = await import('../license/capabilities.js');
const { betaLocked } = await import('../license/build-policy.js');
import type { LicenseState } from '../license/license.js';

const paid = (features: string[]): LicenseState => ({
  status: 'valid', reason: null, plan: 'Pro', planId: 'pro', edition: 'expert', lifetime: true,
  modules: '*', plugins: '*', features, users: null, expiresAt: null,
  subscriptionExpiresAt: null, paymentStatus: 'active', offlineSince: null,
});

type Identity = Parameters<typeof runPluginRequest>[0];
const ada: Identity = {
  viewer: { id: 'ada', isSuperadmin: false, permissions: [] },
  user: { id: 'ada', email: 'ada@example.com', name: 'ada', is_superadmin: false },
  ownerUserId: 'ada',
};
const anonymous: Identity = { viewer: null, user: undefined, ownerUserId: null };
const as = <T>(who: Identity, fn: () => Promise<T>) => runPluginRequest(who, fn);

async function pluginWith(t: TestContext, timon: Record<string, unknown>) {
  const root = new Context();
  let inner!: Context;
  await root.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
  const res = readManifest({ timon: { id: 'acme-fleet', apiVersion: PLUGIN_API_VERSION, permissions: ['license:read'], ...timon } });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.0.0' }, daemonHost(root));
  t.after(() => root.fiber.dispose());
  return plugin;
}

const FLEET = { license: { features: ['fleet'] } };

// ── The primitive ────────────────────────────────────────────────────────────

test('entitledTo: a valid paid licence naming the feature exactly, nothing else', () => {
  assert.equal(entitledTo(paid(['fleet']), 'fleet'), true);
  assert.equal(entitledTo(paid(['rooms']), 'fleet'), false, 'paid, without the feature');
  assert.equal(entitledTo(paid([]), 'fleet'), false);
  assert.equal(entitledTo({ ...paid(['fleet']), features: undefined }, 'fleet'), false, 'no claim read: no feature');
  assert.equal(entitledTo(paid(['*']), 'fleet'), false, 'no wildcard');
  assert.equal(entitledTo(paid(['fleet-pro']), 'fleet'), false, 'no prefix');
  assert.equal(entitledTo(paid(['Fleet']), 'fleet'), false, 'exact case');
  for (const reason of ['missing', 'expired', 'revoked', 'deactivated'] as const) {
    assert.equal(entitledTo(unlicensed(reason), 'fleet'), false, reason);
  }
  assert.equal(entitledTo({ ...paid(['fleet']), localFree: true }, 'fleet'), false, 'Free, whatever the features say');
  assert.equal(entitledTo({ ...paid(['fleet']), status: 'unlicensed' }, 'fleet'), false);
  assert.equal(entitledTo(betaLocked('beta_ended'), 'fleet'), false);
});

test('White Label is one feature among others, read by the same primitive', () => {
  assert.equal(WHITE_LABEL_FEATURE, 'whitelabel');
  assert.equal(whiteLabelAllowed(paid(['whitelabel'])), true);
  assert.equal(whiteLabelAllowed(paid(['fleet'])), false);
  assert.equal(whiteLabelAllowed({ ...paid(['whitelabel']), localFree: true }), false);
  assert.equal(whiteLabelAllowed(unlicensed('missing')), false);
});

// ── The manifest ─────────────────────────────────────────────────────────────

test('manifest: `license.features` are exact names, unique, and need API 32', () => {
  const base = { id: 'acme-fleet', apiVersion: LICENSE_FEATURES_API_VERSION, permissions: [] };
  const ok = readManifest({ timon: { ...base, license: { features: ['fleet', 'rooms.v2', 'a_b-c'] } } });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.manifest.license, { required: false, features: ['fleet', 'rooms.v2', 'a_b-c'] });
  const none = readManifest({ timon: base });
  assert.equal(none.ok && none.manifest.license.features, undefined, 'absent stays absent');
  for (const features of [['*'], ['fleet*'], ['Fleet'], [''], ['fleet', 'fleet'], ['a'.repeat(65)]]) {
    const res = readManifest({ timon: { ...base, license: { features } } });
    assert.equal(res.ok, false, JSON.stringify(features));
  }
  const older = readManifest({ timon: { ...base, apiVersion: LICENSE_FEATURES_API_VERSION - 1, license: { features: ['fleet'] } } });
  assert.equal(older.ok, false);
  if (!older.ok) assert.match(older.message, /`license.features` needs `apiVersion: 32`/);
});

// ── The facade ───────────────────────────────────────────────────────────────

test('entitled: false without a licence, on Free, expired, revoked; true only with the paid feature', async (t) => {
  const plugin = await pluginWith(t, FLEET);
  const cases: Array<[string, LicenseState, boolean]> = [
    ['no licence', unlicensed('missing'), false],
    ['expired', unlicensed('expired'), false],
    ['revoked', unlicensed('revoked'), false],
    ['deactivated', unlicensed('deactivated'), false],
    ['paid without the feature', paid(['rooms', 'whitelabel']), false],
    ['paid with the feature', paid(['rooms', 'fleet']), true],
  ];
  for (const [label, state, expected] of cases) {
    setLicenseState(state);
    assert.equal(await as(ada, () => plugin.license.entitled('fleet')), expected, label);
    assert.equal(await plugin.license.entitled('fleet'), expected, `${label}, from a job`);
  }
  // Free is the edition `expert`: the edition alone never told paid from free.
  setLicenseState(unlicensed('missing'));
  assert.equal(await as(ada, () => plugin.license.edition()), 'expert');
});

test('entitled is read live: a revocation after a positive answer is seen at the next call', async (t) => {
  const plugin = await pluginWith(t, FLEET);
  setLicenseState(paid(['fleet']));
  assert.equal(await as(ada, () => plugin.license.entitled('fleet')), true);
  setLicenseState(unlicensed('revoked'));
  assert.equal(await as(ada, () => plugin.license.entitled('fleet')), false);
  setLicenseState(paid(['fleet']));
  assert.equal(await as(ada, () => plugin.license.entitled('fleet')), true);
});

test('entitled refuses a feature the manifest does not declare, even one the licence grants', async (t) => {
  setLicenseState(paid(['fleet', 'rooms']));
  const plugin = await pluginWith(t, FLEET);
  for (const feature of ['rooms', 'Fleet', '*', '']) {
    await assert.rejects(as(ada, () => plugin.license.entitled(feature)), (err: unknown) =>
      err instanceof PluginAdminError && err.code === 'invalid' && err.reason === 'feature_not_declared'
      && /is not declared in its manifest/.test(err.message), feature);
  }
  const bare = await pluginWith(t, {});
  await assert.rejects(as(ada, () => bare.license.entitled('fleet')), PluginAdminError, 'no `license.features` at all');
});

test('entitled needs `license:read`, and refuses an anonymous request', async (t) => {
  setLicenseState(paid(['fleet']));
  const plugin = await pluginWith(t, FLEET);
  await assert.rejects(as(anonymous, () => plugin.license.entitled('fleet')), PluginCallerError);
  const without = await pluginWith(t, { ...FLEET, permissions: ['storage'] });
  await assert.rejects(as(ada, () => without.license.entitled('fleet')), PluginPermissionError);
});

// ── The loader ───────────────────────────────────────────────────────────────

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ok');
const PKG = '@fixtures/plugin-ok';

function installed(t: TestContext, patch: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'timon-license-features-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'node_modules', PKG);
  mkdirSync(dirname(dir), { recursive: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const file = join(dir, 'package.json');
  const json = JSON.parse(readFileSync(file, 'utf8')) as { timon: Record<string, unknown> };
  json.timon = { ...json.timon, apiVersion: LICENSE_FEATURES_API_VERSION, ...patch };
  writeFileSync(file, JSON.stringify(json));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { [PKG]: 'file:fixture' } }));
  return root;
}

async function loaderFor(t: TestContext, root: string, opts: { entitled?: (feature: string) => boolean; builtin?: boolean } = {}) {
  const app = express();
  const ctx = new Context();
  await ctx.plugin(createHttpPlugin(app));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const loader = new PluginLoader(ctx, {
    dir: opts.builtin ? mkdtempSync(join(tmpdir(), 'timon-license-features-empty-')) : root,
    host: daemonHost(ctx),
    allowUnsigned: () => true,
    ...(opts.entitled ? { entitled: opts.entitled } : {}),
    ...(opts.builtin ? { publicKeys: [], builtins: () => [{ pkg: PKG, dir: join(root, 'node_modules', PKG), trust: { ok: true } as const }] } : {}),
  });
  t.after(async () => { await loader.dispose(); server.close(); await ctx.fiber.dispose(); });
  const ping = async () => (await fetch(`http://127.0.0.1:${port}/api/plugins/fixture-ok/ping`)).status;
  return { loader, ping };
}

/** The daemon's own wiring (`kernel-boot.ts`). */
const live = (feature: string) => entitledTo(licenseState(), feature);

test('loader: skipped as unlicensed on Free, mounted once a licence grants the feature, unmounted when it goes', async (t) => {
  setLicenseState(unlicensed('missing'));
  const { loader, ping } = await loaderFor(t, installed(t, FLEET), { entitled: live });
  const [held] = await loader.update();
  assert.equal(held?.state, 'skipped');
  assert.equal(held?.reason, 'skipped:unlicensed');
  assert.match(held?.error ?? '', /needs a licence that includes `fleet`/);
  assert.equal(await ping(), 404, 'its host half never ran');

  setLicenseState(paid(['rooms']));
  assert.equal((await loader.update())[0]?.reason, 'skipped:unlicensed', 'paid, without the feature');

  // Activation: the licence route recomposes through `loader.update()`.
  setLicenseState(paid(['fleet']));
  assert.equal((await loader.update())[0]?.state, 'active');
  assert.equal(await ping(), 200);

  setLicenseState(unlicensed('expired'));
  assert.equal((await loader.update())[0]?.reason, 'skipped:unlicensed');
  assert.equal(await ping(), 404, 'unmounted without a restart');
});

test('loader: every declared feature is needed, and no option means no feature', async (t) => {
  setLicenseState(paid(['fleet']));
  const root = installed(t, { license: { features: ['fleet', 'rooms'] } });
  const { loader } = await loaderFor(t, root, { entitled: live });
  const [record] = await loader.update();
  assert.equal(record?.reason, 'skipped:unlicensed');
  assert.match(record?.error ?? '', /`rooms`/);
  assert.doesNotMatch(record?.error ?? '', /`fleet`/, 'names only what is missing');

  const bare = await loaderFor(t, installed(t, FLEET));
  assert.equal((await bare.loader.update())[0]?.reason, 'skipped:unlicensed');
});

test('loader: a built-in that names a feature is held back too, and a plugin naming none is untouched', async (t) => {
  setLicenseState(unlicensed('missing'));
  const builtin = await loaderFor(t, installed(t, FLEET), { entitled: live, builtin: true });
  const [record] = await builtin.loader.update();
  assert.equal(record?.builtin, true);
  assert.equal(record?.reason, 'skipped:unlicensed');

  let read = 0;
  const plain = await loaderFor(t, installed(t, {}), { entitled: () => { read += 1; return false; } });
  assert.equal((await plain.loader.update())[0]?.state, 'active');
  assert.equal(read, 0, 'a plugin naming no feature never reads the licence for one');
});

test('`timon plugin list` and `plugin add` say the same as the loader', async (t) => {
  const { inventory, heldForLicenseFeatures } = await import('./install.js');
  const config = join(mkdtempSync(join(tmpdir(), 'timon-license-features-config-')), 'timon.config.json');
  t.after(() => rmSync(dirname(config), { recursive: true, force: true }));
  const root = installed(t, FLEET);
  const [refused] = inventory(root, config, [], undefined, () => true, () => false);
  assert.equal(refused?.refused, 'skipped:unlicensed');
  assert.match(refused?.message ?? '', /needs a licence that includes `fleet`/);
  assert.equal(refused?.enabled, true, 'still installed and wanted');
  assert.equal(inventory(root, config, [], undefined, () => true, (f) => f === 'fleet')[0]?.refused, null);

  assert.deepEqual(heldForLicenseFeatures({ license: { required: false, features: ['fleet'] } }, () => false), ['fleet']);
  assert.deepEqual(heldForLicenseFeatures({ license: { required: false, features: ['fleet'] } }, () => true), []);
  assert.deepEqual(heldForLicenseFeatures({ license: { required: false } }, () => false), []);
});
