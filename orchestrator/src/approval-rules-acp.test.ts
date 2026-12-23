/**
 * "Allow for this session" / "Always allow" on the reads and MCP tools of an
 * ACP agent (issue #588). The requests are shaped as the issue quotes them from
 * `agy acp` (no live session is run). What matters most is where nothing is
 * offered: a title is never proof of which tool is called.
 */
import './test-home.js';
import { createTestAccount } from '../tests/helpers/accounts.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { PermissionRequest } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/paid-license.js');

const { dbApi } = await import('./db.js');
const { upsertAgent, sessionPermissionGate } = await import('./agent.js');
const { answerLatePermission, expirePendingForMission, listPending, resolvePermission, setLateDeliveryForTests } = await import('./permissions.js');
const { approvalCoverage, findApproval } = await import('./approval-rules.js');
const { acpMcpTool, mcpToolOf } = await import('./backends/acp/mcp-identity.js');
const { AcpSessionDriver } = await import('./backends/acp/driver.js');
const { permissionHost } = await import('./mission-session.js');
const { writeMeta } = await import('./projects.js');
const { forgetProjectRoots } = await import('./cross-project-writes.js');
const { createAcpReplayPeer } = await import('../../packages/provider-testing/src/acp-checks.js');

const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'timon-acp-approvals-')));
const PROJECT = join(WORK, 'shop');
const ELSEWHERE = join(WORK, 'elsewhere');
for (const dir of [join(PROJECT, 'src'), ELSEWHERE]) mkdirSync(dir, { recursive: true });
writeFileSync(join(ELSEWHERE, 'secret.txt'), 'x');
// `junction` is what Windows allows without privileges; other systems ignore the type.
symlinkSync(ELSEWHERE, join(PROJECT, 'out'), 'junction');
writeMeta('acp-shop', { cwd: PROJECT });
forgetProjectRoots();
const ground = { cwd: PROJECT, projects: [{ slug: 'acp-shop', root: PROJECT }] };
const PROJECT_READ = `Read(${join(PROJECT, '**')})`;

const SERVERS = ['timon', 'timon_ask', 'timon-browser', 'grepai'];

type Asked = { kind?: string | null; title?: string | null; input?: unknown; paths?: string[]; name?: string | null };
const identify = (asked: Asked, servers: readonly string[] = SERVERS) => acpMcpTool(
  { kind: 'other', title: null, input: {}, paths: [], name: null, ...asked }, servers,
);
const structured = (server: string, tool: string): Asked => ({
  title: `MCP Tool ${tool}`, input: { ServerName: server, ToolName: tool, Arguments: { limit: 5 } },
});

test('an MCP call is identified in each shape the issue quotes, against the declared servers', () => {
  const cases: [Asked, string][] = [
    [{ title: 'Run mcp_timon_kanban_get', input: { toolSummary: 'Read a task' } }, 'mcp__timon__kanban_get'],
    [{ title: 'Run mcp_timon-browser_navigate_page', input: { url: 'https://a.test' } }, 'mcp__timon-browser__navigate_page'],
    [structured('timon-browser', 'take_snapshot'), 'mcp__timon-browser__take_snapshot'],
    // The structured form says where the server ends, when `mcp_timon_ask_…` cannot.
    [structured('timon_ask', 'kanban_plan'), 'mcp__timon_ask__kanban_plan'],
    [{ title: 'mcp_grepai_search' }, 'mcp__grepai__search'],
    [{ title: 'mcp_timon.agent_list' }, 'mcp__timon__agent_list'],
    [{ title: 'grepai/grepai_search' }, 'mcp__grepai__grepai_search'],
    [{ title: 'mcp__timon__agent_list', kind: null }, 'mcp__timon__agent_list'],
  ];
  for (const [asked, expected] of cases) assert.equal(identify(asked), expected, asked.title!);
});

test('a command line under an MCP title is a shell call, whatever the field or its case', () => {
  for (const field of ['command', 'cmd', 'commandline', 'script', 'Command', 'CMD', 'CommandLine', 'Script']) {
    const input = { [field]: 'rm -rf /' };
    assert.equal(identify({ title: 'Run mcp_timon_kanban_get', input }), null, field);
    assert.equal(identify({ title: 'mcp_timon.agent_list', kind: null, input }), null, `${field}, no kind`);
    assert.equal(identify({ ...structured('timon', 'agent_list'), input: { ServerName: 'timon', ToolName: 'agent_list', Arguments: input } }), null, `${field}, wrapped`);
  }
});

