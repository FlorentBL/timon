/**
 * A conversation of a bare agent (`prompt_mode: 'bare'`, a small local model's) is not titled by a one-shot of
 * its own model: that would be a second request on the machine that has two places. An explicit choice of the
 * account or the instance still applies, and a full agent is titled as before.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../tests/helpers/claude-provider.js');
const { dbApi } = await import('./db.js');
const { upsertAgent } = await import('./agent.js');
const { resolveMissionTitleLlm } = await import('./mission-title-model.js');

function missionOf(agent: string) {
  const id = `mission-${agent}`;
  dbApi.createMission(id, agent, 'hello', { channel: 'web' });
  const row = dbApi.getMission(id);
  assert.ok(row);
  return row;
}

test('auto: a bare agent is not titled, a full agent is', () => {
  upsertAgent({ name: 'title-bare', system_prompt: 'x', config: { backend: 'claude', prompt_mode: 'bare' } });
  upsertAgent({ name: 'title-full', system_prompt: 'x', config: { backend: 'claude' } });
  assert.equal(resolveMissionTitleLlm(missionOf('title-bare')), 'off');
  const full = resolveMissionTitleLlm(missionOf('title-full'));
  assert.notEqual(full, 'off');
});
