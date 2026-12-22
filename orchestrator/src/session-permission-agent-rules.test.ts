/**
 * The agent's `allowed_tools` and `disallowed_tools` on an ACP agent's calls
 * (beta tester on Windows, agy 1.5.25: an Antigravity agent in Accept edits,
 * on a mission nobody watched, saw `dir` and every MCP tool refused although
 * its config granted `Bash(dir)`). An ACP agent is never told of those rules:
 * the session gate applies them, with claude's meaning. Driven through
 * `permissionHost`, as the session runner does, with requests shaped as agy's
 * (`CommandLine` in the input, the command line as the title).
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PermissionRequest } from './backends/types.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-session-agent-rules-'));
await import('../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('./db.js');
const { sessionPermissionGate } = await import('./agent.js');
const { permissionHost } = await import('./mission-session.js');
const { listPending } = await import('./permissions.js');
const { shellCommandOf } = await import('./plugins-bundled/terminal-web/command-requests.js');
const { toolName } = await import('./backends/acp/events.js');
const { agentRuleMatch } = await import('./approval-rules.js');
const { agentForbiddenCommand } = await import('./backends/command-policy.js');
const { forgetProjectRoots } = await import('./cross-project-writes.js');
const { writeMeta } = await import('./projects.js');
const { agentConfig, agentDir } = await import('./paths.js');

const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'timon-agent-rules-')));
const PROJECT = join(WORK, 'rules');
mkdirSync(PROJECT, { recursive: true });
writeMeta('rules', { cwd: PROJECT });
forgetProjectRoots();

const AGENT = 'rules.agy';
mkdirSync(agentDir(AGENT), { recursive: true });
writeFileSync(agentConfig(AGENT), JSON.stringify({
  cwd: PROJECT, project: 'rules', backend: 'antigravity',
  allowed_tools: ['Bash(dir)', 'Bash(git commit:*)', 'PowerShell(Get-ChildItem *)', 'mcp__timon__agent_list', 'mcp__grepai__*'],
  disallowed_tools: ['Bash(rm:*)', 'PowerShell(Remove-Item:*)', 'mcp__danger__*', 'Bash(git commit --no-verify:*)', 'mcp__timon__mission_egress'],
}));

const owner = createTestAccount(dbApi, { email: 'agent-rules@example.test', name: 'Owner', passwordHash: 'x' });
function mission(mode: string, channel: string, meta?: Record<string, unknown>): string {
  const id = randomUUID();
  dbApi.createMission(id, AGENT, 'work', { channel, ...(meta ? { meta } : {}) }, owner.id);
  dbApi.setMissionPermissionModeOverride(id, mode);
  return id;
}
const TASK_EDITS = mission('acceptEdits', 'dispatcher');
const CHAT_EDITS = mission('acceptEdits', 'chat');
const TASK_DEFAULT = mission('default', 'dispatcher');
const CHAT_DEFAULT = mission('default', 'chat');
const CHAT_PLAN = mission('plan', 'chat');
const TASK_BYPASS = mission('bypassPermissions', 'dispatcher');
const CHAT_BYPASS = mission('bypassPermissions', 'chat');
const CONVERSION = mission('acceptEdits', 'chat', { browser_recording_id: 'br-00000000-0000-4000-8000-000000000469' });

type AcpCall = { kind?: string | null; title?: string | null; rawInput?: unknown };

function requestOf(call: AcpCall): PermissionRequest {
  const kind = call.kind ?? null;
  const title = call.title ?? null;
  return {
    toolCallId: `call-${randomUUID()}`,
    tool: toolName({ kind, title, rawInput: call.rawInput }),
    title,
    input: call.rawInput ?? {},
    kind,
  };
}

const ask = (missionId: string, call: AcpCall, signal?: AbortSignal) =>
  permissionHost(missionId, AGENT, sessionPermissionGate)(requestOf(call), signal ? { signal } : undefined);

/** agy's shell call: the command line in `CommandLine` and as the title. */
const agyCommand = (line: string): AcpCall => ({ kind: 'execute', title: line, rawInput: { CommandLine: line, WaitMsBeforeAsync: 5000 } });
const mcpCall = (title: string): AcpCall => ({ kind: 'other', title, rawInput: { limit: 5 } });