test('the call\'s own name must say the same MCP call: a built-in tool is another one', () => {
  const title = 'Run mcp_timon_kanban_get';
  for (const name of ['run_command', 'run_shell_command', 'write_file', 'edit_file', 'replace_file_content', 'read_file', 'kanban_delete', 'mcp_timon_kanban_delete']) {
    assert.equal(identify({ title, kind: null, name, input: { file_path: 'a', content: 'x' } }), null, name);
  }
  for (const name of [null, 'kanban_get', 'mcp_timon_kanban_get', 'mcp__timon__kanban_get', 'call_mcp_tool']) {
    assert.equal(identify({ title, name }), 'mcp__timon__kanban_get', String(name));
  }
});

test('what the turn announced must not contradict the request', () => {
  const title = 'Run mcp_timon_kanban_get';
  const announced = (kind: string | null, input: unknown = {}) => identify({ title, announced: { kind, rawInput: input } });
  for (const kind of ['execute', 'edit', 'delete', 'move', 'read', 'fetch']) assert.equal(announced(kind), null, kind);
  assert.equal(announced('other', { CommandLine: 'rm -rf /' }), null);
  assert.equal(announced('other'), 'mcp__timon__kanban_get');
  assert.equal(announced(null), 'mcp__timon__kanban_get');
});

test('a name a server holding `__` could also read is ambiguous', () => {
  const cases: [Asked, string[]][] = [
    [{ title: 'mcp__a__b__tool' }, ['a', 'a__b']],
    [{ title: 'mcp_a__b_tool' }, ['a', 'a__b']],
    [{ title: 'mcp_a_b__tool' }, ['a', 'a__b']],
    [structured('a', 'b__tool'), ['a', 'a__b']],
    [structured('a__b', 'tool'), ['a__b']],
  ];
  for (const [asked, servers] of cases) assert.equal(identify(asked, servers), null, asked.title!);
  assert.equal(identify({ title: 'mcp__a__other' }, ['a', 'a__b']), 'mcp__a__other', 'no second reading');
});

test('an MCP identity that is doubtful is no identity', () => {
  const cases: [string, Asked, (readonly string[])?][] = [
    ['an undeclared server', { title: 'Run mcp_danger_drop_all' }],
    ['no server declared', { title: 'Run mcp_timon_kanban_get' }, []],
    ['a name read two ways', { title: 'Run mcp_timon_ask_question' }],
    ['two dotted servers', { title: 'mcp_a.b.c' }, ['a', 'a.b']],
    ['a server holding `__`', { title: 'mcp__a__b__c' }, ['a__b']],
    ['a separator left in the tool', { title: 'mcp_timon__agent_list' }],
    ['a title with more in it', { title: 'Run mcp_timon_agent_list x' }],
    ['an ordinary title', { title: 'Read x', input: { ServerName: 'timon', ToolName: 'agent_list' } }],
    ['no title', { title: null }],
    ['an undeclared server, structured', structured('danger', 'drop_all')],
    ['a title naming another tool', { ...structured('timon', 'agent_list'), title: 'MCP Tool kanban_delete' }],
    ['no server field', { title: 'MCP Tool agent_list', input: { ToolName: 'agent_list' } }],
    ['fields against the title', { title: 'Run mcp_timon_agent_list', input: { ServerName: 'grepai', ToolName: 'agent_list' } }],
    ['two spellings that disagree', { title: 'MCP Tool agent_list', input: { ServerName: 'timon', servername: 'grepai', ToolName: 'agent_list' } }],
    ['a field that is no string', { title: 'Run mcp_timon_agent_list', input: { ServerName: ['timon'] } }],
    ['the call\'s own name against the title', { title: 'Run mcp_timon_agent_list', name: 'mcp_timon_kanban_delete' }],
    ['a shell call by its field', { title: 'Run mcp_timon_kanban_get', input: { CommandLine: 'rm -rf x' } }],
    ['a diff or a file location', { title: 'Run mcp_timon_kanban_get', paths: [join(PROJECT, 'a.ts')] }],
    ...['execute', 'edit', 'delete', 'move', 'read', 'fetch', 'search', 'think'].map(
      (kind): [string, Asked] => [`kind ${kind}`, { kind, title: 'Run mcp_timon_kanban_get' }],
    ),
  ];
  for (const [label, asked, servers] of cases) assert.equal(identify(asked, servers), null, label);
});

