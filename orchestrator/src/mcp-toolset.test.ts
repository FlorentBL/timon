/**
 * The core toolset of the `timon` MCP server (`bin/mcp-toolset.mjs`), served when the daemon starts it with
 * `TIMON_MCP_TOOLSET=task|chat` (`ProviderMcpOptions.toolset: 'core'`): the core of the profile, the tools the
 * agent's grants name, `tool_list` and `tool_get` to find and open the rest. The prompt cache holds only if the
 * list is stable and only grows at its end; a tool the agent's red list refuses is never listed nor opened.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

type Tool = { name: string; title?: string; description: string; inputSchema: Record<string, unknown> };
type Access = { granted: string[]; denied: string[] };
type Own = { text: string; changed: boolean };
type Toolset = {
  listed(): Promise<Tool[]>;
  call(name: string, args: Record<string, unknown>): Promise<Own | undefined>;
  list(args?: Record<string, unknown>): Promise<string>;
  get(args: Record<string, unknown>): Promise<Own>;
  openNames(): Promise<string[]>;
};
type ToolsetModule = {
  TOOLSET_ENV: string;
  CORE_TASK: readonly string[];
  CORE_CHAT: readonly string[];
  FAMILIES: ReadonlyArray<{ id: string }>;
  TOOL_LIST: Tool;
  TOOL_GET: Tool;
  OPENED_NOTE: string;
  familyOf(name: string): string | null;
  toolsetRequested(env: Record<string, string | undefined>): 'task' | 'chat' | null;
  createToolset(input: {
    tools: readonly Tool[];
    profile: 'task' | 'chat';
    table: Record<string, unknown>;
    readAccess: () => Promise<Access>;
    listedForm?: (tool: Tool) => Tool;
  }): Toolset;
};

const HOME = mkdtempSync(join(tmpdir(), 'timon-mcp-toolset-'));
process.env.TIMON_HOME ??= HOME;
process.on('exit', () => rmSync(HOME, { recursive: true, force: true }));
const BIN = fileURLToPath(new URL('../bin/', import.meta.url));

const toolset = await import('../bin/mcp-toolset.mjs') as ToolsetModule;
const { TOOLS } = await import('../bin/timon-mcp-catalog.mjs') as { TOOLS: Tool[] };
const { compactTool, TIMON_COMPACT } = await import('../bin/mcp-compact.mjs') as {
  compactTool(tool: Tool, entry: unknown): Tool;
  TIMON_COMPACT: Record<string, unknown>;
};

/** The bytes a model is sent for one tool. */
const weight = (tool: Tool) => Buffer.byteLength(JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));
const bytes = (tools: readonly Tool[]) => tools.reduce((sum, tool) => sum + weight(tool), 0);
const names = (tools: readonly Tool[]) => tools.map((tool) => tool.name);
const catalogueOrder = (wanted: readonly string[]) => names(TOOLS).filter((name) => wanted.includes(name));

function make(profile: 'task' | 'chat', access: Access = { granted: [], denied: [] }, compact = false): Toolset {
  return toolset.createToolset({
    tools: TOOLS,
    profile,
    table: TIMON_COMPACT,
    readAccess: async () => access,
    ...(compact ? { listedForm: (tool: Tool) => compactTool(tool, TIMON_COMPACT[tool.name]) } : {}),
  });
}

/** Budgets of the core lists, toolset tools included: what a small window starts a mission with. */
const TASK_CORE_BUDGET = 24 * 1024;
const TASK_CORE_COMPACT_BUDGET = 8 * 1024;
const CHAT_CORE_BUDGET = 52 * 1024;

test('the variable names the profile; anything else is the whole catalogue', () => {
  assert.equal(toolset.TOOLSET_ENV, 'TIMON_MCP_TOOLSET');
  assert.equal(toolset.toolsetRequested({ TIMON_MCP_TOOLSET: 'task' }), 'task');
  assert.equal(toolset.toolsetRequested({ TIMON_MCP_TOOLSET: 'chat' }), 'chat');
  for (const value of [undefined, '', 'core', 'TASK']) assert.equal(toolset.toolsetRequested({ TIMON_MCP_TOOLSET: value }), null);
});

