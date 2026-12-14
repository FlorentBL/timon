/**
 * The Codex account's model cache: read when it is there, ignored when it is
 * not usable, never an error.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { codexAccountLevels, codexAccountModels, codexAccountSlugs, codexModelsCachePath } = await import('../../official-providers/provider-codex/lib/models-cache.js');

const CODEX_HOME = mkdtempSync(join(tmpdir(), 'timon-codex-cache-'));
process.on('exit', () => rmSync(CODEX_HOME, { recursive: true, force: true }));
const CACHE = join(CODEX_HOME, 'models_cache.json');

function levels(...efforts: string[]) {
  return efforts.map((effort) => ({ effort, description: `${effort} reasoning` }));
}

test('without CODEX_HOME, the test runner reads no account', () => {
  const saved = process.env['CODEX_HOME'];
  delete process.env['CODEX_HOME'];
  try {
    assert.equal(codexModelsCachePath(), null);
    assert.equal(codexAccountLevels(), null);
  } finally {
    if (saved !== undefined) process.env['CODEX_HOME'] = saved;
  }
});

test('a present cache gives the levels of each model it lists, unknown keys tolerated', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    fetched_at: '2026-10-05T00:00:00Z', client_version: '0.160.0',
    models: [
      { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', default_reasoning_level: 'low', visibility: 'list',
        supported_reasoning_levels: levels('low', 'medium', 'high', 'xhigh', 'max', 'ultra') },
      { slug: 'codex-auto-review', visibility: 'hide' },
    ],
  }));
  const found = codexAccountLevels();
  assert.deepEqual(found?.get('gpt-6.1-sol'), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.equal(found?.has('codex-auto-review'), false, 'a model without levels keeps what the profile says');
});

test('a rewritten cache is read again', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-5.5', supported_reasoning_levels: levels('low') }] }));
  assert.deepEqual(codexAccountLevels()?.get('gpt-5.5'), ['low']);
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-5.5', supported_reasoning_levels: levels('low', 'high') }] }));
  assert.deepEqual(codexAccountLevels()?.get('gpt-5.5'), ['low', 'high']);
});

test('an absent, corrupt or invalid cache is no cache', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  rmSync(CACHE, { force: true });
  assert.equal(codexAccountLevels(), null, 'absent');
  writeFileSync(CACHE, '{"models": [');
  assert.equal(codexAccountLevels(), null, 'not JSON');
  writeFileSync(CACHE, JSON.stringify({ models: 'gpt-5.5' }));
  assert.equal(codexAccountLevels(), null, 'wrong shape');
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-5.5', supported_reasoning_levels: levels('low; rm -rf', 'high') }] }));
  assert.deepEqual(codexAccountLevels()?.get('gpt-5.5'), ['high'], 'a level that is not a plain name never reaches a CLI argument');
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-5.5', supported_reasoning_levels: levels('low; rm -rf') }] }));
  assert.equal(codexAccountLevels()?.has('gpt-5.5'), false, 'with no plain level left, the profile\'s levels apply');
});

test('one entry of an unknown shape is skipped, the rest of the account still counts', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    models: [
      { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, supported_reasoning_levels: levels('low', 'high') },
      { slug: 'gpt-next', visibility: 'list', priority: '2' },
      { slug: 'gpt-6.2-astra', visibility: 'list', priority: 3, supported_reasoning_levels: [{ effort: 'Turbo Boost' }, { effort: 'max' }] },
      { slug: 'gpt-null', visibility: null, supported_reasoning_levels: null },
    ],
  }));
  assert.deepEqual(codexAccountSlugs(), ['gpt-6.2-sol', 'gpt-6.2-astra']);
  assert.deepEqual(codexAccountModels()?.map((model) => model.slug), ['gpt-6.2-sol', 'gpt-6.2-astra']);
  assert.deepEqual(codexAccountLevels()?.get('gpt-6.2-astra'), ['max']);
});

// ── codexAccountSlugs ────────────────────────────────────────────────────────

test('codexAccountSlugs: without CODEX_HOME the test runner returns null', () => {
  const saved = process.env['CODEX_HOME'];
  delete process.env['CODEX_HOME'];
  try {
    assert.equal(codexAccountSlugs(), null);
  } finally {
    if (saved !== undefined) process.env['CODEX_HOME'] = saved;
  }
});

test('codexAccountSlugs: only models with visibility list are returned', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    models: [
      { slug: 'gpt-6.1-sol', visibility: 'list', supported_reasoning_levels: levels('low', 'medium') },
      { slug: 'gpt-6-luna', visibility: 'list' },
      { slug: 'codex-auto-review', visibility: 'hide' },
      { slug: 'gpt-internal', visibility: 'internal' },
      { slug: 'gpt-no-visibility' },
    ],
  }));
  assert.deepEqual(codexAccountSlugs(), ['gpt-6.1-sol', 'gpt-6-luna']);
});

test('codexAccountSlugs: cache and levels share one read (mtime cached)', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    models: [
      { slug: 'gpt-6.1-sol', visibility: 'list', supported_reasoning_levels: levels('low', 'high') },
    ],
  }));
  assert.deepEqual(codexAccountSlugs(), ['gpt-6.1-sol']);
  assert.deepEqual(codexAccountLevels()?.get('gpt-6.1-sol'), ['low', 'high'], 'levels readable from same cache read');
});

test('codexAccountSlugs: absent, corrupt or invalid cache returns null', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  rmSync(CACHE, { force: true });
  assert.equal(codexAccountSlugs(), null, 'absent');
  writeFileSync(CACHE, '{"models": [');
  assert.equal(codexAccountSlugs(), null, 'not JSON');
  writeFileSync(CACHE, JSON.stringify({ models: 'bad' }));
  assert.equal(codexAccountSlugs(), null, 'wrong shape');
});

test('the ceilings and names the core\'s schema held are still held, per entry: 500 models, 12 levels, a slug of 1 to 200 characters, a visibility that is a string', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  const model = (extra: object = {}) => ({ slug: 'gpt-5.5', visibility: 'list', ...extra });
  writeFileSync(CACHE, JSON.stringify({ models: Array.from({ length: 500 }, (_, i) => model({ slug: `m${i}` })) }));
  assert.equal(codexAccountSlugs()?.length, 500, '500 is allowed');
  writeFileSync(CACHE, JSON.stringify({ models: Array.from({ length: 501 }, (_, i) => model({ slug: `m${i}` })) }));
  assert.equal(codexAccountSlugs(), null, '501 is not');
  const twelve = Array.from({ length: 12 }, (_, i) => ({ effort: `l${i}` }));
  writeFileSync(CACHE, JSON.stringify({ models: [model({ supported_reasoning_levels: twelve })] }));
  assert.equal(codexAccountLevels()?.get('gpt-5.5')?.length, 12);
  writeFileSync(CACHE, JSON.stringify({ models: [model({ supported_reasoning_levels: [...twelve, { effort: 'l12' }] })] }));
  assert.equal(codexAccountLevels()?.has('gpt-5.5'), false, 'thirteen levels: none taken');
  for (const bad of [{ slug: '' }, { slug: 'x'.repeat(201) }, { slug: 5 }, { visibility: 3 }]) {
    writeFileSync(CACHE, JSON.stringify({ models: [model(), model({ slug: 'other', ...bad })] }));
    assert.deepEqual(codexAccountSlugs(), ['gpt-5.5'], `entry skipped: ${JSON.stringify(bad)}`);
  }
  for (const bad of [{ supported_reasoning_levels: [{ effort: 'Low' }] }, { supported_reasoning_levels: [{}] }, { supported_reasoning_levels: 'low' }]) {
    writeFileSync(CACHE, JSON.stringify({ models: [model(), model({ slug: 'other', ...bad })] }));
    assert.deepEqual(codexAccountSlugs(), ['gpt-5.5', 'other'], `model kept: ${JSON.stringify(bad)}`);
    assert.equal(codexAccountLevels()?.has('other'), false, `no level taken: ${JSON.stringify(bad)}`);
  }
  writeFileSync(CACHE, JSON.stringify({ models: [model({ slug: 'a'.repeat(200) })], an_unknown_key: { nested: true } }));
  assert.equal(codexAccountSlugs()?.length, 1, 'unknown keys are tolerated');
  writeFileSync(CACHE, JSON.stringify([]));
  assert.equal(codexAccountSlugs(), null, 'not an object');
});

// ── codexAccountModels (C11 models()) ───────────────────────────────────────

test('codexAccountModels: without CODEX_HOME the test runner returns null', () => {
  const saved = process.env['CODEX_HOME'];
  delete process.env['CODEX_HOME'];
  try {
    assert.equal(codexAccountModels(), null);
  } finally {
    if (saved !== undefined) process.env['CODEX_HOME'] = saved;
  }
});

test('codexAccountModels: listed models in priority order, hidden ones out, display_name and window kept, the lowest priority is the default', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    fetched_at: '2026-11-24T00:00:00Z', etag: 'x', client_version: '0.170.0', identity: { plan: 'pro' },
    models: [
      { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'list', priority: 9, context_window: 272000, max_context_window: 1050000 },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 0, context_window: 272000 },
      { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2-Astra', visibility: 'list', priority: 2, context_window: 272000 },
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 1, context_window: 500000, upgrade: null },
    ],
  }));
  assert.deepEqual(codexAccountModels(), [
    { slug: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', rank: 1, contextWindow: 500000, isDefault: true },
    { slug: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', rank: 2, contextWindow: 272000 },
    { slug: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', rank: 9, contextWindow: 272000 },
  ]);
  assert.deepEqual(codexAccountSlugs(), ['gpt-5.6-sol', 'gpt-6.2-astra', 'gpt-6.2-sol'], 'slugs() keeps the file order');
});

test('codexAccountModels: missing or null fields fall back — slug as label, no window, unranked models last in file order', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({
    models: [
      { slug: 'no-rank-b', visibility: 'list', display_name: null, context_window: null, priority: null },
      { slug: 'ranked', visibility: 'list', priority: 5, display_name: '  ', context_window: 0 },
      { slug: 'no-rank-a', visibility: 'list', context_window: 128000.5 },
      { slug: 'ranked', visibility: 'list', priority: 1, display_name: 'Duplicate' },
    ],
  }));
  assert.deepEqual(codexAccountModels(), [
    { slug: 'ranked', label: 'ranked', rank: 5, isDefault: true },
    { slug: 'no-rank-b', label: 'no-rank-b' },
    { slug: 'no-rank-a', label: 'no-rank-a' },
  ]);
});

test('codexAccountModels: without any priority no model claims the default', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'a', visibility: 'list' }, { slug: 'b', visibility: 'list' }] }));
  assert.deepEqual(codexAccountModels(), [{ slug: 'a', label: 'a' }, { slug: 'b', label: 'b' }]);
});

test('codexAccountModels: a valid cache that lists nothing visible is an empty list', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'codex-auto-review', visibility: 'hide', priority: 1 }] }));
  assert.deepEqual(codexAccountModels(), []);
});

test('codexAccountModels: an absent or corrupt cache is no cache, a mistyped entry is skipped, for every reader', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  rmSync(CACHE, { force: true });
  assert.equal(codexAccountModels(), null, 'absent');
  writeFileSync(CACHE, '{"models": [');
  assert.equal(codexAccountModels(), null, 'not JSON');
  const model = (extra: object = {}) => ({ slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, ...extra });
  for (const bad of [{ priority: '1' }, { priority: true }, { display_name: 42 }, { display_name: 'x'.repeat(201) }, { context_window: '272000' }, { context_window: {} }]) {
    writeFileSync(CACHE, JSON.stringify({ models: [model(), model({ slug: 'other', ...bad })] }));
    assert.deepEqual(codexAccountModels()?.map((entry) => entry.slug), ['gpt-6.2-sol'], JSON.stringify(bad));
    assert.deepEqual(codexAccountSlugs(), ['gpt-6.2-sol'], `slugs() shares the verdict: ${JSON.stringify(bad)}`);
  }
});

test('codexAccountModels: a rewritten cache is read again', () => {
  process.env['CODEX_HOME'] = CODEX_HOME;
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', visibility: 'list', priority: 1 }] }));
  assert.equal(codexAccountModels()?.[0]?.slug, 'gpt-6.1-sol');
  writeFileSync(CACHE, JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list', priority: 1 }, { slug: 'gpt-6.1-sol', visibility: 'list', priority: 2 }] }));
  assert.deepEqual(codexAccountModels()?.map((model) => model.slug), ['gpt-6.2-sol', 'gpt-6.1-sol']);
});
