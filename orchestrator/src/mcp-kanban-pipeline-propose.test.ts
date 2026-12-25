/**
 * `kanban_pipeline_propose` carries a pipeline's landing on its `steps`
 * parameter (`{ steps?, landing }`), since the compact catalogue has no room
 * for a parameter of its own: the handler sends `steps` and `landing` as the
 * route expects them, and a plain steps array exactly as before.
 *
 * `npm test -- src/mcp-kanban-pipeline-propose.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Call = (method: string, path: string, body?: unknown) => Promise<Record<string, unknown>>;
const { handlers, tools } = await import(new URL('../bin/mcp-tools-kanban.mjs', import.meta.url).href) as {
  handlers: { kanban_pipeline_propose: (args: Record<string, unknown>, ctx: { call: Call; env: { missionId?: string } }) => Promise<unknown> };
  tools: { name: string; inputSchema: { properties: Record<string, { type?: unknown }> } }[];
};

async function sent(args: Record<string, unknown>): Promise<unknown> {
  let body: unknown;
  const call: Call = async (_method, _path, b) => { body = b; return { id: 'p', status: 'pending' }; };
  await handlers.kanban_pipeline_propose(args, { call, env: { missionId: 'm' } });
  return body;
}

const steps = [{ id: 'code', agentType: 'coder', repository: 'writes_worktree', terminal: true }];

test('a steps array goes as it is; { steps, landing } is split into both fields', async () => {
  assert.deepEqual(await sent({ name: 'Flow', steps, rationale: 'why' }), { name: 'Flow', steps, rationale: 'why' });
  assert.deepEqual(await sent({ name: 'Flow', steps: { steps, landing: { branch: 'job', finish: 'keep' } }, rationale: 'why' }),
    { name: 'Flow', steps, landing: { branch: 'job', finish: 'keep' }, rationale: 'why' });
  // A change of the landing alone sends no steps; null removes it.
  assert.deepEqual(await sent({ pipeline_id: 'flow', version: 2, steps: { landing: null }, rationale: 'why' }),
    { pipeline_id: 'flow', version: 2, landing: null, rationale: 'why' });
});

test('no new parameter: the landing rides on steps', () => {
  const tool = tools.find((t) => t.name === 'kanban_pipeline_propose')!;
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['pipeline_id', 'version', 'id', 'name', 'steps', 'rationale']);
  assert.deepEqual(tool.inputSchema.properties.steps!.type, ['array', 'object']);
});
