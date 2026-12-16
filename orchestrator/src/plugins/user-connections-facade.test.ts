import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import express, { type Request } from 'express';
import { Context } from '@deepseek-ai/cordis';
import { z } from 'zod';
import { createPluginContext, daemonHost, PluginCallerError, PluginPermissionError, PLUGIN_ROUTE_PREFIX } from './context.js';
import { createHttpPlugin } from '../kernel/http-service.js';
import { createDaemonAuthMiddleware } from '../plugins-bundled/http/auth.js';
import { hashSessionToken, issueSessionToken, SESSION_COOKIE } from '../users/session.js';
import { readManifest, type PluginPermission } from './manifest.js';
import { PluginLoader } from './loader.js';
import { integrationRegistries, integrationRequestIdentity } from './integration-host.js';
import { identityFromRequest, runPluginRequest } from './als.js';
import { PluginPolicyError } from './policy.js';
import { startUserConnections } from './user-connections.js';
import { daemonUserConnectionHost } from './user-connections-host.js';
import { dbApi } from '../db.js';
import { bus, type BusEvent } from '../bus.js';
import type { RequestAuth } from '../users/identity.js';

const pluginId = 'conn-facade';
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

let target: Server;
let base = '';
before(async () => {
  target = createServer((req, res) => {
    if (req.url === '/to-metadata') { res.writeHead(302, { location: 'http://169.254.169.254/' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`hello ${req.headers.authorization ?? ''}`);
  });
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  base = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
});
after(() => { target.close(); });

async function holder(permissions: PluginPermission[], apiVersion = 7, signed = true, app?: express.Express) {
  const root = new Context();
  if (app) await root.plugin(createHttpPlugin(app));
  let ctx!: Context;
  const fiber = await root.plugin({ name: 'holder', apply(inner: Context) { ctx = inner; } });
  cleanup.push(() => root.fiber.dispose());
  const result = readManifest({ timon: { id: pluginId, apiVersion, permissions } }); assert.ok(result.ok);
  const plugin = createPluginContext(ctx, {
    manifest: result.manifest, version: '1.0.0', publisher: { pkg: pluginId, trust: signed ? 'signed' : 'unsigned' },
  }, daemonHost(root));
  return { plugin, dispose: () => fiber.dispose() };
}
function runtime() {
  const db = new Database(':memory:');
  const started = startUserConnections(db, { ...daemonUserConnectionHost(), approvalPolicy: () => 'admin' });
  cleanup.push(() => { started.stop(); db.close(); });
  return started.service;
}
function account(name: string) {
  const id = randomUUID();
  createTestAccount(dbApi, { id, email: `${name}-${id}@example.test`, name, passwordHash: 'unused', status: 'active' });
  grantTestPermissions(dbApi, id, [`plugin:${pluginId}`]);
  return id;
}
const gateway = { name: 'gateway', version: 1, label: 'Gateway', configSchema: z.object({}), secrets: [{ name: 'apiKey', label: 'Key', required: true }] };

const type = `${pluginId}:gateway@1`;
const writePermissions: PluginPermission[] = ['connections:register', 'connections:users:write'];
const pairing = { label: 'Peer', url: 'https://peer.example', secrets: { apiKey: 'secret-pairing-value' } };
function adminSession(): RequestAuth {
  const user = createTestAccount(dbApi, {
    id: randomUUID(), email: `${randomUUID()}@example.test`, name: 'Admin', passwordHash: 'unused', isSuperadmin: true,
  });
  return { kind: 'session', user, isSuperadmin: true };
}
function request<T>(auth: RequestAuth | undefined, fn: () => Promise<T>): Promise<T> {
  return runPluginRequest(identityFromRequest({ auth } as Request), fn);
}

test('pairing requires API 33, the dedicated permission and explicit admission for an unsigned plugin', async () => {
  const old = readManifest({ timon: { id: pluginId, apiVersion: 32, permissions: writePermissions } });
  assert.ok(!old.ok);
  assert.match(old.message, /connections:users:write.*apiVersion: 33/);
  const service = runtime();
  const session = adminSession();
  const missing = await holder(['connections:register', 'connections:write', 'connections:users:read'], 33);
  assert.equal(missing.plugin.can('connections:users:write'), false);
  await assert.rejects(request(session, () => missing.plugin.connections.createOwn(type, pairing)), PluginPermissionError);
  await missing.dispose();
  const unsigned = await holder(writePermissions, 33, false);
  unsigned.plugin.connections.registerType(gateway);
  await assert.rejects(request(session, () => unsigned.plugin.connections.createOwn(type, pairing)), PluginCallerError);
  assert.deepEqual(service.listAll(), []);
});

test('developer admission lets an unsigned plugin manage its own connections in a superadmin browser session', async () => {
  const service = runtime();
  const dir = mkdtempSync(join(tmpdir(), 'timon-dev-pairing-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, 'node_modules', pluginId);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { [pluginId]: 'file:fixture' } }));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: pluginId, version: '1.0.0', type: 'module', main: 'index.js',
    timon: { id: pluginId, apiVersion: 33, permissions: writePermissions },
  }));
  writeFileSync(join(pkg, 'index.js'), `
    export function apply(ctx) {
      ctx.connections.registerType({ name: 'gateway', version: 1, label: 'Gateway', configSchema: { parse: () => ({}) } });
      ctx.router().post('/pair', async (_req, res) => {
        const saved = await ctx.connections.createOwn('${type}', { label: 'Peer', url: 'https://peer.example' });
        const updated = await ctx.connections.updateOwn(saved.id, { label: 'Updated' });
        await ctx.connections.removeOwn(saved.id);
        res.json({ owner: saved.identity.ownerUserId, label: updated.label });
      });
    }
  `);
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'test-daemon', required: true }));
  const root = new Context();
  await root.plugin(createHttpPlugin(app));
  cleanup.push(() => root.fiber.dispose());
  let developer = false;
  const loader = new PluginLoader(root, { dir, host: daemonHost(root), allowUnsigned: () => developer });
  cleanup.push(() => loader.dispose());
  assert.equal((await loader.update())[0]?.reason, 'skipped:unsigned');
  developer = true;
  const [record] = await loader.update();
  assert.equal(record?.state, 'active', record?.error ?? '');
  assert.equal(record?.signed, false);
  const server = app.listen(0, '127.0.0.1');
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PLUGIN_ROUTE_PREFIX}/${pluginId}/pair`;
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  const owner = adminSession().user!.id;
  const token = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(token), userId: owner, expiresAt: Date.now() + 600_000 });
  const response = await fetch(url, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}` } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { owner, label: 'Updated' });
  assert.deepEqual(service.listAll(), []);
  developer = false;
  assert.equal((await loader.update())[0]?.reason, 'skipped:unsigned');
  assert.equal(integrationRegistries.connectionTypes.get(type), undefined);
});

