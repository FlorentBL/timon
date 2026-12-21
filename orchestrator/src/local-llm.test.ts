/**
 * The local-LLM levers: three memory profiles, each lever forced on or off, the families of Timon tools opened
 * from the start, and what they reach (the prompt note, the MCP plan, the title, the launch's config).
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../tests/helpers/claude-provider.js');
const { invalidateSettingsCache, resolve } = await import('./settings.js');
const { LOCAL_LLM_PRESET_VALUES, localLlmLevers, parseFamilies, withLocalLlmLevers } = await import('./local-llm.js');

const KEYS = [
  'TIMON_LOCAL_LLM_PRESET', 'TIMON_LOCAL_LLM_NOTE', 'TIMON_LOCAL_LLM_FAMILIES', 'TIMON_LOCAL_LLM_BROWSER',
  'TIMON_LOCAL_LLM_FORMS', 'TIMON_LOCAL_LLM_PI_CONTEXT', 'TIMON_LOCAL_LLM_TITLES',
] as const;

function withEnv(values: Partial<Record<(typeof KEYS)[number], string>>, run: () => void): void {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  invalidateSettingsCache();
  try { run(); } finally {
    for (const key of KEYS) delete process.env[key];
    invalidateSettingsCache();
  }
}

test('the settings exist, in their own group, and default to the compact profile', () => {
  for (const key of KEYS) assert.equal(resolve(key)?.def.group, 'Local LLM', key);
  withEnv({}, () => {
    const levers = localLlmLevers();
    assert.equal(levers.preset, 'compact');
    assert.deepEqual({ ...levers, preset: undefined }, { ...LOCAL_LLM_PRESET_VALUES.compact, preset: undefined });
    assert.equal(levers.browser, false);
    assert.deepEqual(levers.families, []);
  });
});

test('each profile sets every lever; wide gives the browser, Pi context and most families back', () => {
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'balanced' }, () => {
    assert.deepEqual(localLlmLevers().families, ['todo', 'agent', 'docs', 'ui']);
    assert.equal(localLlmLevers().forms, true);
    assert.equal(localLlmLevers().browser, false);
  });
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'wide' }, () => {
    const levers = localLlmLevers();
    assert.ok(levers.browser && levers.forms && levers.piContext && levers.titles);
    assert.ok(levers.families.includes('kanban') && levers.families.includes('mission'));
  });
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'nonsense' }, () => assert.equal(localLlmLevers().preset, 'compact'));
});

test('a lever forced on or off wins over the profile; auto follows it', () => {
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'wide', TIMON_LOCAL_LLM_BROWSER: 'off', TIMON_LOCAL_LLM_NOTE: 'off' }, () => {
    const levers = localLlmLevers();
    assert.equal(levers.browser, false);
    assert.equal(levers.note, false);
    assert.equal(levers.forms, true, 'the others still follow wide');
  });
  withEnv({ TIMON_LOCAL_LLM_BROWSER: 'on', TIMON_LOCAL_LLM_TITLES: 'on' }, () => {
    assert.equal(localLlmLevers().browser, true);
    assert.equal(localLlmLevers().titles, true);
    assert.equal(localLlmLevers().forms, false, 'compact keeps the rest off');
  });
});

test('the families setting: a list, none, auto; unknown names are dropped', () => {
  assert.deepEqual(parseFamilies('Kanban, todo ,bogus,kanban'), ['kanban', 'todo']);
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'wide', TIMON_LOCAL_LLM_FAMILIES: 'none' }, () => assert.deepEqual(localLlmLevers().families, []));
  withEnv({ TIMON_LOCAL_LLM_FAMILIES: 'few' }, () => assert.deepEqual(localLlmLevers().families, ['todo', 'agent', 'docs', 'ui']));
  withEnv({ TIMON_LOCAL_LLM_FAMILIES: 'many' }, () => assert.equal(localLlmLevers().families.length, 10));
  withEnv({ TIMON_LOCAL_LLM_FAMILIES: 'all' }, () => assert.equal(localLlmLevers().families.length, 14));
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'balanced', TIMON_LOCAL_LLM_FAMILIES: 'auto' }, () => assert.equal(localLlmLevers().families.length, 4));
});

test('a launch carries the levers only for a local agent', () => {
  withEnv({ TIMON_LOCAL_LLM_PRESET: 'wide' }, () => {
    assert.equal((withLocalLlmLevers({ prompt_mode: 'bare' }) as { local_llm?: { piContext: boolean } }).local_llm?.piContext, true);
    assert.equal((withLocalLlmLevers({ prompt_mode: 'full' }) as { local_llm?: unknown }).local_llm, undefined);
    assert.equal((withLocalLlmLevers({}) as { local_llm?: unknown }).local_llm, undefined);
  });
});

test('the note lever reaches the bare prompt', async () => {
  const { buildEffectivePrompt, loadConfig, upsertAgent } = await import('./agent.js');
  const { getBackend } = await import('./backends/index.js');
  upsertAgent({ name: 'lever-note', system_prompt: 'ONLY THIS', config: { prompt_mode: 'bare' } });
  const backend = getBackend('claude');
  withEnv({}, () => assert.match(buildEffectivePrompt('lever-note', loadConfig('lever-note'), backend), /You run inside Timon/));
  withEnv({ TIMON_LOCAL_LLM_NOTE: 'off' }, () => assert.equal(buildEffectivePrompt('lever-note', loadConfig('lever-note'), backend).trim(), 'ONLY THIS'));
});
