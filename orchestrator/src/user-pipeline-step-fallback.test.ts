/**
 * Where a user pipeline step's fallback sits in the quota cascade
 * (`fallbackFor`, fed by `taskFallbackOf`): the task's own fallback first, then
 * the series plan's rules (group, then series, per role), then the step's,
 * then the automatic levels and the global setting. A step's `none` stops the
 * cascade only once nothing above it decided; a `none` above it stops it
 * whatever the step says.
 *
 * `npm test -- src/user-pipeline-step-fallback.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-step-fallback-test-'));
process.env.TIMON_FALLBACK_ENABLED = '1';
process.env.TIMON_FALLBACK_BACKEND = 'codex';
process.env.TIMON_FALLBACK_MODEL = '';
process.env.TIMON_FALLBACK_COOLDOWN_MS = '3600000';

const { dbApi } = await import('./db.js');
type TaskRow = import('./db.js').TaskRow;
const { mountOfficialProviders, stubCliBinaries } = await import('../tests/helpers/official-providers.js');
await stubCliBinaries('grok');
await mountOfficialProviders();
const { fallbackFor, clearBackendCooldown } = await import('./backend-fallback.js');
const { setBackendBinaryAvailabilityForTest } = await import('./backends/binary-check.js');
const { taskFallbackOf } = await import('./user-pipeline-step.js');
setBackendBinaryAvailabilityForTest(() => true);

/** The two fallback columns of a task; the rest is never read here. */
function task(backend: string | null = null, model: string | null = null): TaskRow {
  return { fallback_backend_override: backend, fallback_model_override: model } as TaskRow;
}
const stepGrok = { fallbackBackend: 'grok', fallbackModel: 'grok-4.6' };
const stepNone = { fallbackBackend: 'none' };

test('with nothing above it, the step\'s fallback wins over the automatic levels and the global setting', () => {
  clearBackendCooldown('grok');
  const seriesId = randomUUID();
  const target = fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task(), stepGrok));
  assert.deepEqual(target, { backend: 'grok', model: 'grok-4.6' });
});

test('the task\'s own fallback wins over the step, and its none stops everything', () => {
  const seriesId = randomUUID();
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task('codex'), stepGrok))?.backend, 'codex');
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task('none'), stepGrok)), null);
});

test('the series rule for the role wins over the step', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesFallback(seriesId, 'code', 'codex', null);
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task(), stepGrok))?.backend, 'codex');
  // Another role has no rule: the step's applies there.
  assert.equal(fallbackFor('claude', { seriesId, scope: 'review' }, taskFallbackOf(task(), stepGrok))?.backend, 'grok');
});

test('the group rule wins over the step', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesGroupFallback(seriesId, 'hard', '*', 'codex', null);
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code', planGroup: 'hard' }, taskFallbackOf(task(), stepGrok))?.backend, 'codex');
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code', planGroup: 'easy' }, taskFallbackOf(task(), stepGrok))?.backend, 'grok');
});

test('a step\'s none never cancels the planner\'s rule, and stops the cascade when no rule decided', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesFallback(seriesId, 'code', 'codex', null);
  dbApi.setSeriesGroupFallback(seriesId, 'hard', 'review', 'grok', 'grok-4.6');
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task(), stepNone))?.backend, 'codex');
  assert.equal(fallbackFor('claude', { seriesId, scope: 'review', planGroup: 'hard' }, taskFallbackOf(task(), stepNone))?.backend, 'grok');
  // No rule for this role: the step's none holds, the global setting is never reached.
  assert.equal(fallbackFor('claude', { seriesId, scope: 'merge' }, taskFallbackOf(task(), stepNone)), null);
});

test('a planner\'s none (a rule with no backend) stops the cascade whatever the step says', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesFallback(seriesId, 'code', null, null);
  dbApi.setSeriesGroupFallback(seriesId, 'hard', 'review', null, null);
  assert.equal(fallbackFor('claude', { seriesId, scope: 'code' }, taskFallbackOf(task(), stepGrok)), null);
  assert.equal(fallbackFor('claude', { seriesId, scope: 'review', planGroup: 'hard' }, taskFallbackOf(task(), stepGrok)), null);
});
