/**
 * `prompt_mode: 'bare'`: an agent for a small local model is sent its own `system-prompt.md` and nothing else.
 * The cost of a full prompt (preamble, identity, role, skills, memory) is minutes of prefill on such a model.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { agentDir } = await import('./paths.js');
await import('../tests/helpers/claude-provider.js');

const { buildEffectivePrompt, loadConfig, upsertAgent } = await import('./agent.js');
const { getBackend } = await import('./backends/index.js');

test('a bare agent gets its system prompt alone', () => {
  const agent = 'bare-agent';
  upsertAgent({ name: agent, system_prompt: 'ONLY THIS', config: { role: 'orchestrator', directives: 'CUSTOM RULE' } });
  writeFileSync(join(agentDir(agent), 'SOUL.md'), 'A personality.\n');
  const backend = getBackend('claude');

  const full = buildEffectivePrompt(agent, loadConfig(agent), backend);
  assert.match(full, /# Who you are/);
  assert.match(full, /# Role:/);
  assert.ok(full.length > 'ONLY THIS'.length * 20, 'the full prompt is much larger than the agent prompt');

  const bare = buildEffectivePrompt(agent, { ...loadConfig(agent), prompt_mode: 'bare' }, backend);
  assert.equal(bare.trim(), 'ONLY THIS');
});

test('full is the default and an explicit full changes nothing', () => {
  const agent = 'full-agent';
  upsertAgent({ name: agent, system_prompt: 'BODY', config: {} });
  const backend = getBackend('claude');
  const absent = buildEffectivePrompt(agent, loadConfig(agent), backend);
  const explicit = buildEffectivePrompt(agent, { ...loadConfig(agent), prompt_mode: 'full' }, backend);
  assert.equal(explicit, absent);
});
