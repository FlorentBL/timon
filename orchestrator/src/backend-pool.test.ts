/**
 * The model pool: a list instead of one fallback, chosen again at every launch
 * from what works at that moment, and a refused account that waits without
 * leaving an empty conversation behind.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const home = mkdtempSync(join(tmpdir(), 'timon-pool-test-'));
process.env.TIMON_HOME = home;
process.env.TIMON_FALLBACK_ENABLED = '1';
// The dispatcher starts nothing on a loaded machine, and a CI runner often is one.
process.env.TIMON_LOAD_THRESHOLD = '1000';
await import('../tests/helpers/paid-license.js');

const { dbApi } = await import('./db.js');
const accounts = await import('./backends/accounts.js');
const { setSetting } = await import('./settings.js');
const { POOL_SETTING } = await import('./backend-pool-config.js');
const { llmPool, notePoolMiss, refreshPoolQuota, setPoolUsageForTest } = await import('./backend-pool.js');
const {
  backendResumeRoute, clearBackendCooldown, fallbackFor, redirectIfStillDry, redirectTaskSpawn, switchSeriesToFallback,
} = await import('./backend-fallback.js');
const { setUsageProbeForTest } = await import('./backend-recheck.js');
const { setBackendBinaryAvailabilityForTest } = await import('./backends/binary-check.js');
const { setProviderSignInForTest } = await import('./backends/sign-in-state.js');
const { dispatch, requeueBackendBlockedTasks } = await import('./dispatcher.js');
const { mountOfficialProviders, stubCliBinaries } = await import('../tests/helpers/official-providers.js');
// Grok only exists as a backend where its CLI is found: without a stub, these tests need it installed.
await stubCliBinaries('grok');
await mountOfficialProviders();
setBackendBinaryAvailabilityForTest(() => true);

const robin = createTestAccount(dbApi, { email: 'robin@example.com', name: 'Robin', passwordHash: 'x', isSuperadmin: true });
const ada = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: 'x' });
const work = accounts.createBackendAccount({ backend: 'claude', name: 'Work', ownerUserId: robin.id });
const spare = accounts.createBackendAccount({ backend: 'codex', name: 'Spare', ownerUserId: robin.id });
const workId = `claude@${work.id}`;
const spareId = `codex@${spare.id}`;

type Entry = { backend: string; model?: string; level?: 'flagship' | 'mid' | 'small' };
function pool(value: Record<string, Entry[]>): void {
  assert.deepEqual(setSetting(POOL_SETTING, JSON.stringify(value)), { ok: true });
}
function dry(backend: string): void {
  dbApi.setBackendCooldown(backend, Date.now() + 3_600_000, 'five_hour', true, 'rate_limit');
}
const used = (utilization: number) => ({
  windows: { five_hour: { utilization, resets_at: new Date(Date.now() + 3_600_000).toISOString() } }, extra: null,
});
const code = (extra: object = {}) => ({
  seriesId: null, scope: 'code' as const, fromModel: 'opus', ownerUserId: robin.id, ...extra,
});
const THREE: Entry[] = [
  { backend: 'codex', model: 'gpt-a', level: 'flagship' },
  { backend: spareId, model: 'gpt-a', level: 'flagship' },
  { backend: 'grok', model: 'grok-m', level: 'mid' },
];

beforeEach(() => {
  setSetting(POOL_SETTING, null);
  setPoolUsageForTest(async () => null);
  setUsageProbeForTest(async () => null);
  for (const b of ['claude', 'codex', 'grok']) setProviderSignInForTest(b, true);
  for (const b of ['claude', 'codex', 'grok', workId, spareId]) clearBackendCooldown(b);
  accounts.setBackendAccountStatus(work.id, 'active');
  accounts.setBackendAccountStatus(spare.id, 'active');
});

test('a listed provider signed out on this machine is skipped', () => {
  pool({ default: THREE });
  dry('claude');
  setProviderSignInForTest('codex', false);
  assert.equal(fallbackFor('claude', code())?.backend, spareId, 'an account has its own sign-in');
  dry(spareId);
  setProviderSignInForTest('grok', false);
  assert.equal(fallbackFor('claude', code()), null);
});

test('the second model out too: the third one takes the task', () => {
  pool({ default: THREE });
  for (const b of ['claude', 'codex']) dry(b);
  assert.deepEqual(fallbackFor('claude', code()), { backend: spareId, model: 'gpt-a' });
  dry(spareId);
  assert.deepEqual(fallbackFor('claude', code()), { backend: 'grok', model: 'grok-m' });
});

test('same level: the connection with the most quota left wins, the order settles a tie', async () => {
  pool({ default: THREE });
  dry('claude');
  assert.equal(fallbackFor('claude', code())?.backend, 'codex', 'nothing known: the order');
  setPoolUsageForTest(async (b) => (b === 'codex' ? used(90) : used(20)));
  await refreshPoolQuota('code');
  assert.equal(fallbackFor('claude', code())?.backend, spareId);
  setPoolUsageForTest(async (b) => (b === 'codex' ? used(21) : used(20)));
  await refreshPoolQuota('code');
  assert.equal(fallbackFor('claude', code())?.backend, 'codex');
});

test('a usage reading that fails is an unknown quota, not a failure', async () => {
  pool({ default: THREE });
  dry('claude');
  setPoolUsageForTest(async () => { throw new Error('503'); });
  await refreshPoolQuota('code');
  assert.equal(fallbackFor('claude', code())?.backend, 'codex');
});

test('one level down at most, and never for critical work', () => {
  pool({ default: [{ backend: 'grok', model: 'grok-m', level: 'mid' }] });
  dry('claude');
  assert.equal(fallbackFor('claude', code())?.backend, 'grok');
  assert.equal(fallbackFor('claude', code({ critical: true })), null);
  pool({ default: [{ backend: 'grok', model: 'grok-m', level: 'small' }] });
  assert.equal(fallbackFor('claude', code()), null);
});

test('Timon never leaves the pool, and a kind of work may have its own', () => {
  pool({ default: [{ backend: 'codex', model: 'gpt-a', level: 'flagship' }], review: [{ backend: 'grok', model: 'grok-m', level: 'flagship' }] });
  dry('claude');
  assert.equal(fallbackFor('claude', { ...code(), scope: 'review' })?.backend, 'grok');
  dry('codex');
  assert.equal(fallbackFor('claude', code()), null, 'grok is free but not listed for code');
});

test('an account someone else owns is not offered to a member', () => {
  pool({ default: [{ backend: spareId, model: 'gpt-a', level: 'flagship' }] });
  dry('claude');
  assert.equal(fallbackFor('claude', code({ ownerUserId: ada.id })), null);
  assert.equal(fallbackFor('claude', code({ ownerUserId: null })), null);
});

test('declared refusals and strict tasks still hold', () => {
  pool({ default: THREE });
  dry('claude');
  assert.equal(fallbackFor('claude', code(), { backend: 'none', model: null }), null);
  assert.equal(fallbackFor('claude', code({ declaredOnly: true })), null);
  dry('codex');
  assert.equal(fallbackFor('claude', code(), { backend: 'codex', model: null })?.backend, spareId, 'a dead declared fallback drops to the pool');
});

test('a signed-out or deleted account moves to the pool, with no exclusion recorded', async () => {
  pool({ default: THREE });
  accounts.setBackendAccountStatus(work.id, 'reauth');
  assert.equal((await redirectTaskSpawn(workId, code()))?.backend, 'codex');
  assert.equal((await redirectTaskSpawn('claude@0000000000', code()))?.backend, 'codex');
  assert.equal((await redirectIfStillDry(workId, { seriesId: null, scope: 'orchestrator', fromModel: 'opus', ownerUserId: robin.id }))?.backend, 'codex');
  assert.equal(backendResumeRoute(workId, code()), 'fallback');
});

test('a signed-out entry of the pool is skipped', () => {
  pool({ default: [{ backend: spareId, model: 'gpt-a', level: 'flagship' }, { backend: 'grok', model: 'g', level: 'flagship' }] });
  dry('claude');
  accounts.setBackendAccountStatus(spare.id, 'reauth');
  assert.equal(fallbackFor('claude', code())?.backend, 'grok');
});

test('without a pool a signed-out account still never moves on its own', async () => {
  accounts.setBackendAccountStatus(work.id, 'reauth');
  assert.equal(await redirectTaskSpawn(workId, code()), null);
  assert.equal(await redirectIfStillDry(workId, { seriesId: null, scope: 'orchestrator', fromModel: 'opus', ownerUserId: robin.id }), null);
  assert.equal(backendResumeRoute(workId, code()), null, 'and waits');
  accounts.setBackendAccountStatus(work.id, 'active');
  assert.equal(backendResumeRoute(workId, code()), 'reopened');
});

test('a pair that died on a task is not offered to it again, only to the others', async () => {
  pool({ default: THREE });
  const taskId = randomUUID();
  notePoolMiss(taskId, 'claude', 'opus');
  assert.equal((await redirectTaskSpawn('claude', code({ taskId })))?.backend, 'codex', 'the planned pair failed on it');
  notePoolMiss(taskId, 'codex', 'gpt-a');
  assert.equal((await redirectTaskSpawn('claude', code({ taskId })))?.backend, spareId);
  assert.equal(await redirectTaskSpawn('claude', code({ taskId: randomUUID() })), null);
});

test('a series on a dry backend is freed, and no choice is written on its tasks', async () => {
  pool({ default: THREE });
  const pilot = randomUUID();
  dbApi.createMission(pilot, 'a.main', 'pilot', undefined);
  const id = randomUUID();
  dbApi.createTask(id, 'work', 'a.coder', { creatorMissionId: pilot, type: 'code', backendOverride: 'claude', modelOverride: 'opus' });
  dbApi.setTaskInterrupted(id, 'rate_limit', 'limit', null);
  dry('claude');
  await switchSeriesToFallback(dbApi.seriesIdForMission(pilot)!, { pilotMissionId: pilot, reason: 'dry' });
  const task = dbApi.getTask(id)!;
  assert.equal(task.backend_override, 'claude');
  assert.equal(task.status, 'PENDING');
  dbApi.updateTaskStatus(id, 'DONE');
});

test('a refused account blocks its task once, with no mission, and lets it go when it is back', async () => {
  const agentDir = join(home, 'agents', 'a.worker');
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, 'config.json'), JSON.stringify({ name: 'a.worker', backend: workId, model: 'opus', cwd: home }));
  writeFileSync(join(agentDir, 'system-prompt.md'), 'x');
  accounts.setBackendAccountStatus(work.id, 'reauth');
  const id = randomUUID();
  dbApi.createTask(id, 'work', 'a.worker', { type: 'chore', ownerUserId: robin.id });
  await dispatch();
  const blocked = dbApi.getTask(id)!;
  assert.equal(blocked.status, 'BLOCKED', blocked.blocked_reason ?? '');
  assert.equal(blocked.interrupted_reason, 'backend_unavailable');
  assert.equal(blocked.requeue_count ?? 0, 0);
  assert.equal(blocked.mission_id, null);
  assert.equal(dbApi.listMissions().filter((m) => m.agent_name === 'a.worker').length, 0);
  const later = Date.now() + 3_600_000;
  assert.equal(requeueBackendBlockedTasks(later), 0, 'still signed out');
  accounts.setBackendAccountStatus(work.id, 'active');
  assert.equal(requeueBackendBlockedTasks(later), 1);
  assert.equal(dbApi.getTask(id)!.status, 'PENDING');
});

test('a malformed pool is refused on write', () => {
  assert.equal(setSetting(POOL_SETTING, '{"default":"codex"}').ok, false);
  assert.equal(setSetting(POOL_SETTING, 'codex').ok, false);
  assert.deepEqual(llmPool('code'), []);
});