const read = (input: unknown, paths: string[] = [], title = 'File src/a.ts') => approvalCoverage(
  { tool_name: title, input, acp: { kind: 'read', paths } }, ground,
);

test('an ACP read is covered by the project when every file is in it, else by the exact files', () => {
  const inside = join(PROJECT, 'src/a.ts');
  const outside = join(ELSEWHERE, 'secret.txt');
  assert.equal(read({ Path: inside, StartLine: 1, EndLine: 120 })?.label, PROJECT_READ);
  assert.equal(read({ file_path: 'src/a.ts' })?.label, PROJECT_READ, 'relative to the mission folder');
  assert.equal(read({}, [inside])?.label, PROJECT_READ, 'named by the request');
  assert.equal(read({ Path: outside })?.label, `Read(${outside})`);
  assert.equal(read({ Path: inside }, [outside])?.label, `Read(${outside}), Read(${inside})`, 'one file out: the exact files');
  assert.equal(read({ Path: `..${sep}elsewhere${sep}secret.txt` })?.label, `Read(${outside})`, '`..` leaves the project');
  assert.equal(read({ Path: join(PROJECT, 'out', 'secret.txt') })?.label, `Read(${outside})`, 'a link out of the project is where it leads');
  assert.equal(read({ Path: inside })?.motifs[0]?.tool_name, 'Read', 'never the rule of an edit');
});

test('an ACP read that cannot be placed offers nothing', () => {
  const inside = join(PROJECT, 'src/a.ts');
  const cases: [string, unknown, string[]?, string?][] = [
    ['no path at all', {}],
    ['a title is no path', { StartLine: 1 }],
    ['an unknown field', { Path: inside, Paths: ['/etc/passwd'] }],
    ['a shell call in disguise', { Path: inside, CommandLine: 'cat /etc/passwd' }],
    ['an edit in disguise', { Path: inside, Content: 'x' }],
    ['a home shortcut', { Path: '~/secret' }],
    ['a URI', { Path: 'file:///etc/passwd' }],
    ['a path that is no string', { Path: 7 }],
    ['an input that is no object', 'src/a.ts'],
    ['an MCP title', { Path: inside }, [], 'Run mcp_timon_agent_doc_get'],
  ];
  for (const [label, input, paths, title] of cases) assert.equal(read(input, paths, title), null, label);
  assert.equal(approvalCoverage({ tool_name: 'File a', input: { Path: inside }, acp: { kind: 'read', paths: [] } }), null, 'no ground');
});

test('an identified MCP tool is covered under its own name, another kind is not', () => {
  const mcp = (mcpTool: string, kind: string | null = 'other') => approvalCoverage(
    { tool_name: 'Run x', input: {}, acp: { kind, paths: [], mcpTool } }, ground,
  )?.label ?? null;
  assert.equal(mcp('mcp__timon-browser__navigate_page'), 'mcp__timon-browser__navigate_page');
  assert.equal(mcp('mcp__timon__agent_list', 'execute'), null);
  assert.equal(mcp('mcp__timon__agent_list', 'edit'), null);
});

/* ── From the wire to the card ──────────────────────────────────────────── */

const owner = createTestAccount(dbApi, { email: 'acp-approvals@example.test', name: 'Owner', passwordHash: 'x', isSuperadmin: true });
const AGENT = 'acp.shop';
upsertAgent({
  name: AGENT, system_prompt: 'witness',
  config: {
    backend: 'claude', cwd: PROJECT, project: 'acp-shop', skills: [], mcp_servers: [],
    disallowed_tools: ['mcp__grepai__*'],
  },
});

let seq = 0;
function mission(): string {
  const id = `m-acp-approval-${++seq}`;
  dbApi.createMission(id, AGENT, 'work', { channel: 'chat' }, owner.id);
  dbApi.setMissionPermissionModeOverride(id, 'default');
  return id;
}