test('the cores name real tools: 17 for a task, 36 for a conversation, the task core inside the chat one', () => {
  const all = new Set(names(TOOLS));
  assert.equal(toolset.CORE_TASK.length, 17);
  assert.equal(toolset.CORE_CHAT.length, 36);
  assert.equal(new Set(toolset.CORE_CHAT).size, 36);
  for (const name of toolset.CORE_CHAT) assert.ok(all.has(name), `${name} is not a tool of the catalogue`);
  for (const name of toolset.CORE_TASK) assert.ok(toolset.CORE_CHAT.includes(name), name);
});

test('every tool of the catalogue belongs to one of the 15 families', () => {
  assert.equal(toolset.FAMILIES.length, 15);
  const ids = toolset.FAMILIES.map((family) => family.id);
  const unclaimed = names(TOOLS).filter((name) => toolset.familyOf(name) === null);
  assert.deepEqual(unclaimed, [], 'give the new tool a family in FAMILIES (bin/mcp-toolset.mjs)');
  for (const name of names(TOOLS)) assert.ok(ids.includes(toolset.familyOf(name) ?? ''), name);
  assert.equal(toolset.familyOf('project_todo_add'), 'todo');
  assert.equal(toolset.familyOf('project_create'), 'project');
  assert.equal(toolset.familyOf('terminal_propose'), 'ui');
  assert.equal(toolset.familyOf('timon_http_call'), 'secret');
});

test(`the core lists fit their budgets (task ${TASK_CORE_BUDGET} B, compact ${TASK_CORE_COMPACT_BUDGET} B, chat ${CHAT_CORE_BUDGET} B)`, async () => {
  const task = await make('task').listed();
  const compact = await make('task', undefined, true).listed();
  const chat = await make('chat').listed();
  const report = (tools: Tool[]) => [...tools].sort((a, b) => weight(b) - weight(a)).slice(0, 6).map((tool) => `  ${weight(tool)} B ${tool.name}`).join('\n');
  assert.ok(bytes(task) <= TASK_CORE_BUDGET, `task core: ${bytes(task)} B\n${report(task)}`);
  assert.ok(bytes(compact) <= TASK_CORE_COMPACT_BUDGET, `compact task core: ${bytes(compact)} B\n${report(compact)}`);
  assert.ok(bytes(chat) <= CHAT_CORE_BUDGET, `chat core: ${bytes(chat)} B\n${report(chat)}`);
  assert.ok(bytes(task) * 5 < bytes(TOOLS), 'the task core is a small part of the catalogue');
});

test('the list starts with tool_list and tool_get, then the core in catalogue order, and is stable', async () => {
  const first = await make('task').listed();
  assert.deepEqual(names(first), ['tool_list', 'tool_get', ...catalogueOrder(toolset.CORE_TASK)]);
  assert.deepEqual(first, await make('task').listed(), 'two missions of one agent start from the same list');
  const chat = await make('chat').listed();
  assert.deepEqual(names(chat), ['tool_list', 'tool_get', ...catalogueOrder(toolset.CORE_CHAT)]);
  // The full definitions, untouched.
  const done = first.find((tool) => tool.name === 'kanban_mark_as_done');
  assert.deepEqual(done, TOOLS.find((tool) => tool.name === 'kanban_mark_as_done'));
});

test('core + compact: the same names, the short definitions', async () => {
  const compact = await make('task', undefined, true).listed();
  assert.deepEqual(names(compact), names(await make('task').listed()));
  const done = compact.find((tool) => tool.name === 'kanban_mark_as_done');
  assert.equal(done?.description, compactTool(TOOLS.find((tool) => tool.name === 'kanban_mark_as_done')!, TIMON_COMPACT.kanban_mark_as_done).description);
});