test('a peer callback cannot approve a connection. Only the inviting admin can finish on refresh', async () => {
  const service = runtime();
  const { plugin } = await holder(writePermissions, 33);
  plugin.connections.registerType(gateway);
  const inviter = adminSession();
  const member = dbApi.getUserById(account('member'))!;
  const pending = { ...pairing, ownerUserId: inviter.user!.id };
  const create = () => plugin.connections.createOwn(type, pending);
  const denied: (RequestAuth | undefined)[] = [
    undefined, { kind: 'session', user: member, isSuperadmin: false },
    { ...inviter, kind: 'daemon-token' }, { ...inviter, kind: 'api-token', missionId: 'running' },
    { ...inviter, kind: 'device' }, { ...inviter, kind: 'chrome-extension' },
  ];
  await assert.rejects(create(), /browser session/);
  for (const auth of denied) await assert.rejects(request(auth, create), /browser session/);
  await assert.rejects(request(adminSession(), create), /owner mismatch/);
  assert.deepEqual(service.listAll(), []);
  const saved = await request(inviter, create);
  assert.equal(saved.identity.ownerUserId, pending.ownerUserId);
  assert.equal(service.store.get(saved.id)?.approvedBy, pending.ownerUserId);
  assert.equal(saved.approval, 'approved');
  assert.equal(saved.enabled, true);
  for (const auth of denied) {
    await assert.rejects(request(auth, () => plugin.connections.updateOwn(saved.id, { enabled: false })), /browser session/);
    await assert.rejects(request(auth, () => plugin.connections.removeOwn(saved.id)), /browser session/);
  }
  assert.equal(service.store.get(saved.id)?.revision, 1);
});