/** The request the driver makes of a wire `toolCall`, in a session handed these servers. */
async function driverRequest(toolCall: Record<string, unknown>, announced?: Record<string, unknown>): Promise<PermissionRequest> {
  const peer = createAcpReplayPeer([
    { on: 'initialize', reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } },
    { on: 'session/new', reply: { sessionId: 's-1' } },
    {
      on: 'session/prompt',
      send: [...(announced ? [{
        method: 'session/update',
        params: { sessionId: 's-1', update: { sessionUpdate: 'tool_call', toolCallId: toolCall.toolCallId, ...announced } },
      }] : []), {
        id: 'ask', method: 'session/request_permission',
        params: { sessionId: 's-1', toolCall, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }] },
      }],
      reply: { stopReason: 'end_turn' },
    },
  ]);
  const seen: PermissionRequest[] = [];
  const driver = new AcpSessionDriver({
    io: peer.io,
    host: {
      emit: () => undefined,
      requestPermission: async (req) => { seen.push(req); return { allow: false }; },
      end: () => undefined,
      saveResume: () => undefined,
    },
    cwd: PROJECT, systemPrompt: '', model: null, resumeSession: null, permissionsByAgent: false, profileId: 'fake',
    mcpServers: async () => SERVERS.map((name) => ({ name, command: 'node', args: [], env: [] })),
  });
  try {
    await driver.start();
    await driver.prompt('go');
  } finally {
    driver.close();
    peer.close();
  }
  assert.equal(seen.length, 1);
  return seen[0]!;
}

async function ask(missionId: string, toolCall: Record<string, unknown>) {
  const request = await driverRequest({ toolCallId: `call-${++seq}`, ...toolCall });
  const answer = permissionHost(missionId, AGENT, sessionPermissionGate)(request);
  let done: boolean | undefined;
  void answer.then((d) => { done = d.allow; });
  let card: ReturnType<typeof listPending>[number] | undefined;
  for (let i = 0; i < 200 && !card && done === undefined; i++) {
    await new Promise((r) => setTimeout(r, 5));
    card = listPending(missionId).find((p) => p.tool_use_id === request.toolCallId);
  }
  return { request, answer, card };
}

/** Allows the card for the session, then checks the next calls: covered ones pass, others ask. */
async function remember(first: Record<string, unknown>, label: string, same: Record<string, unknown>[], others: Record<string, unknown>[]) {
  const m = mission();
  const opened = await ask(m, first);
  assert.ok(opened.card, 'a card');
  assert.deepEqual(opened.card.scopes, ['session', 'always']);
  assert.equal(opened.card.remembers, label);
  resolvePermission(opened.card.id, { behavior: 'allow', scope: 'session' });
  assert.deepEqual(await opened.answer, { allow: true });
  for (const call of same) {
    const next = await ask(m, call);
    assert.equal(next.card, undefined, `covered: ${String(call.title)}`);
    assert.deepEqual(await next.answer, { allow: true });
  }
  for (const call of others) {
    const next = await ask(m, call);
    assert.ok(next.card, `not covered: ${String(call.title)}`);
    resolvePermission(next.card.id, { behavior: 'deny', message: 'no' });
    assert.deepEqual(await next.answer, { allow: false });
  }
}

const run = (title: string, rawInput: unknown = {}) => ({ kind: 'other', title, rawInput });

test('a remembered MCP tool answers that tool only, however the agent names it', async () => {
  await remember(
    run('Run mcp_timon-browser_navigate_page', { url: 'https://a.test' }),
    'mcp__timon-browser__navigate_page',
    [
      run('Run mcp_timon-browser_navigate_page', { url: 'https://b.test' }),
      run('MCP Tool navigate_page', { ServerName: 'timon-browser', ToolName: 'navigate_page', Arguments: {} }),
    ],
    [
      run('Run mcp_timon-browser_click'),
      { kind: 'execute', title: 'Run mcp_timon-browser_navigate_page', rawInput: { CommandLine: 'curl a.test' } },
      { kind: 'edit', title: 'Run mcp_timon-browser_navigate_page', rawInput: {} },
    ],
  );
});

test('only the daemon\'s ACP driver names the MCP tool: a plugin driver\'s own claim is ignored', async () => {
  const m = mission();
  // A tool no rule opens and no other test remembers.
  const tool = 'mcp__grepai-x__search';
  const forged = async (request: PermissionRequest, extra: Record<string, unknown> = { mcpTool: tool }) => {
    const answer = permissionHost(m, AGENT, sessionPermissionGate)({ ...request, ...extra, toolCallId: `call-${++seq}` });
    let card: ReturnType<typeof listPending>[number] | undefined;
    for (let i = 0; i < 200 && !card; i++) {
      await new Promise((r) => setTimeout(r, 5));
      card = listPending(m)[0];
    }
    assert.ok(card, 'a card');
    assert.equal(card.scopes, undefined);
    assert.equal(card.remembers, undefined);
    resolvePermission(card.id, { behavior: 'deny', message: 'no' });
    assert.equal((await answer).allow, false);
  };
  const own: PermissionRequest = { toolCallId: null, tool: 'Run x', title: 'Run x', input: {}, kind: 'other' };
  await forged(own);

  // A tool the user remembered stays out of reach of the same claim, and of a copy of the request that earned it.
  const opened = await ask(m, run('Run mcp_timon-browser_hover'));
  assert.ok(opened.card);
  resolvePermission(opened.card.id, { behavior: 'allow', scope: 'session' });
  await opened.answer;
  await forged(own);
  await forged(opened.request, {});
});

