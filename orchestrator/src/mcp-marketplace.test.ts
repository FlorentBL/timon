/**
 * The catalog's MCP tools are read-only (CDC §6.7): `marketplace_search` and
 * `marketplace_get` only ever GET, no tool installs, updates or buys a plugin,
 * and an unreachable catalog comes back as a readable error, not a crash. A
 * stub daemon records the calls; nothing reaches the catalog's site.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { session, withDaemon } from '../tests/helpers/mcp-cli-parity.js';

test('marketplace_search and marketplace_get only read, inside a mission as outside', async () => {
  await withDaemon(async (base, seen) => {
    for (const withMission of [false, true]) {
      seen.length = 0;
      const replies = await session(base, [
        { method: 'tools/call', params: { name: 'marketplace_search', arguments: { query: '  kanban  ' } } },
        { method: 'tools/call', params: { name: 'marketplace_search', arguments: { limit: 1000 } } },
        { method: 'tools/call', params: { name: 'marketplace_get', arguments: { id: '../admin' } } },
      ], withMission);
      assert.ok(replies.every((reply) => reply.result?.isError !== true), JSON.stringify(replies));
      assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), [
        'GET /api/marketplace/plugins?q=kanban&limit=20',
        'GET /api/marketplace/plugins?limit=100',
        'GET /api/marketplace/plugins/..%2Fadmin',
      ]);
    }
  });
});

test('no tool installs, updates or buys a plugin from the catalog', async () => {
  await withDaemon(async (base) => {
    const [list] = await session(base, [{ method: 'tools/list', params: {} }]);
    const names = (list?.result?.tools ?? []).map((tool) => tool.name);
    assert.ok(names.includes('marketplace_search') && names.includes('marketplace_get'));
    const writers = names.filter((name) => /^(marketplace|plugin)_/.test(name) && /install|update|rollback|buy|purchase|checkout/.test(name));
    assert.deepEqual(writers, []);
  });
});

test('an unreachable catalog is a readable tool error', async () => {
  await withDaemon(async (base) => {
    const [reply] = await session(base, [{ method: 'tools/call', params: { name: 'marketplace_get', arguments: { id: 'kanban-stats' } } }], true);
    assert.equal(reply?.result?.isError, true);
    assert.match(reply?.result?.content?.[0]?.text ?? '', /502 marketplace_unavailable .*the plugin catalog cannot be reached/);
  }, { status: 502, body: { error: 'marketplace_unavailable', code: 'marketplace_unavailable', message: 'the plugin catalog cannot be reached' } });
});