async function cardOpens(missionId: string, call: AcpCall): Promise<boolean> {
  const before = listPending(missionId).length;
  const waiting = new AbortController();
  const asked = ask(missionId, call, waiting.signal);
  let opened = false;
  for (let i = 0; i < 150 && !opened; i++) {
    opened = listPending(missionId).length > before;
    if (!opened) await new Promise((r) => setTimeout(r, 20));
  }
  waiting.abort();
  assert.deepEqual(await asked, { allow: false }, 'a dropped card is a refusal');
  return opened;
}

const eventsOf = (missionId: string, type: string) => dbApi.listEvents(missionId)
  .filter((e) => e.type === type).map((e) => JSON.parse(e.payload) as { tool_name: string; rule?: string });

test('acceptEdits, unattended: a granted command and a granted MCP tool pass with no card', async () => {
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('dir')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('git commit -m "wip"')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/agent_list')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('mcp_timon.agent_list')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('grepai/grepai_search')), { allow: true });
  assert.equal(listPending(TASK_EDITS).length, 0);
  const allowed = eventsOf(TASK_EDITS, 'permission_mode_allowed');
  // agy's shell call is a `Bash` call, as claude's (#587): its command comes from its `CommandLine`.
  assert.ok(allowed.some((p) => p.tool_name === 'Bash' && p.rule === 'Bash(dir)'), 'the thread names the rule');
});

test('default, on a conversation and unattended: a grant spares the card', async () => {
  const before = listPending(CHAT_DEFAULT).length;
  assert.deepEqual(await ask(CHAT_DEFAULT, agyCommand('dir')), { allow: true });
  assert.deepEqual(await ask(CHAT_DEFAULT, mcpCall('mcp__timon__agent_list')), { allow: true });
  assert.equal(listPending(CHAT_DEFAULT).length, before);
  assert.deepEqual(await ask(TASK_DEFAULT, agyCommand('git commit -am wip')), { allow: true });
});

test('a call no rule covers keeps today\'s answer: refused unattended in acceptEdits, a card on a conversation', async () => {
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('dir /s')), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('git commitx')), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('dir && npm test')), { allow: false }, 'each command of a line must be granted');
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('dir > out.txt')), { allow: false }, 'a redirection into a file keeps its card');
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/agent_delete')), { allow: false });
  assert.ok(eventsOf(TASK_EDITS, 'permission_mode_refused').some((p) => p.tool_name === 'Bash' && !p.rule));
  assert.equal(await cardOpens(CHAT_EDITS, agyCommand('npm test')), true);
});

test('a Timon read the product pre-approves passes with no card, unattended in acceptEdits too (09/12/2026)', async () => {
  // The librarian's missions were refused `kanban_get`, a tester `mission_status`.
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/kanban_get')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('mcp_timon.mission_status')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('mcp__timon__kanban_mark_as_done')), { allow: true });
  assert.deepEqual(await ask(TASK_DEFAULT, mcpCall('mcp_timon_trace_get')), { allow: true });
  const before = listPending(CHAT_DEFAULT).length;
  assert.deepEqual(await ask(CHAT_DEFAULT, mcpCall('timon/mission_search')), { allow: true });
  assert.equal(listPending(CHAT_DEFAULT).length, before, 'no card opened');
  assert.ok(eventsOf(TASK_EDITS, 'permission_mode_allowed').some((p) => p.tool_name === 'timon/kanban_get' && p.rule === 'pre-approved'));
  // A write, a read that runs a program, a read not yet held to the caller's team, a shell call titled as a read: today's answer.
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/agent_update')), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/doctor')), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/skill_get')), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, { kind: 'execute', title: 'timon/kanban_get', rawInput: { command: 'timon/kanban_get' } }), { allow: false });
  // The agent's own refusal still wins over the product's list.
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('timon/mission_egress')), { allow: false });
  assert.ok(eventsOf(TASK_EDITS, 'permission_mode_refused').some((p) => p.tool_name === 'timon/mission_egress' && p.rule === 'mcp__timon__mission_egress'));
});

test('plan: a pre-approved read keeps its card, as a grant does', async () => {
  assert.equal(await cardOpens(CHAT_PLAN, mcpCall('timon/kanban_get')), true);
});

