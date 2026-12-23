import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePool, serializePool } from './model-pool';

test('a pool survives a round trip, scope by scope', () => {
  const pool = {
    default: [{ backend: 'codex', model: 'gpt-a', level: 'flagship' as const }],
    code: [{ backend: 'claude@0123456789', model: 'opus', level: 'mid' as const }],
  };
  assert.deepEqual(parsePool(serializePool(pool)!), pool);
});

test('an empty list goes away: the kind of work inherits again, and nothing left resets the setting', () => {
  assert.equal(serializePool({ default: [], code: [] }), null);
  assert.deepEqual(parsePool(serializePool({ default: [{ backend: 'codex', model: '', level: 'mid' }], code: [] })!), {
    default: [{ backend: 'codex', model: '', level: 'mid' }],
  });
});

test('an unreadable value is an empty pool', () => {
  for (const raw of ['', 'codex', '[]', 'null', '{"default":"codex"}', '{"default":[{"model":"x"}]}']) assert.deepEqual(parsePool(raw), {});
});
