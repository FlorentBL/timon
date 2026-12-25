/**
 * A provider turned off leaves the catalogue, so its models have no owner there:
 * the daemon's own tasks must still not hand them to another provider.
 *
 * `npm test -- src/backends/one-shot-disabled-provider.test.ts`
 */
import '../test-home.js';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';

const { mountOfficialProviders, stubCliBinaries } = await import('../../tests/helpers/official-providers.js');
await stubCliBinaries('codex');
await mountOfficialProviders();
const { oneShotTarget } = await import('./index.js');
const { saveBackendOverlay } = await import('./overlays.js');
const { catalogBackend } = await import('./catalog.js');

test('a model of a disabled provider gives way to the chosen provider\'s own model', () => {
  saveBackendOverlay('claude', { disabled: true });
  const { backend, model } = oneShotTarget('sonnet');
  assert.notEqual(backend, 'claude');
  assert.notEqual(model, 'sonnet');
  assert.equal(catalogBackend(backend!)!.models.some((m) => m.slug === model), true);
  // A versioned id only the disabled provider's prefix claims.
  assert.equal(oneShotTarget('claude-sonnet-4-6').model, model);
});

test('a custom model no provider declares is still passed through', () => {
  assert.equal(oneShotTarget('some-new-model').model, 'some-new-model');
});