test('plan: a grant does not spare the card', async () => {
  assert.equal(await cardOpens(CHAT_PLAN, agyCommand('dir')), true);
});

test('a refusal comes before any card, on a conversation as unattended, with the rule in its message', async () => {
  const before = listPending(CHAT_DEFAULT).length;
  assert.deepEqual(await ask(CHAT_DEFAULT, agyCommand('rm -rf build')), { allow: false });
  assert.deepEqual(await ask(CHAT_DEFAULT, agyCommand('dir && rm x')), { allow: false });
  assert.deepEqual(await ask(CHAT_DEFAULT, mcpCall('danger/drop_all')), { allow: false });
  assert.deepEqual(await ask(CHAT_PLAN, agyCommand('rm x')), { allow: false });
  assert.equal(listPending(CHAT_DEFAULT).length, before, 'no card opened');
  assert.deepEqual(await ask(TASK_EDITS, agyCommand('git commit --no-verify -m x')), { allow: false }, 'a refusal wins over a grant');
  const refused = eventsOf(CHAT_DEFAULT, 'permission_mode_refused');
  assert.ok(refused.some((p) => p.tool_name === 'Bash' && p.rule === 'Bash(rm:*)'));
  assert.ok(refused.some((p) => p.tool_name === 'danger/drop_all' && p.rule === 'mcp__danger__*'));
  const verdict = await sessionPermissionGate({
    mission_id: CHAT_DEFAULT, agent: AGENT, tool_name: 'rm x', input: {}, tool_use_id: randomUUID(), acp: { kind: 'execute', paths: [] },
  });
  assert.equal(verdict.behavior, 'deny');
  assert.match(verdict.message ?? '', /disallowed_tools.*Bash\(rm:\*\)/);
});

test('bypass: the agent\'s disallowed_tools refuse with no card, on a conversation as unattended', async () => {
  const before = listPending(CHAT_BYPASS).length;
  assert.deepEqual(await ask(TASK_BYPASS, agyCommand('rm -rf build')), { allow: false });
  assert.deepEqual(await ask(CHAT_BYPASS, agyCommand('git commit --no-verify -m x')), { allow: false }, 'a refusal wins over a grant');
  assert.deepEqual(await ask(CHAT_BYPASS, mcpCall('danger/drop_all')), { allow: false });
  assert.equal(listPending(CHAT_BYPASS).length, before, 'no card opened');
  const refused = eventsOf(TASK_BYPASS, 'permission_mode_refused') as { tool_name: string; rule?: string; mode?: string }[];
  assert.ok(refused.some((p) => p.tool_name === 'Bash' && p.rule === 'Bash(rm:*)' && p.mode === 'bypassPermissions'));
  const verdict = await sessionPermissionGate({
    mission_id: CHAT_BYPASS, agent: AGENT, tool_name: 'rm x', input: {}, tool_use_id: randomUUID(), acp: { kind: 'execute', paths: [] },
  });
  assert.equal(verdict.behavior, 'deny');
  assert.match(verdict.message ?? '', /disallowed_tools.*Bash\(rm:\*\).*Do not retry it another way/);
});

test('bypass: a call the agent\'s list does not cover is allowed with no card, granted or not', async () => {
  const before = listPending(CHAT_BYPASS).length;
  for (const line of ['npm install', 'git commit -m wip', 'git push origin main', 'curl https://example.test', 'dir']) {
    assert.deepEqual(await ask(CHAT_BYPASS, agyCommand(line)), { allow: true }, line);
    assert.deepEqual(await ask(TASK_BYPASS, agyCommand(line)), { allow: true }, line);
  }
  assert.deepEqual(await ask(TASK_BYPASS, mcpCall('timon/agent_delete')), { allow: true });
  assert.deepEqual(await ask(TASK_BYPASS, { kind: 'edit', title: 'File /tmp/elsewhere.txt', rawInput: { path: '/tmp/elsewhere.txt' } }), { allow: true });
  assert.equal(listPending(CHAT_BYPASS).length, before, 'no card opened');
});

