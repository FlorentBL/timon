/**
 * The preamble's "Account connectors" line follows the profile, not the dialect: a profile on the
 * `claude` dialect pointed at another vendor's endpoint (the CLI then cuts the connectors,
 * `disableClaudeAiConnectors`) must not tell its model it has them.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The daemon's own endpoint override would make the base `claude` profile a third-party one.
delete process.env.ANTHROPIC_BASE_URL;

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();
const { upsertAgent } = await import('../agent.js');
const { setSetting } = await import('../settings.js');
const { buildInjections } = await import('../prompt-injections.js');
const { registerFileProfile } = await import('../backends/registry.js');
const { getBackend } = await import('../backends/index.js');

const CONNECTORS = /Account connectors\*\* \(Gmail, Drive…\) available/;
const NONE = /No account connectors\./;

function backendBlock(backend: string): string {
  return buildInjections('inj-connectors', '', { backend_override: backend, model_override: 'm' })
    .blocks.find((b) => b.id === 'backend')!.content;
}

function claudeDialectProfile(id: string, env: Record<string, string>) {
  return {
    id, dialect: 'claude', label: id, vendor: 'Acme', custom: true, defaultModel: 'acme-1',
    models: [{ slug: 'acme-1', label: 'acme-1' }], env,
  };
}

upsertAgent({ name: 'inj-connectors', system_prompt: '# base prompt\n', config: { role: 'coder', project: 'inj-proj-connectors' } });

test('blocked, the default: no profile announces account connectors', () => {
  assert.equal(getBackend('claude').hostedConnectors, true);
  assert.match(backendBlock('claude'), NONE);
  assert.doesNotMatch(backendBlock('claude'), CONNECTORS);
  setSetting('TIMON_ACCOUNT_CONNECTORS', 'allowed');
});

test('the claude profile on Anthropic\'s endpoint announces the account connectors', () => {
  assert.equal(getBackend('claude').hostedConnectors, true);
  assert.match(backendBlock('claude'), CONNECTORS);
});

test('a claude-dialect profile on Anthropic\'s own host keeps them, whatever the path', () => {
  const remove = registerFileProfile('local-file', claudeDialectProfile('acme-direct', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }));
  try {
    assert.match(backendBlock('acme-direct'), CONNECTORS);
  } finally {
    remove();
  }
});

test('a claude-dialect profile on a third-party endpoint does not announce them', () => {
  const removeLocal = registerFileProfile('local-file', claudeDialectProfile('acme-local', { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080' }));
  const removeProxy = registerFileProfile('local-file', claudeDialectProfile('acme-proxy', { ANTHROPIC_BASE_URL: 'https://llm.example/anthropic' }));
  try {
    for (const id of ['acme-local', 'acme-proxy']) {
      assert.equal(getBackend(id).hostedConnectors, false, id);
      const block = backendBlock(id);
      assert.match(block, NONE, id);
      assert.doesNotMatch(block, CONNECTORS, id);
    }
  } finally {
    removeProxy();
    removeLocal();
  }
});

test('the other dialects are unchanged', () => {
  assert.equal(getBackend('codex').hostedConnectors, false);
  assert.match(backendBlock('codex'), NONE);
});
