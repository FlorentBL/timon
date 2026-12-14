/**
 * The display name on the MCP and the CLI: `agent_update` and
 * `timon agent update --display-name` send the same PATCH, `agent_list`
 * returns it beside the identifier, and clearing it is the same on both.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cli, session, withDaemon } from '../tests/helpers/mcp-cli-parity.js';

const SHOWN = 'Ada Lovelace, the Builder 🚀';

test('agent_update display_name and timon agent update --display-name send the same PATCH', async () => {
  await withDaemon(async (base, seen) => {
    const run = await cli(base, ['agent', 'update', 'a.b', '--display-name', SHOWN], {}, '');
    assert.equal(run.code, 0, run.out);
    await session(base, [{ method: 'tools/call', params: { name: 'agent_update', arguments: { name: 'a.b', display_name: SHOWN } } }]);
    const patches = seen.filter((s) => `${s.method} ${s.url}` === 'PATCH /api/agents/a.b/config');
    assert.equal(patches.length, 2, seen.map((s) => `${s.method} ${s.url}`).join(', '));
    for (const patch of patches) assert.deepEqual(patch.body, { display_name: SHOWN });
  });
});

test('an empty text or null clears it on both transports', async () => {
  await withDaemon(async (base, seen) => {
    for (const flag of ['', 'null']) {
      const run = await cli(base, ['agent', 'update', 'a.b', '--display-name', flag], {}, '');
      assert.equal(run.code, 0, run.out);
    }
    await session(base, [{ method: 'tools/call', params: { name: 'agent_update', arguments: { name: 'a.b', display_name: null } } }]);
    const patches = seen.filter((s) => s.method === 'PATCH');
    assert.equal(patches.length, 3);
    for (const patch of patches) assert.deepEqual(patch.body, { display_name: null });
  });
});

test('agent_list returns the display name beside the identifier, null when the agent has none', async () => {
  await withDaemon(async (base) => {
    const [reply] = await session(base, [{ method: 'tools/call', params: { name: 'agent_list', arguments: {} } }]);
    const listed = JSON.parse(reply!.result!.content![0]!.text) as { agents: { name: string; display_name: unknown }[] };
    assert.deepEqual(listed.agents.map((a) => [a.name, a.display_name]), [['a.b', SHOWN], ['c.d', null]]);
  }, {
    status: 200,
    body: {
      ok: true,
      agents: [
        { name: 'a.b', display_name: SHOWN, role: 'coder', reports_to: null, orchestrator: false, icon_url: null },
        { name: 'c.d', role: null, reports_to: null, orchestrator: false, icon_url: null },
      ],
    },
  });
});

test('the agent_update and agent_create schemas describe display_name as text or null', async () => {
  await withDaemon(async (base) => {
    const [list] = await session(base, [{ method: 'tools/list' }]);
    for (const name of ['agent_update', 'agent_create']) {
      const tool = list!.result!.tools!.find((t) => t.name === name)!;
      const field = tool.inputSchema.properties.display_name as { type: string[]; description: string };
      assert.deepEqual(field.type, ['string', 'null'], name);
      assert.match(field.description, /never changes the identifier/, name);
    }
  });
});
