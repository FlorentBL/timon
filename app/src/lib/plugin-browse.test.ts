/** The type of a thing, the domain it is for, and the counts of the two. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BROWSE_DOMAINS, connectorCategoryOf, CONNECTOR_DOMAINS, domainCounts, inScope, pluginType, PLUGIN_DOMAINS, typeCounts,
} from './plugin-browse';

test('the type comes from the data: a provider or the ai category, a look, else an application', () => {
  assert.equal(pluginType({ category: 'ai', installed: null }), 'ai');
  assert.equal(pluginType({ category: 'other', installed: { kind: ['provider'] } }), 'ai');
  assert.equal(pluginType({ category: 'appearance', installed: null }), 'look');
  assert.equal(pluginType({ category: 'other', installed: { kind: ['theme'] } }), 'look');
  assert.equal(pluginType({ category: 'other', installed: { kind: ['page'], slots: ['agent.mascot'] } }), 'look');
  assert.equal(pluginType({ category: 'development', installed: { kind: ['page'] } }), 'app');
  assert.equal(pluginType({ category: 'monitoring', installed: { kind: ['widget'] } }), 'app', 'a widget is no type of its own');
});

test('plugins and connectors share the domains; a category that is a type has none', () => {
  assert.equal(PLUGIN_DOMAINS.ai, null);
  assert.equal(PLUGIN_DOMAINS.appearance, null);
  assert.deepEqual(CONNECTOR_DOMAINS, {
    code: 'development', data: 'data', design: 'design', productivity: 'productivity', business: 'payments',
  });
  for (const domain of Object.values(CONNECTOR_DOMAINS)) {
    assert.ok(BROWSE_DOMAINS.includes(domain));
    assert.equal(CONNECTOR_DOMAINS[connectorCategoryOf(domain)!], domain, 'and back');
  }
  assert.equal(connectorCategoryOf('voice'), null);
});

test('type and domain combine, and each count keeps only what is there', () => {
  const entries = [
    { type: 'app', domain: 'development' },
    { type: 'mcp', domain: 'development' },
    { type: 'mcp', domain: null },
    { type: 'ai', domain: null },
  ] as const;
  assert.deepEqual(entries.map((entry) => inScope(entry, { type: null, domain: 'development' })), [true, true, false, false]);
  assert.deepEqual(entries.map((entry) => inScope(entry, { type: 'mcp', domain: 'development' })), [false, true, false, false]);
  assert.deepEqual(typeCounts(entries), { app: 1, mcp: 2, skill: 0, ai: 1, look: 0 });
  assert.deepEqual(domainCounts(entries), [{ domain: 'development', count: 2 }]);
});