test('the tools the agent\'s grants name are open from the start, in catalogue order, never a refused one', async () => {
  const set = make('task', { granted: ['workflow_run', 'agent_create', 'kanban_get'], denied: ['agent_create', 'notify'] });
  const listed = names(await set.listed());
  assert.deepEqual(listed, ['tool_list', 'tool_get', ...catalogueOrder([...toolset.CORE_TASK.filter((name) => name !== 'notify'), 'workflow_run'])]);
  assert.ok(!listed.includes('agent_create'));
  assert.ok(!listed.includes('notify'), 'a refused core tool is not listed either');
});

test('tool_get opens tools at the end of the list, in the order asked, and announces it once', async () => {
  const set = make('task');
  const before = names(await set.listed());
  const opened = await set.get({ names: ['mission_spawn', 'kanban_add', 'kanban_get'] });
  assert.equal(opened.changed, true);
  const after = names(await set.listed());
  assert.deepEqual(after, [...before, 'mission_spawn', 'kanban_add'], 'nothing removed, nothing reordered');
  assert.match(opened.text, /Opened: mission_spawn, kanban_add\./);
  assert.match(opened.text, /Already open: kanban_get\./);
  assert.ok(opened.text.includes(toolset.OPENED_NOTE), 'a CLI that reads the list late is told to go on at the next turn');
  const kanbanAdd = TOOLS.find((tool) => tool.name === 'kanban_add')!;
  assert.ok(opened.text.includes(`## kanban_add\n${kanbanAdd.description}\nInput schema: ${JSON.stringify(kanbanAdd.inputSchema)}`), 'the full help');

  const again = await set.get({ names: ['kanban_add'] });
  assert.equal(again.changed, false);
  assert.doesNotMatch(again.text, /Opened:/);
  assert.deepEqual(names(await set.listed()), after);
});