test('a browser can pair through a signed plugin route but a callback after its response cannot reuse the session', async () => {
  const service = runtime();
  const session = adminSession();
  const token = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(token), userId: session.user!.id, expiresAt: Date.now() + 600_000 });
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'test-daemon', required: true }));
  const { plugin } = await holder(writePermissions, 33, true, app);
  plugin.connections.registerType(gateway);
  const late = Promise.withResolvers<string>();
  plugin.router().post('/pair', async (_req, res) => {
    const connection = await plugin.connections.createOwn(type, pairing);
    res.once('finish', () => {
      void plugin.connections.removeOwn(connection.id).then(() => late.resolve('removed'), (e: Error) => late.resolve(e.message));
    });
    res.json(connection);
  });
  const server = app.listen(0, '127.0.0.1');
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PLUGIN_ROUTE_PREFIX}/${pluginId}/pair`;
  const response = await fetch(url, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}` } });
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /secret-pairing-value/);
  assert.match(await late.promise, /browser session/);
  assert.equal(service.listAll().length, 1);
});

test('even a superadmin cannot reach a different plugin, another owner or an unregistered type through the facade', async () => {
  const service = runtime();
  const { plugin } = await holder(writePermissions, 33);
  const unregister = plugin.connections.registerType(gateway);
  const other = integrationRegistries.connectionTypes.register('another', gateway);
  cleanup.push(other.dispose);
  const session = adminSession();
  const foreign = await service.create({ userId: session.user!.id, isAdmin: true }, { ...pairing, type: other.id });
  const another = await service.create({ userId: account('another'), isAdmin: false }, { ...pairing, type });
  await request(session, async () => {
    await assert.rejects(plugin.connections.createOwn(other.id, pairing), /unavailable/);
    const saved = await plugin.connections.createOwn(type, pairing);
    for (const row of [foreign, another, saved]) {
      if (row === saved) unregister();
      await assert.rejects(plugin.connections.updateOwn(row.id, { label: 'taken' }), /not found/);
      await assert.rejects(plugin.connections.removeOwn(row.id), /not found/);
      assert.equal(service.store.get(row.id)?.revision, 1);
    }
  });
});

test('writes validate the form, seal and rotate keys, and expose only metadata in results, events and logs', async (t) => {
  const service = runtime();
  const { plugin } = await holder(writePermissions, 33);
  plugin.connections.registerType({ ...gateway, configSchema: z.object({ region: z.string() }).strict() });
  const session = adminSession();
  const owner = session.user!.id;
  const events: Extract<BusEvent, { kind: 'plugin_connection' }>[] = [];
  const listen = (e: BusEvent) => { if (e.kind === 'plugin_connection') events.push(e); };
  bus.on('event', listen);
  t.after(() => { bus.off('event', listen); });
  const logs: unknown[] = [];
  for (const key of ['log', 'info', 'warn', 'error'] as const) t.mock.method(console, key, (...args: unknown[]) => logs.push(args));
  await request(session, async () => {
    const input = { ...pairing, config: { region: 'west' } };
    for (const invalid of [
      { ...input, type: 'another:gateway@1' }, { ...input, approval: 'approved' }, pairing,
      { ...input, secrets: {} }, { ...input, secrets: { apiKey: '', surprise: 'key' } },
      { ...input, url: `https://peer.example/?key=${pairing.secrets.apiKey}` },
      { ...input, url: 'http://169.254.169.254/' },
    ]) {
      await assert.rejects(plugin.connections.createOwn(type, invalid), (error: Error) => !error.message.includes(pairing.secrets.apiKey));
    }
    assert.deepEqual(events, []);
    const created = await plugin.connections.createOwn(type, input);
    const key = `@connections/${created.id}/apiKey`;
    assert.deepEqual(created.secrets, ['apiKey']);
    assert.equal('approvedBy' in created, false);
    assert.equal(service.secret(pluginId, owner, created.id, 'apiKey'), pairing.secrets.apiKey);
    assert.ok(!dbApi.pluginKvGet(pluginId, key)!.includes(pairing.secrets.apiKey));
    await assert.rejects(plugin.connections.userSecret(owner, created.id, 'apiKey'), PluginPermissionError);
    await assert.rejects(plugin.connections.updateOwn(created.id, { secrets: { apiKey: null } }), /required/);
    const forged = { enabled: false, ownerUserId: 'other' };
    await assert.rejects(plugin.connections.updateOwn(created.id, forged), /Invalid/);
    await assert.rejects(plugin.connections.removeOwn('bad-id'), /Invalid/);
    const updated = await plugin.connections.updateOwn(created.id, { label: 'New', secrets: { apiKey: 'rotated-peer-key' } });
    assert.equal(updated.label, 'New');
    assert.equal(service.secret(pluginId, owner, created.id, 'apiKey'), 'rotated-peer-key');
    await plugin.connections.removeOwn(created.id);
    assert.equal(dbApi.pluginKvGet(pluginId, key), undefined);
    assert.deepEqual(service.listAll(), []);
    const audit = dbApi.listAuditLog(50).filter((row) => row.target === created.id);
    assert.equal(audit.length, 3);
    assert.ok(audit.every((row) => row.actor === `plugin:${pluginId}` && row.user_id === owner));
    assert.deepEqual(events.map((e) => e.event), ['created', 'updated', 'removed']);
    assert.ok(events.every((e) => e.origin.kind === 'plugin' && e.origin.id === pluginId && e.connectionId === created.id));
    assert.doesNotMatch(JSON.stringify({ created, updated, events, audit, logs }), /secret-pairing-value|rotated-peer-key/);
  });
});