test('bypass: a command every agent is denied (commandPolicy) is still allowed, the agent\'s list naming none of it', async () => {
  for (const line of ['timon service restart', 'systemctl --user restart timon-orchestrator', 'rm -rf ~']) {
    assert.ok(agentForbiddenCommand(line), `${line} is in the product's list`);
  }
  assert.deepEqual(await ask(TASK_BYPASS, agyCommand('timon service restart')), { allow: true });
  assert.deepEqual(await ask(TASK_BYPASS, agyCommand('systemctl --user restart timon-orchestrator')), { allow: true });
  // `rm -rf ~` is refused here by the agent's own `Bash(rm:*)`, never by the product's list.
  assert.deepEqual(await ask(TASK_BYPASS, agyCommand('rm -rf ~')), { allow: false });
});

/* ── agy's own shapes (#587) ────────────────────────────────────────────── */

test('agy: a command no agent may run is refused before any card, from its CommandLine', async () => {
  const before = listPending(CHAT_DEFAULT).length;
  assert.deepEqual(await ask(CHAT_DEFAULT, agyCommand('timon service restart')), { allow: false });
  assert.equal(listPending(CHAT_DEFAULT).length, before, 'no card: nobody may allow it here');
});

test('agy: its MCP calls are matched as Run mcp_<server>_<tool> and as MCP Tool with ServerName and ToolName', async () => {
  const agyMcp = (server: string, name: string): AcpCall => ({
    kind: 'other', title: `MCP Tool ${name}`, rawInput: { ServerName: server, ToolName: name, Arguments: { limit: 5 } },
  });
  // The product's list.
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('Run mcp_timon_kanban_get')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, agyMcp('timon', 'kanban_get')), { allow: true });
  // The agent's allowed_tools, a whole server's included.
  assert.deepEqual(await ask(TASK_EDITS, mcpCall('Run mcp_timon_agent_list')), { allow: true });
  assert.deepEqual(await ask(TASK_EDITS, agyMcp('grepai', 'grepai_search')), { allow: true });
  // The agent's disallowed_tools.
  assert.deepEqual(await ask(CHAT_DEFAULT, mcpCall('Run mcp_timon_mission_egress')), { allow: false });
  assert.deepEqual(await ask(CHAT_DEFAULT, agyMcp('timon', 'mission_egress')), { allow: false });
  assert.deepEqual(await ask(CHAT_DEFAULT, agyMcp('danger', 'drop_all')), { allow: false });
  const refused = eventsOf(CHAT_DEFAULT, 'permission_mode_refused');
  assert.ok(refused.some((p) => p.tool_name === 'Run mcp_timon_mission_egress' && p.rule === 'mcp__timon__mission_egress'));
  assert.ok(refused.some((p) => p.tool_name === 'MCP Tool drop_all' && p.rule === 'mcp__danger__*'));
  // Neither a shell call titled as an MCP tool, nor a server name that would pass for another, is matched.
  assert.deepEqual(await ask(TASK_EDITS, { kind: 'execute', title: 'Run mcp_timon_kanban_get', rawInput: { CommandLine: 'mcp_timon_kanban_get' } }), { allow: false });
  assert.deepEqual(await ask(TASK_EDITS, agyMcp('grepai__x', 'y')), { allow: false });
});

test('a conversion mission is still refused, its command granted or not', async () => {
  const before = listPending(CONVERSION).length;
  assert.deepEqual(await ask(CONVERSION, { kind: 'execute', title: 'dir', rawInput: { command: 'dir' } }), { allow: false });
  assert.equal(listPending(CONVERSION).length, before);
});

/* ── The matcher ─────────────────────────────────────────────────────────── */

const rules = (allowed: string[], disallowed: string[] = []) => ({ allowed, disallowed });
const shell = (line: string, title = line) => ({ tool_name: title, input: { CommandLine: line }, acp: { kind: 'execute', paths: [] } });
const tool = (name: string, kind: string | null = 'other') => ({ tool_name: name, input: {}, acp: { kind, paths: [] } });