test('tool_get opens a whole family, skipping what the agent may not use', async () => {
  const set = make('task', { granted: [], denied: ['skill_rm'] });
  const opened = await set.get({ names: ['family:skill'] });
  const skills = names(TOOLS).filter((name) => name.startsWith('skill_'));
  const tail = names(await set.listed()).slice(-(skills.length - 2));
  assert.deepEqual(tail, skills.filter((name) => name !== 'skill_rm' && name !== 'skill_get'), 'skill_get is in the core already');
  assert.doesNotMatch(opened.text, /## skill_rm/);
});

test('an unknown name is refused, a known one beside it still opens', async () => {
  const set = make('task');
  await assert.rejects(set.get({ names: ['no_such_tool'] }), /Unknown: no_such_tool\. Find the exact names with tool_list\./);
  await assert.rejects(set.get({ names: ['family:nothing'] }), /Unknown: family:nothing/);
  await assert.rejects(set.get({}), /Pass `names`/);
  const mixed = await set.get({ names: ['no_such_tool', 'kanban_list'] });
  assert.match(mixed.text, /Opened: kanban_list\./);
  assert.match(mixed.text, /Unknown: no_such_tool\./);
});

test('a tool the agent may not use is refused by tool_get and absent from tool_list', async () => {
  const set = make('chat', { granted: [], denied: ['agent_delete', 'mission_spawn'] });
  await assert.rejects(set.get({ names: ['agent_delete'] }), /Not allowed for this agent: agent_delete\./);
  const mixed = await set.get({ names: ['agent_delete', 'agent_update'] });
  assert.match(mixed.text, /Not allowed for this agent, not opened: agent_delete\./);
  assert.ok(!names(await set.listed()).includes('agent_delete'));
  assert.ok(!names(await set.listed()).includes('mission_spawn'), 'refused, though in the chat core');
  const all = await set.list();
  assert.doesNotMatch(all, /agent_delete/);
  assert.doesNotMatch(all, /mission_spawn/);
  assert.match(await set.list({ keyword: 'agent' }), /agent_update \(open\)/);
});

test('an edit of the agent\'s rules holds from the next call, and unreadable rules open nothing', async () => {
  let access: Access | Error = { granted: [], denied: [] };
  const set = toolset.createToolset({
    tools: TOOLS, profile: 'task', table: TIMON_COMPACT,
    readAccess: async () => { if (access instanceof Error) throw access; return access; },
  });
  await set.listed();
  access = { granted: [], denied: ['kanban_add'] };
  await assert.rejects(set.get({ names: ['kanban_add'] }), /Not allowed/);
  access = new Error('daemon down');
  await assert.rejects(set.get({ names: ['kanban_list'] }), /could not read this agent's tool rules.*daemon down/);
  await assert.rejects(set.list(), /could not read/);

  const blind = toolset.createToolset({ tools: TOOLS, profile: 'task', table: TIMON_COMPACT, readAccess: async () => { throw new Error('no daemon'); } });
  assert.deepEqual(names(await blind.listed()), ['tool_list', 'tool_get', ...catalogueOrder(toolset.CORE_TASK)], 'the core still lists');
});

test('tool_list: the catalogue by family, a family, or a word of a name or line, in catalogue order', async () => {
  const set = make('task');
  const all = await set.list();
  assert.equal(all, await set.list(), 'stable');
  assert.equal(all, await make('task').list(), 'the same for every mission of the profile');
  for (const tool of TOOLS) assert.ok(all.includes(`- ${tool.name}`), tool.name);
  assert.match(all, /- kanban_get \(open\): /);
  assert.match(all, /- kanban_add: Create a Kanban task/);
  assert.ok(all.indexOf('kanban:') < all.indexOf('todo:') && all.indexOf('todo:') < all.indexOf('docs:'), 'families in their order');

  const family = await set.list({ keyword: 'Memory' });
  const memory = names(TOOLS).filter((name) => name.startsWith('memory_'));
  assert.deepEqual([...family.matchAll(/^- (\w+)/gm)].map((m) => m[1]), memory);

  const word = await set.list({ keyword: 'TO DO' });
  const lines = [...word.matchAll(/^- (\w+)/gm)].map((m) => m[1]!);
  assert.ok(lines.includes('project_todo_add'));
  assert.deepEqual(lines, catalogueOrder(lines), 'catalogue order');

  assert.match(await set.list({ keyword: 'zzzz' }), /No Timon tool matches "zzzz"\. Families: kanban, todo, agent/);
});

test('the descriptions say what is listed and are static', () => {
  assert.match(toolset.TOOL_LIST.description, /Only Timon's tools: your CLI's own tools \(shell, files, web\) are not listed here/);
  for (const family of toolset.FAMILIES) assert.ok(toolset.TOOL_LIST.description.includes(family.id), family.id);
  assert.match(toolset.TOOL_GET.description, /family:<name>/);
});

test('tool_help, which tool_get replaces, still answers', async () => {
  const set = make('task');
  const own = await set.call('tool_help', { name: 'kanban_add' });
  assert.match(own?.text ?? '', /## kanban_add/);
  assert.equal(await set.call('kanban_list', {}), undefined, 'a catalogue tool is left to the catalogue');
});

/* ── The server itself, against a stand-in daemon ─────────────────────────── */

type Rpc = { id?: number; method?: string; result?: { tools?: Tool[]; content?: Array<{ text: string }>; isError?: boolean; capabilities?: { tools?: { listChanged?: boolean } } } };

async function standInDaemon(access: Access): Promise<{ url: string; seen: string[]; close(): void }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers['x-timon-mission'] ?? ''}`);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/missions/m-toolset/tool-rules' ? { ok: true, ...access } : { error: 'nope' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() };
}

/** Sends `requests` in order, each after the previous answer; returns every message the server wrote. */
async function session(env: Record<string, string>, requests: Array<{ id: number; method: string; params?: unknown }>): Promise<Rpc[]> {
  const child = spawn(process.execPath, [join(BIN, 'timon-mcp.mjs')], {
    env: { PATH: process.env.PATH ?? '', TIMON_HOME: HOME, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const messages: Rpc[] = [];
  const waiting = new Map<number, () => void>();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as Rpc;
    messages.push(message);
    if (typeof message.id === 'number') waiting.get(message.id)?.();
  });
  try {
    for (const request of requests) {
      const answered = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${request.method}`)), 15_000);
        waiting.set(request.id, () => { clearTimeout(timer); resolve(); });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...request })}\n`);
      await answered;
    }
    return messages;
  } finally {
    child.kill();
  }
}

test('the server: core listed, list_changed announced before tool_get answers, the opened tool at the end', async () => {
  const daemon = await standInDaemon({ granted: ['workflow_run'], denied: ['agent_delete'] });
  try {
    const env = { TIMON_MCP_TOOLSET: 'task', TIMON_ORCH_URL: daemon.url, TIMON_MISSION_ID: 'm-toolset', TIMON_API_TOKEN: 'mission-token' };
    const messages = await session(env, [
      { id: 1, method: 'initialize', params: {} },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'tool_get', arguments: { names: ['kanban_add'] } } },
      { id: 4, method: 'tools/list' },
      { id: 5, method: 'tools/call', params: { name: 'tool_get', arguments: { names: ['agent_delete'] } } },
    ]);
    const byId = (id: number) => messages.find((message) => message.id === id)!;
    assert.equal(byId(1).result?.capabilities?.tools?.listChanged, true);
    const first = names(byId(2).result?.tools ?? []);
    assert.deepEqual(first, ['tool_list', 'tool_get', ...catalogueOrder([...toolset.CORE_TASK, 'workflow_run'])]);
    const notice = messages.findIndex((message) => message.method === 'notifications/tools/list_changed');
    assert.ok(notice !== -1 && notice < messages.indexOf(byId(3)), 'announced before the answer');
    assert.equal(messages.filter((message) => message.method === 'notifications/tools/list_changed').length, 1, 'only when the list grew');
    assert.match(byId(3).result?.content?.[0]?.text ?? '', /Opened: kanban_add\./);
    assert.deepEqual(names(byId(4).result?.tools ?? []), [...first, 'kanban_add']);
    assert.equal(byId(5).result?.isError, true, 'refused on the server');
    assert.match(byId(5).result?.content?.[0]?.text ?? '', /Not allowed for this agent: agent_delete/);
    assert.ok(daemon.seen.every((line) => line.startsWith('GET /api/missions/m-toolset/tool-rules m-toolset')), daemon.seen.join('\n'));
  } finally {
    daemon.close();
  }
});

test('the server: core + compact lists the short core, and without the variable nothing changes', async () => {
  const daemon = await standInDaemon({ granted: [], denied: [] });
  try {
    const env = { TIMON_ORCH_URL: daemon.url, TIMON_MISSION_ID: 'm-toolset' };
    const compact = await session({ ...env, TIMON_MCP_TOOLSET: 'task', TIMON_MCP_COMPACT: '1' }, [{ id: 1, method: 'tools/list' }]);
    const listed = compact[0]?.result?.tools ?? [];
    assert.deepEqual(names(listed), ['tool_list', 'tool_get', ...catalogueOrder(toolset.CORE_TASK)]);
    assert.ok(!names(listed).includes('tool_help'), 'tool_get replaces it');
    assert.ok(bytes(listed) <= TASK_CORE_COMPACT_BUDGET);

    const plain = await session(env, [{ id: 1, method: 'initialize', params: {} }, { id: 2, method: 'tools/list' }]);
    assert.deepEqual(plain.find((message) => message.id === 1)?.result?.capabilities?.tools, {});
    assert.deepEqual(plain.find((message) => message.id === 2)?.result?.tools, JSON.parse(JSON.stringify(TOOLS)));
    assert.deepEqual(daemon.seen.filter((line) => !line.includes('tool-rules')), [], 'no other call');
  } finally {
    daemon.close();
  }
});
