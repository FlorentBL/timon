/**
 * The pre-approved tool names live in one module, read by the claude dialect and
 * by `ctx.provider.mcp()`. This proves the dialect still passes exactly them (and
 * the ask-form tools) to the CLI: the move out of `claude.ts` changed nothing.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../../tests/helpers/claude-provider.js');
const { buildUnderSeal } = await import('../../tests/helpers/official-providers.js');
const { PRE_APPROVED_MCP_TOOLS, configuredPreApprovedMcpTools } = await import('./mcp-preapproved.js');
const { claudeAskToolNames } = await import('../ask-mcp.js');

test('claude passes the module’s list, plus the ask-form tools, to --allowedTools', async () => {
  const spawn = await buildUnderSeal('claude', {
    agentName: 'witness', systemPrompt: 'x', message: 'hi', resumeSession: null, missionId: 'm1',
    cfg: { cwd: process.cwd(), allowed_tools: ['Read'] },
  } as never);
  const flag = spawn.args.indexOf('--allowedTools');
  assert.ok(flag >= 0);
  const passed = spawn.args[flag + 1]!.split(',');
  assert.deepEqual(passed, ['Read', ...claudeAskToolNames(), ...PRE_APPROVED_MCP_TOOLS]);
  // 101 of the `timon` servers (the 47 names PROVIDERS-SDK S1 counts, plus setup_create_tim, computer_use_propose,
  // kanban_retry, secret_list, the two closing tools, the 32 reads of 09/12/2026 and the 11 reads held to the
  // account and the team, TODO #1330, and the two discovery tools of the lean toolset, and the three Kanban proposal tools) and the 18 of the `chrome` server.
  assert.equal(passed.length - 1, 101 + 18);
  for (const name of ['kanban_pipeline_propose', 'kanban_step_propose', 'kanban_proposal_get']) {
    assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), `${name}: the card is the guard`);
  }
  assert.equal(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__kanban_pipeline_create'), false, 'writing a pipeline is never an agent\'s');
  assert.equal(PRE_APPROVED_MCP_TOOLS.filter((name) => name.startsWith('mcp__chrome__')).length, 18);
  // The setup conversation calls them: a card in front of them stalls the first minutes of a fresh install.
  for (const name of ['setup_set_soul', 'setup_recruit_team', 'setup_create_tim', 'setup_finish', 'onboarding_profile_get', 'onboarding_profile_set']) {
    assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), name);
  }
  // A read-only reviewer and a librarian read their task and its trace without a card (#403).
  for (const name of ['kanban_get', 'kanban_list', 'trace_get']) {
    assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), name);
  }
  assert.equal(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__project_todo_attachments_add'), false, 'reading a host file stays behind a decision');
  assert.equal(PRE_APPROVED_MCP_TOOLS.some((name) => !name.startsWith('mcp__timon') && !name.startsWith('mcp__chrome__')), false, 'the product pre-approves only its own tools (`timon`, and the `chrome` server it injects)');
  assert.equal(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__mission_spawn'), false, 'spawning stays behind a decision');
});

test('a read of the timon server needs no card, a read that runs a program or a mixed tool does', () => {
  // The unattended missions of 09/12/2026 were refused these in `acceptEdits`.
  for (const name of ['kanban_get', 'mission_status', 'mission_wait', 'mission_search', 'mission_egress', 'mission_permission_mode_get', 'trace_get', 'mcp_server_get']) {
    assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), name);
  }
  // Reads of agents, memory and skills, held to the caller's account and team by the daemon (`users/team-access.test.ts`).
  for (const name of ['memory_search', 'memory_rule_list', 'memory_show', 'agent_doc_list', 'agent_doc_get', 'skill_attachment_list', 'skill_resolve', 'agent_list', 'agent_trash_list', 'memory_overview', 'skill_reads']) {
    assert.ok(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), name);
  }
  // `skill_get` journals the read: not a pure read.
  assert.equal(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__skill_get'), false, 'skill_get');
  // A task's agent closes its own task, the daemon reads which from the token.
  assert.ok(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__kanban_mark_as_done'));
  assert.ok(PRE_APPROVED_MCP_TOOLS.includes('mcp__timon__kanban_mark_as_failed'));
  for (const name of ['doctor', 'project_integration_get', 'agent_extra_dirs', 'agent_pick_message', 'agent_update', 'agent_create', 'project_todo_promote', 'trigger_test', 'mcp_server_put', 'skill_put', 'mission_kill']) {
    assert.equal(PRE_APPROVED_MCP_TOOLS.includes(`mcp__timon__${name}`), false, name);
  }
  assert.equal(new Set(PRE_APPROVED_MCP_TOOLS).size, PRE_APPROVED_MCP_TOOLS.length, 'no name twice');
});

test('the list is frozen', () => {
  assert.ok(Object.isFrozen(PRE_APPROVED_MCP_TOOLS));
});

test('the user\'s pre-approved MCP tools are exact names, deduplicated, never a wildcard', () => {
  assert.deepEqual(
    configuredPreApprovedMcpTools(' mcp__notes__read_note, mcp__notes__search ,mcp__notes__read_note,,mcp__notes__*,Bash,mcp__x__y; rm -rf /'),
    ['mcp__notes__read_note', 'mcp__notes__search'],
  );
  assert.deepEqual(configuredPreApprovedMcpTools(''), []);
});
