/**
 * A `strict_agent` task leaves a dry backend only for a fallback someone
 * declared (TODO #1383): its own, or its series' rule. The equivalence matrix
 * and the global setting, which move any other task, leave it where it is, at
 * spawn and in a series switchover alike.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-strict-fallback-test-'));
process.env.TIMON_FALLBACK_ENABLED = '1';
process.env.TIMON_FALLBACK_BACKEND = 'codex';
process.env.TIMON_FALLBACK_MODEL = '';
process.env.TIMON_FALLBACK_COOLDOWN_MS = '3600000';

const { dbApi } = await import('./db.js');
const { mountOfficialProviders, stubCliBinaries } = await import('../tests/helpers/official-providers.js');
await stubCliBinaries('grok');
await mountOfficialProviders();
const { noteBackendRateLimit, clearBackendCooldown, fallbackFor, switchSeriesToFallback } = await import('./backend-fallback.js');
const { setBackendBinaryAvailabilityForTest } = await import('./backends/binary-check.js');
setBackendBinaryAvailabilityForTest(() => true);

const dry = (backend: string): void => noteBackendRateLimit(backend, {
  kind: 'rate_limit', window: 'five_hour', resetsAt: null, source: 'event', pending: false,
});

test('nothing declared: no redirection, where an ordinary task would move', () => {
  const seriesId = randomUUID();
  assert.ok(fallbackFor('claude', { seriesId, scope: 'code' }), 'the global setting moves an ordinary task');
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code', declaredOnly: true }), null);
});

test('a series rule or the task\'s own fallback still moves it', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesFallback(seriesId, 'code', 'grok', 'grok-4.6');
  assert.deepEqual(fallbackFor('claude', { seriesId, scope: 'code', declaredOnly: true }), { backend: 'grok', model: 'grok-4.6' });
  assert.deepEqual(
    fallbackFor('claude', { seriesId: randomUUID(), scope: 'code', declaredOnly: true }, { backend: 'codex', model: 'gpt-5.6-terra' }),
    { backend: 'codex', model: 'gpt-5.6-terra' },
  );
});

test('a series switchover leaves the strict tasks on their backend unless a fallback was declared', async () => {
  const pilot = randomUUID();
  dbApi.createMission(pilot, 'a.main', 'pilot');
  const loose = randomUUID();
  const strict = randomUUID();
  const common = { creatorMissionId: pilot, type: 'review' as const, backendOverride: 'codex', modelOverride: 'gpt-5.6-sol' };
  dbApi.createTask(loose, 'review', 'a.reviewer', common);
  dbApi.createTask(strict, 'review', 'a.reviewer', { ...common, strictAgent: true });
  const seriesId = dbApi.seriesIdForMission(pilot)!;
  clearBackendCooldown('claude');
  clearBackendCooldown('grok');
  dry('codex');
  try {
    await switchSeriesToFallback(seriesId, { pilotMissionId: pilot, reason: 'codex dry' });
    assert.notEqual(dbApi.getTask(loose)?.backend_override, 'codex', 'the ordinary task leaves');
    assert.equal(dbApi.getTask(strict)?.backend_override, 'codex', 'the strict one stays');

    // A declared rule moves both.
    dbApi.setSeriesFallback(seriesId, 'review', 'grok', 'grok-4.6');
    await switchSeriesToFallback(seriesId, { pilotMissionId: pilot, ruleScope: 'review' });
    assert.equal(dbApi.getTask(strict)?.backend_override, 'grok');
  } finally {
    clearBackendCooldown('codex');
  }
});