test('matcher: claude\'s shell patterns, prefix, word-end prefix, wildcard and exact', () => {
  const r = rules(['Bash(npm run test:*)', 'Bash(ls *)', 'Bash(echo hello)', 'Bash(git * --dry-run)']);
  assert.equal(agentRuleMatch(r, shell('npm run test'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('npm run test -- a.ts'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('npm run testx')), null, 'a grant holds at a word\'s end');
  assert.equal(agentRuleMatch(r, shell('ls'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('ls -la'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('lsof')), null);
  assert.equal(agentRuleMatch(r, shell('echo hello'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('echo hello world')), null);
  assert.equal(agentRuleMatch(r, shell('git push --dry-run'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('git push')), null);
  assert.equal(agentRuleMatch(rules(['Bash']), shell('anything --at all'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('ls $(cat x)')), null, 'a substitution keeps its card');
  assert.equal(agentRuleMatch(r, shell('ls; echo hello'))?.rule, 'Bash(ls *), Bash(echo hello)');
});

test('matcher: the command line comes from the input, else from the title', () => {
  const r = rules(['Bash(dir)']);
  assert.equal(agentRuleMatch(r, { tool_name: 'dir', input: {}, acp: { kind: 'execute', paths: [] } })?.decision, 'allow');
  assert.equal(agentRuleMatch(r, { tool_name: 'Bash', input: { command: 'dir' }, acp: { kind: 'execute', paths: [] } })?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('dir', 'Run a command'))?.decision, 'allow', 'a title that is no command does not matter');
  assert.equal(agentRuleMatch(r, shell('dir /s', 'dir')), null, 'a grant reads the input, never a title that says less');
});

test('matcher: Windows, case and extension of the program, PowerShell commands', () => {
  const r = rules(['Bash(git commit:*)', 'PowerShell(Get-ChildItem *)'], ['PowerShell(Remove-Item:*)', 'Bash(del:*)']);
  assert.equal(agentRuleMatch(r, shell('git.exe commit -m x'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('GIT commit -m x'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('get-childitem -Path src'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, shell('./git commit')), null, 'a program reached by its path is not the one granted');
  assert.equal(agentRuleMatch(r, shell('remove-item -Recurse build'))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, shell('Remove-Item.exe build'))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, shell('DEL /Q build'))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, shell('C:/Windows/System32/del.exe x'))?.decision, 'deny', 'a refusal sees past the path');
  assert.equal(agentRuleMatch(r, shell('C:\\Windows\\System32\\del.exe x'))?.decision, 'deny', 'Windows separators too');
});

test('matcher: a refusal sees every command of a line, past launchers and substitutions', () => {
  const r = rules(['Bash'], ['Bash(rm:*)']);
  for (const line of ['rm -rf x', 'ls && rm x', 'ls | rm x', 'env FOO=1 rm x', 'FOO=1 rm x', 'sudo rm x', 'echo $(rm x)', 'echo `rm x`', '/bin/rm x']) {
    assert.equal(agentRuleMatch(r, shell(line))?.decision, 'deny', line);
  }
  assert.equal(agentRuleMatch(r, shell('ls -la'))?.decision, 'allow');
  assert.equal(agentRuleMatch(rules([], ['Bash'])  , shell('ls'))?.decision, 'deny', 'a bare Bash refuses every command');
});

test('matcher: MCP tools by claude\'s name, server/tool, mcp_server.tool, a whole server', () => {
  const r = rules(['mcp__timon__agent_list', 'mcp__grepai'], ['mcp__danger__*']);
  assert.equal(agentRuleMatch(r, tool('mcp__timon__agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('timon/agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('mcp_timon.agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('mcp_timon_agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('grepai/grepai_search'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('timon/agent_delete')), null);
  assert.equal(agentRuleMatch(r, tool('mcp__timon_ask__question')), null, 'another server whose name starts the same');
  assert.equal(agentRuleMatch(r, tool('danger/drop'))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, tool('timon/agent_list', 'edit')), null, 'an edit is never an MCP tool');
});

test('matcher: a bare Edit, Read or WebFetch refuses its ACP kind; a grant never opens an edit', () => {
  assert.equal(agentRuleMatch(rules([], ['Edit']), tool('File src/a.ts', 'edit'))?.decision, 'deny');
  assert.equal(agentRuleMatch(rules([], ['Read']), tool('Read x', 'read'))?.decision, 'deny');
  assert.equal(agentRuleMatch(rules([], ['WebFetch']), tool('https://x', 'fetch'))?.decision, 'deny');
  assert.equal(agentRuleMatch(rules([], ['Edit(src/**)']), tool('File src/a.ts', 'edit')), null);
  assert.equal(agentRuleMatch(rules(['Edit']), tool('File src/a.ts', 'edit')), null);
  assert.equal(agentRuleMatch(rules(['Bash(dir)']), { tool_name: 'dir', input: {} }), null, 'not an ACP call: pi applies its own');
});

test('matcher: agy\'s MCP names, a server\'s boundary kept', () => {
  const r = rules(['mcp__timon__agent_list', 'mcp__timon-browser__navigate_page', 'mcp__grepai__*'], ['mcp__danger__*']);
  assert.equal(agentRuleMatch(r, tool('Run mcp_timon_agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, tool('Run mcp_timon-browser_navigate_page'))?.decision, 'allow');
  const agyTool = (server: string, name: string, title = `MCP Tool ${name}`) => ({
    tool_name: title, input: { ServerName: server, ToolName: name }, acp: { kind: 'other', paths: [] },
  });
  assert.equal(agentRuleMatch(r, agyTool('timon', 'agent_list'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, agyTool('grepai', 'grepai_search'))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, agyTool('danger', 'x'))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, agyTool('timon_ask', 'agent_list')), null, 'another server whose name starts the same');
  assert.equal(agentRuleMatch(r, agyTool('timon', 'agent_list', 'Read x')), null, 'only agy\'s MCP Tool title reads the input');
  assert.equal(agentRuleMatch(r, tool('Run mcp_grepai_search')), null, 'a whole server is never guessed from an underscore');
  assert.equal(agentRuleMatch(r, tool('Run mcp_timon_agent_list x')), null);
  assert.equal(agentRuleMatch(r, tool('Run mcp_timon_agent_list', 'execute')), null, 'a shell call is never an MCP tool');
});

test('matcher: command fields that disagree are each refused, and none of them granted', () => {
  const r = rules(['Bash(dir)'], ['Bash(rm:*)']);
  const call = (input: Record<string, unknown>, title = 'dir') => ({ tool_name: title, input, acp: { kind: 'execute', paths: [] } });
  assert.equal(agentRuleMatch(r, call({ CommandLine: 'dir' }))?.decision, 'allow');
  assert.equal(agentRuleMatch(r, call({ command: 'dir', CommandLine: 'rm -rf x' }))?.decision, 'deny', 'the second field is refused');
  assert.equal(agentRuleMatch(r, call({ command: 'dir', CommandLine: 'npm test' })), null, 'which one runs is unknown: no grant');
  assert.equal(agentRuleMatch(r, call({ command: '', CommandLine: 'dir' }))?.decision, 'allow', 'a blank field hides nothing');
  assert.equal(agentRuleMatch(r, call({ command: 42, CommandLine: 'rm -rf x' }))?.decision, 'deny');
  assert.equal(agentRuleMatch(r, call({ CommandLine: `dir ${'x'.repeat(5000)}` })), null, 'a line out of bounds is never granted on its title');
});

test('agy: a command no agent may run, in any of its fields, is refused before any card', async () => {
  const before = listPending(CHAT_DEFAULT).length;
  const call: AcpCall = { kind: 'execute', title: 'dir', rawInput: { command: 'dir', CommandLine: 'timon service restart' } };
  assert.deepEqual(await ask(CHAT_DEFAULT, call), { allow: false });
  assert.equal(listPending(CHAT_DEFAULT).length, before, 'no card: nobody may allow it here');
});

test('the command a card offers to paste comes from agy\'s CommandLine, on one line only', () => {
  assert.equal(shellCommandOf('Bash', { command: 'ls', CommandLine: 'rm -rf x' }), null, 'fields that disagree: nothing to paste');
  assert.equal(shellCommandOf('Bash', { command: '', CommandLine: 'df -h' }), 'df -h');
  assert.equal(shellCommandOf('Bash', { CommandLine: 'df -h', WaitMsBeforeAsync: 5000 }), 'df -h');
  assert.equal(shellCommandOf('Bash', { command: 'ls -la' }), 'ls -la');
  assert.equal(shellCommandOf('Bash', { CommandLine: 'echo a\necho b' }), null, 'a second line would run on paste');
  assert.equal(shellCommandOf('Bash', { cmd: ['ls', '-la'] }), null, 'a list of words is not a line to paste');
  assert.equal(shellCommandOf('df -h', { CommandLine: 'df -h' }), null);
});