test('a plugin without the permissions cannot declare types, read a user\'s connections or fetch', async () => {
  runtime();
  const { plugin } = await holder([]);
  assert.throws(() => plugin.connections.registerType(gateway), PluginPermissionError);
  await assert.rejects(plugin.connections.forUser(account('nobody')), PluginPermissionError);
  await assert.rejects(plugin.connections.userSecret('u', 'c', 'apiKey'), PluginPermissionError);
  assert.equal(plugin.fetch, undefined);
  assert.equal(integrationRegistries.connectionTypes.get(`${pluginId}:gateway@1`), undefined);
});

test('the plugin reads one account\'s connection and secret; a request only reads its own caller', async () => {
  const service = runtime();
  const { plugin, dispose } = await holder(['connections:register', 'connections:users:read', 'storage']);
  plugin.connections.registerType(gateway);
  const alice = account('alice'); const bob = account('bob');
  const created = await service.create({ userId: alice, isAdmin: true }, {
    type: `${pluginId}:gateway@1`, label: 'A', url: `${base}/v1`, allowPrivateNetwork: true, secrets: { apiKey: 'sk-alice' },
  });
  const [own] = await plugin.connections.forUser(alice);
  assert.equal(own?.id, created.id); assert.deepEqual(own?.secrets, ['apiKey']);
  assert.equal(JSON.stringify(own).includes('sk-alice'), false);
  assert.equal(await plugin.connections.userSecret(alice, created.id, 'apiKey'), 'sk-alice');
  assert.equal(await plugin.connections.userSecret(bob, created.id, 'apiKey'), undefined);
  assert.deepEqual(await plugin.connections.forUser(bob), []);
  // Inside Bob's request, Alice's connections are not his to read.
  await runPluginRequest(integrationRequestIdentity(pluginId, bob), async () => {
    await assert.rejects(plugin.connections.forUser(alice), PluginCallerError);
    await assert.rejects(plugin.connections.userSecret(alice, created.id, 'apiKey'), PluginCallerError);
    assert.deepEqual(await plugin.connections.forUser(bob), []);
  });
  // Free storage cannot read or forge the sealed rows.
  await assert.rejects(plugin.storage.kv.get(`@connections/${created.id}/apiKey`), /reserved/);
  assert.equal((await plugin.storage.kv.list()).some((row) => row.key.startsWith('@connections/')), false);
  await dispose();
  assert.equal(integrationRegistries.connectionTypes.get(`${pluginId}:gateway@1`), undefined);
});

test('ctx.fetch reaches an approved origin, not a pending one, and never metadata', async () => {
  const service = runtime();
  const { plugin } = await holder(['connections:register', 'http:outbound']);
  plugin.connections.registerType(gateway);
  const alice = account('carol');
  await assert.rejects(plugin.fetch!(`${base}/v1`), PluginPolicyError);
  const pending = await service.create({ userId: alice, isAdmin: false }, {
    type: `${pluginId}:gateway@1`, label: 'A', url: `${base}/v1`, allowPrivateNetwork: true, secrets: { apiKey: 'k' },
  });
  await assert.rejects(plugin.fetch!(`${base}/v1`), PluginPolicyError);
  service.decide({ userId: 'admin', isAdmin: true }, pending.id, 'approved');
  const response = await plugin.fetch!(`${base}/v1/health`, { headers: { authorization: 'Bearer k' } });
  assert.equal(await response.text(), 'hello Bearer k');
  await assert.rejects(plugin.fetch!(`${base}/to-metadata`), /never reachable|neither an approved/);
  await assert.rejects(plugin.fetch!('http://169.254.169.254/latest/meta-data/'), PluginPolicyError);
  await assert.rejects(plugin.fetch!('http://example.com/'), PluginPolicyError);
});