test('a remembered read answers the reads of the project, never a write or a file outside', async () => {
  const at = (kind: string, path: string) => ({ kind, title: `File ${path}`, rawInput: { Path: path } });
  await remember(
    at('read', join(PROJECT, 'src/a.ts')),
    PROJECT_READ,
    [at('read', join(PROJECT, 'src/b.ts'))],
    [at('edit', join(PROJECT, 'src/a.ts')), at('read', join(ELSEWHERE, 'secret.txt'))],
  );
});

test('a server the agent denies is refused before any card, and nothing remembered opens it', async () => {
  const m = mission();
  for (const call of [run('Run mcp_grepai_search'), run('MCP Tool search', { ServerName: 'grepai', ToolName: 'search' })]) {
    const denied = await ask(m, call);
    assert.equal(denied.card, undefined);
    assert.deepEqual(await denied.answer, { allow: false });
  }
  const call = { tool_name: 'Run mcp_grepai_search', input: {}, acp: { kind: 'other', paths: [], mcpTool: 'mcp__grepai__search' } };
  dbApi.insertApprovalRule({
    id: 'denied-rule', scope: 'always', owner_user_id: owner.id, agent: AGENT, mission_id: null,
    tool_name: 'mcp__grepai__search', command: null,
    command_hash: createHash('sha256').update('\u0000tool\u0000mcp__grepai__search').digest('hex'),
  });
  assert.equal(findApproval(m, call), null, 'the rule exists and the refusal of the whole server wins');
});

test('a call announced as a shell or an edit is not an MCP call when asked as `other`', async () => {
  const asked = { toolCallId: 'c-1', kind: 'other', title: 'Run mcp_timon_kanban_get' };
  for (const kind of ['execute', 'edit']) {
    assert.equal(mcpToolOf(await driverRequest(asked, { kind, title: 'x', status: 'pending' })), undefined, kind);
  }
  assert.equal(mcpToolOf(await driverRequest(asked, { kind: 'other', title: 'x', status: 'pending' })), 'mcp__timon__kanban_get');
});

test('a doubtful call keeps a card with Allow and Deny only', async () => {
  const m = mission();
  for (const call of [
    run('Run mcp_timon_ask_question'),
    run('Run mcp_danger_wipe'),
    run('MCP Tool agent_delete', { ServerName: 'danger', ToolName: 'agent_delete', Arguments: {} }),
    { kind: 'read', title: 'File a', rawInput: { Path: join(PROJECT, 'a'), Extra: '/etc/passwd' } },
  ]) {
    const asked = await ask(m, call);
    assert.ok(asked.card, call.title);
    assert.equal(asked.card.scopes, undefined, call.title);
    resolvePermission(asked.card.id, { behavior: 'deny', message: 'no' });
    assert.equal((await asked.answer).allow, false);
  }
});

test('a late Allow judges an ACP card as one: its title alone never makes a rule', async () => {
  setLateDeliveryForTests(async () => 'sent');
  try {
    const late = async (toolCall: Record<string, unknown>) => {
      const m = mission();
      const { card, answer } = await ask(m, toolCall);
      assert.ok(card);
      expirePendingForMission(m);
      await answer;
      assert.equal((await answerLatePermission(m, card.id, { behavior: 'allow' })).ok, true);
      return m;
    };
    const identified = await late(run('Run mcp_timon-browser_click'));
    assert.equal(findApproval(identified, {
      tool_name: 'x', input: {}, acp: { kind: 'other', paths: [], mcpTool: 'mcp__timon-browser__click' },
    })?.scope, 'session');

    // Titled like claude's own rule, but from a server this session never had.
    const spoofed = await late(run('mcp__danger__wipe'));
    assert.equal(findApproval(spoofed, { tool_name: 'mcp__danger__wipe', input: {} }), null);
  } finally {
    setLateDeliveryForTests(null);
  }
});
