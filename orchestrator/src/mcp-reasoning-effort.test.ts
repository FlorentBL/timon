/**
 * The reasoning effort reaches the daemon from the MCP tools (`kanban_add`,
 * `agent_create`, `agent_update`): issue #190. The daemon does the checking.
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadMcpCatalog } from './remote-mcp/catalog.js';

type Sent = { method: string; path: string; body: Record<string, unknown> };

function recorder(answer: unknown = {}) {
  const sent: Sent[] = [];
  const call = async (method: string, path: string, body?: Record<string, unknown>) => {
    sent.push({ method, path, body: body ?? {} });
    return answer;
  };
  return { sent, call };
}
const ctx = (call: (m: string, p: string, b?: Record<string, unknown>) => Promise<unknown>) => ({ call, env: {}, hostFiles: true });

test('kanban_add declares reasoning_effort and passes it to POST /api/tasks', async () => {
  const { TOOLS, runTool } = await loadMcpCatalog();
  const tool = TOOLS.find((t) => t.name === 'kanban_add') as { inputSchema: { properties: Record<string, unknown> } };
  assert.ok(tool.inputSchema.properties.reasoning_effort);
  const { sent, call } = recorder({ task: { id: 't' } });
  await runTool('kanban_add', { title: 'x', agent_name: 'a', reasoning_effort: 'high' }, ctx(call));
  assert.equal(sent[0]!.path, '/api/tasks');
  assert.equal(sent[0]!.body.reasoning_effort, 'high');
});

test('kanban_add without reasoning_effort sends none (inheritance kept)', async () => {
  const { runTool } = await loadMcpCatalog();
  const { sent, call } = recorder({ task: { id: 't' } });
  await runTool('kanban_add', { title: 'x', agent_name: 'a' }, ctx(call));
  assert.equal('reasoning_effort' in sent[0]!.body, false);
});

test('agent_update PATCHes reasoningEffort (camelCase, as stored)', async () => {
  const { runTool } = await loadMcpCatalog();
  const { sent, call } = recorder({});
  await runTool('agent_update', { name: 'a', reasoning_effort: 'low' }, ctx(call));
  const patch = sent.find((s) => s.method === 'PATCH')!;
  assert.equal(patch.path, '/api/agents/a/config');
  assert.deepEqual(patch.body, { reasoningEffort: 'low' });
});

test('agent_update with a prompt sets the level through the checked PATCH, not the upsert', async () => {
  const { runTool } = await loadMcpCatalog();
  const { sent, call } = recorder({});
  await runTool('agent_update', { name: 'a', system_prompt: 'p', reasoning_effort: 'high' }, ctx(call));
  const post = sent.find((s) => s.method === 'POST')!;
  assert.equal('reasoningEffort' in (post.body.config as object), false);
  assert.deepEqual(sent.find((s) => s.method === 'PATCH')!.body, { reasoningEffort: 'high' });
});

test('agent_create sets the level through the checked PATCH', async () => {
  const { runTool } = await loadMcpCatalog();
  const { sent, call } = recorder({ agent: { name: 'a' } });
  await runTool('agent_create', { name: 'a', system_prompt: 'p', reasoning_effort: 'medium' }, ctx(call));
  assert.equal('reasoningEffort' in (sent[0]!.body.config as object), false);
  assert.deepEqual(sent[1]!.body, { reasoningEffort: 'medium' });
});
