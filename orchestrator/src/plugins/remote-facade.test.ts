/**
 * What a fleet plugin can do about remote execution (API 32): read the
 * capability this machine publishes, mark a spawn or a task as caused by
 * another machine. Each refusal (manifest, anonymous caller, malformed
 * origin, a machine that runs no remote mission) comes before what passes.
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-plugin-remote-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { readManifest, PLUGIN_API_VERSION } = await import('./manifest.js');
const { createPluginContext, daemonHost, PluginPermissionError, PluginCallerError, PluginMissionError } = await import('./context.js');
const { runPluginRequest } = await import('./als.js');
const { dbApi } = await import('../db.js');
const { PluginTaskError } = await import('./tasks-facade.js');
const { config, setConfig } = await import('../config/load.js');
const { agentDir } = await import('../paths.js');
const { REMOTE_ORIGIN_META_KEY } = await import('../remote-origin.js');
const { TimonConfigSchema } = await import('../config/schema.js');
import type { TimonConfig } from '../config/schema.js';

// The operator approved the plugin's spawns: what is tested is the remote mark, not the policy.
setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: ['acme-fleet'] } } }));

const ada = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: 'unused', isSuperadmin: false });
grantTestPermissions(dbApi, ada.id, ['missions:spawn', 'kanban:write']);
const asAda = <T>(fn: () => Promise<T>) => runPluginRequest({
  viewer: { id: ada.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(ada.id) },
  user: { id: ada.id, email: ada.email, name: ada.name, is_superadmin: false },
  ownerUserId: ada.id,
}, fn);
const asAnonymous = <T>(fn: () => Promise<T>) => runPluginRequest({ viewer: null, user: undefined, ownerUserId: null }, fn);

mkdirSync(agentDir('worker'), { recursive: true });
writeFileSync(join(agentDir('worker'), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, permission_mode: 'auto' }));
writeFileSync(join(agentDir('worker'), 'system-prompt.md'), 'Test agent.');

type SpawnCall = Record<string, unknown>;

async function pluginWith(permissions: string[]) {
  const holder = new Context();
  let inner!: Context;
  await holder.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
  const res = readManifest({ timon: { id: 'acme-fleet', apiVersion: PLUGIN_API_VERSION, permissions } });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error('unreachable');
  const base = daemonHost(holder);
  const spawns: SpawnCall[] = [];
  // The spawn is recorded, not run: what reaches it is what the facade decided.
  const host = { ...base, missions: { ...base.missions, spawn: async (input: SpawnCall) => { spawns.push(input); return 'mission-1'; } } };
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.0.0' }, host);
  return { plugin, spawns, dispose: () => holder.fiber.dispose() };
}

async function withIsolation<T>(patch: Partial<TimonConfig['host']['isolation']>, run: () => Promise<T>): Promise<T> {
  const live = config();
  setConfig({ ...live, host: { ...live.host, isolation: { ...live.host.isolation, ...patch } } });
  try {
    return await run();
  } finally {
    setConfig(live);
  }
}

const missionCode = (code: string) => (err: unknown) => err instanceof PluginMissionError && err.code === code;

test('system.remoteExecution: the manifest, then an authenticated caller; never anonymous', async () => {
  const without = await pluginWith(['missions:spawn']);
  await assert.rejects(asAda(() => without.plugin.system.remoteExecution()), PluginPermissionError);
  await without.dispose();

  const { plugin, dispose } = await pluginWith(['system:read']);
  await assert.rejects(asAnonymous(() => plugin.system.remoteExecution()), PluginCallerError);
  const read = await asAda(() => plugin.system.remoteExecution());
  assert.ok(['qualified', 'refused', 'unisolated'].includes(read.state));
  assert.deepEqual(Object.keys(read).sort(), ['detail', 'policy', 'reason', 'state']);
  assert.deepEqual(await plugin.system.remoteExecution(), read, 'a job reads it too');
  await withIsolation({ filesystem: 'off' }, async () => {
    assert.deepEqual(await plugin.system.remoteExecution(), { state: 'refused', policy: 'isolated', reason: 'off', detail: 'host.isolation.filesystem is "off".' });
  });
  await dispose();
});

test('missions.spawn({ remote }): a malformed origin is invalid, a machine that runs no remote mission refuses it before any mission', async () => {
  const { plugin, spawns, dispose } = await pluginWith(['missions:spawn']);
  for (const remote of [{}, { machine: '' }, { machine: 'a\nb' }, 'studio']) {
    await assert.rejects(asAda(() => plugin.missions.spawn({ agent: 'worker', mission: 'go', remote: remote as { machine: string } })), missionCode('invalid'));
  }
  await withIsolation({ filesystem: 'off' }, async () => {
    await assert.rejects(asAda(() => plugin.missions.spawn({ agent: 'worker', mission: 'go', remote: { machine: 'studio-mac' } })), missionCode('remote_execution_refused'));
    // A local spawn is not concerned.
    assert.equal(await asAda(() => plugin.missions.spawn({ agent: 'worker', mission: 'go' })), 'mission-1');
  });
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0]?.remote, undefined);
  await dispose();
});

test('missions.spawn({ remote }): the parsed origin reaches the spawn, never the caller\'s object', async () => {
  const { plugin, spawns, dispose } = await pluginWith(['missions:spawn']);
  await withIsolation({ remoteExecution: 'unisolated' }, async () => {
    await asAda(() => plugin.missions.spawn({
      agent: 'worker', mission: 'go', remote: { machine: '  studio-mac ', extra: 'dropped' } as { machine: string },
      meta: { [REMOTE_ORIGIN_META_KEY]: { machine: 'forged' } },
    }));
  });
  assert.deepEqual(spawns[0]?.remote, { machine: 'studio-mac' });
  assert.equal(spawns[0]?.channel, 'plugin:acme-fleet');
  await dispose();
});

test('kanban.add({ remote }): stored on the task, checked, refused on a mirror', async () => {
  const { plugin, dispose } = await pluginWith(['kanban:write', 'kanban:read']);
  const placed = await asAda(() => plugin.kanban.add({ title: 'Placed work', agent: 'worker', remote: { machine: 'studio-mac' } }));
  assert.deepEqual(JSON.parse(dbApi.getTask(placed.id)?.remote_origin ?? 'null'), { machine: 'studio-mac' });
  const local = await asAda(() => plugin.kanban.add({ title: 'Local work', agent: 'worker' }));
  assert.equal(dbApi.getTask(local.id)?.remote_origin ?? null, null);
  const codeOf = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { return err instanceof PluginTaskError ? err.code : String(err); }
    return undefined;
  };
  assert.equal(await codeOf(() => asAda(() => plugin.kanban.add({ title: 'Bad', agent: 'worker', remote: { machine: '' } }))), 'invalid');
  assert.equal(await codeOf(() => asAda(() => plugin.kanban.add({ title: 'Mirror', mirror: true, remote: { machine: 'studio-mac' } }))), 'invalid');
  await dispose();
});
