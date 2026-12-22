import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProviderContext, dialectConformance, defineConformanceTests } from '../../../packages/provider-testing/src/index.js';
import { claudeToolset, commandPolicyDenyRules, createClaudeProvider, FILE_EDIT_GUIDANCE, extraDirArgs, thirdPartyEndpoint, TOOL_SEARCH_ENV, withToolSearchEnv, writeGuardSettings, WRITE_GUARD_TIMEOUT_S } from '../../official-providers/provider-claude/lib/claude.js';
import { CLAUDE_SIGN_IN_ENV, createClaudeToken, withSignInEnv } from '../../official-providers/provider-claude/lib/token.js';
import { createClaudeUsage } from '../../official-providers/provider-claude/lib/usage.js';
// The contract the plugin's manifest declares, which `scratch.profile` needs.
const { timon: { apiVersion } } = JSON.parse((await import('node:fs')).readFileSync(new URL('../../official-providers/provider-claude/package.json', import.meta.url), 'utf8')) as { timon: { apiVersion: number } };
const ctx = createProviderContext({ apiVersion });
const token = createClaudeToken(ctx.provider);
const usage = createClaudeUsage(ctx.provider, token);
const definition = createClaudeProvider(ctx.provider, token, usage);
ctx.provider.registerProvider(definition);
const dialect = ctx.registered.dialect('claude');
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const scratch = await ctx.provider.scratch.mission({ missionId: 'mission-contract-0001' } as never);
process.on('exit', () => ctx.cleanup());
defineConformanceTests(test, dialectConformance(dialect, { id: 'claude', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } }, {
 transcript: readFileSync(join(import.meta.dirname, '../backends/__fixtures__/claude.jsonl'), 'utf8'),
 sessionId: '3f9a1c52-7e64-4d0b-9a11-0b2c8de41f77', cmd: 'claude', model: 'sonnet',
}, { cwd: scratch.path, scratchDirs: [scratch.path] }), '[Claude plugin]');
test('Claude keeps its persistent process, session controls, login and model controls', () => {
  assert.equal(definition.transport.kind, 'stdio-persistent');
  assert.equal(definition.session.store, 'global');
  assert.equal(definition.session.resumable, true);
  assert.equal(definition.permission.model, 'mcp-bridge');
  assert.deepEqual(definition.reasoning.controls, ['levels', 'budget', 'toggle']);
  assert.deepEqual(ctx.provider.runtime.check.definitionProblems(definition), []);
});

test('a minimal launch uses only the response instructions and prompt, with no tool or project setting source', async () => {
  const launch = await dialect.buildSpawn({
    agentName: 'test', missionId: 'minimal-claude-test', cfg: { model: 'haiku', cwd: scratch.path },
    systemPrompt: 'Use JSON.', message: 'Return true.', resumeSession: null,
    timonMcp: false, oneShot: true, readOnlyTools: true, minimalContext: true,
  }, { id: 'claude', cmd: 'claude', env: {} });
  for (const flag of ['--tools=', '--strict-mcp-config', '--setting-sources=', '--no-session-persistence', '--disable-slash-commands']) {
    assert.ok(launch.args.includes(flag));
  }
  const file = (flag: string) => readFileSync(launch.args[launch.args.indexOf(flag) + 1]!, 'utf8');
  assert.equal(file('--append-system-prompt-file'), 'Use JSON.');
  assert.deepEqual(JSON.parse(file('--mcp-config')), { mcpServers: {} });
  assert.deepEqual(JSON.parse(file('--settings')), {
    disableClaudeAiConnectors: true, disableAllHooks: true, autoMemoryEnabled: false, forceLoginMethod: 'claudeai',
  });
  assert.match(launch.initialStdin!, /Return true\./);
  assert.equal(launch.env?.ANTHROPIC_API_KEY, '');
  // Plan mode would answer with Sonnet whatever the requested model.
  assert.equal(launch.args[launch.args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(launch.args[launch.args.indexOf('--model') + 1], 'haiku');
  assert.equal(launch.args[launch.args.indexOf('--max-turns') + 1], '1');
  // A schema answers through the StructuredOutput tool, which needs turns of its own.
  const structured = await dialect.buildSpawn({
    agentName: 'test', missionId: 'minimal-claude-schema', cfg: { model: 'haiku', cwd: scratch.path },
    systemPrompt: 'Use JSON.', message: 'Return true.', resumeSession: null,
    timonMcp: false, oneShot: true, readOnlyTools: true, minimalContext: true,
    outputSchema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
  }, { id: 'claude', cmd: 'claude', env: {} });
  assert.equal(structured.args[structured.args.indexOf('--max-turns') + 1], '3');
  assert.ok(structured.args.includes('--json-schema'));
});
test('fenced, Claude Code\'s own sandbox is kept off by command-line settings, which outrank the user\'s and the project\'s', () => {
  const declaration = { offArgs: ['--settings', '{"sandbox":{"enabled":false}}'] };
  assert.deepEqual(definition.permission.nestedSandbox, declaration);
  assert.deepEqual(dialect.nestedSandbox, declaration);
  assert.deepEqual(JSON.parse(declaration.offArgs[1]), { sandbox: { enabled: false } });
});

test('a persistent model change is acknowledged on the control channel without leaking into chat events', async () => {
  const { PassThrough } = await import('node:stream');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let written = '';
  stdin.on('data', (chunk) => { written += String(chunk); });
  const changed = definition.session.setModel({ stdin, stdout }, 'opus');
  const request = JSON.parse(written);
  assert.equal(request.request.subtype, 'set_model');
  assert.equal(request.request.model, 'opus');
  assert.deepEqual(definition.codec.parseLine(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id } })), []);
  assert.equal(await changed, true);
  assert.equal(definition.codec.parseLine(JSON.stringify({ type: 'control_response', request_id: 'someone-else' })).length, 1);
  stdin.destroy(); stdout.destroy();
});

/** A live process's pipes, and every frame written on its stdin. */
async function pipes() {
  const { PassThrough } = await import('node:stream');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const frames: unknown[] = [];
  stdin.on('data', (chunk) => { for (const line of String(chunk).split('\n').filter(Boolean)) frames.push(JSON.parse(line)); });
  return { stdin, stdout, frames, flush: () => new Promise<void>((resolve) => setImmediate(resolve)) };
}

test('an MCP elicitation the CLI asks its host is a host_request, answered by a control_response on stdin', async () => {
  // As Claude Code 2.1.334 writes it in stream-json (`control_request`, subtype `elicitation`).
  const schema = { type: 'object', properties: { confirm: { type: 'boolean', title: 'Send it?' } }, required: ['confirm'] };
  const events = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-elic-1',
    request: { subtype: 'elicitation', mcp_server_name: 'gmail', message: 'Send the mail to Ada?', mode: 'form',
      requested_schema: schema, property_order: ['confirm'], title: 'Send mail' },
  }));
  assert.deepEqual(events, [{ type: 'host_request', payload: {
    type: 'host_request', kind: 'elicitation', requestId: 'req-elic-1', serverName: 'gmail',
    message: 'Send the mail to Ada?', mode: 'form', requestedSchema: schema,
  } }]);

  const io = await pipes();
  definition.codec.answerHostRequest!(io, 'req-elic-1', { action: 'accept', content: { confirm: true } });
  await io.flush();
  assert.deepEqual(io.frames, [{ type: 'control_response', response: {
    subtype: 'success', request_id: 'req-elic-1', response: { action: 'accept', content: { confirm: true } },
  } }]);
  io.stdin.destroy(); io.stdout.destroy();
});

test('a URL elicitation keeps its url; decline and cancel go back without content', async () => {
  const [event] = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-url',
    request: { subtype: 'elicitation', mcp_server_name: 'drive', message: 'Sign in to Drive', mode: 'url',
      url: 'https://accounts.example.com/consent', elicitation_id: 'el-9' },
  }));
  assert.deepEqual(event, { type: 'host_request', payload: {
    type: 'host_request', kind: 'elicitation', requestId: 'req-url', serverName: 'drive', message: 'Sign in to Drive',
    mode: 'url', requestedSchema: null, url: 'https://accounts.example.com/consent', elicitationId: 'el-9',
  } });
  // No mode: the MCP default, a form.
  const [form] = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-plain', request: { subtype: 'elicitation', mcp_server_name: 's', message: 'm' },
  }));
  assert.equal((form!.payload as { mode: string }).mode, 'form');

  const io = await pipes();
  definition.codec.answerHostRequest!(io, 'req-url', { action: 'decline', content: { ignored: 'x' } });
  definition.codec.answerHostRequest!(io, 'req-plain', { action: 'cancel' });
  await io.flush();
  assert.deepEqual(io.frames, [
    { type: 'control_response', response: { subtype: 'success', request_id: 'req-url', response: { action: 'decline' } } },
    { type: 'control_response', response: { subtype: 'success', request_id: 'req-plain', response: { action: 'cancel' } } },
  ]);
  io.stdin.destroy(); io.stdout.destroy();
});

test('the elicitation_complete notification is relayed as host_request_complete, by the id the url request carried', () => {
  assert.deepEqual(definition.codec.parseLine(JSON.stringify({
    type: 'system', subtype: 'elicitation_complete', mcp_server_name: 'drive', elicitation_id: 'el-9', uuid: 'u1', session_id: 's1',
  })), [{ type: 'host_request_complete', payload: { type: 'host_request_complete', kind: 'elicitation', elicitationId: 'el-9' } }]);
  // A form request has no external step: its id is not forwarded.
  const [form] = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-f', request: { subtype: 'elicitation', mcp_server_name: 's', message: 'm', mode: 'form', elicitation_id: 'el-f' },
  }));
  assert.equal('elicitationId' in (form!.payload as object), false);
  // Without an id it names nothing: it stays a raw event.
  const [raw] = definition.codec.parseLine(JSON.stringify({ type: 'system', subtype: 'elicitation_complete', mcp_server_name: 'drive' }));
  assert.notEqual(raw!.type, 'host_request_complete');
});

test('a control request of a subtype Timon does not handle is answered with an error, never left waiting', async () => {
  const [event] = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-hook', request: { subtype: 'hook_callback', callback_id: 'h1' },
  }));
  assert.equal(event!.type, 'host_request');
  const payload = event!.payload as { kind: string; requestId: string };
  assert.equal(payload.requestId, 'req-hook');
  assert.notEqual(payload.kind, 'elicitation', 'a kind the daemon does not know: it declines it at once');

  const io = await pipes();
  // What the daemon does with a kind it does not know.
  definition.codec.answerHostRequest!(io, 'req-hook', { action: 'decline' });
  // The id is forgotten once answered: a later request reusing it is an elicitation again.
  definition.codec.answerHostRequest!(io, 'req-hook', { action: 'cancel' });
  await io.flush();
  assert.deepEqual(io.frames, [
    { type: 'control_response', response: { subtype: 'error', request_id: 'req-hook', error: 'Timon does not handle this control request' } },
    { type: 'control_response', response: { subtype: 'success', request_id: 'req-hook', response: { action: 'cancel' } } },
  ]);
  // A line without an id is no request: it stays a raw event.
  assert.deepEqual(definition.codec.parseLine(JSON.stringify({ type: 'control_request', request: { subtype: 'elicitation' } })),
    [{ type: 'control_request', payload: { type: 'control_request', request: { subtype: 'elicitation' } } }]);
  io.stdin.destroy(); io.stdout.destroy();
});

test('TODO #1310: a control_cancel_request is relayed as host_request_cancelled, and an unhandled request it gives up is forgotten', async () => {
  // As the CLI writes it when the call that raised the elicitation is aborted.
  assert.deepEqual(definition.codec.parseLine(JSON.stringify({ type: 'control_cancel_request', request_id: 'req-elic-1' })),
    [{ type: 'host_request_cancelled', payload: { type: 'host_request_cancelled', requestId: 'req-elic-1' } }]);

  // An unhandled subtype the CLI withdraws: its id no longer answers with an error.
  definition.codec.parseLine(JSON.stringify({ type: 'control_request', request_id: 'req-hook-2', request: { subtype: 'hook_callback' } }));
  definition.codec.parseLine(JSON.stringify({ type: 'control_cancel_request', request_id: 'req-hook-2' }));
  const io = await pipes();
  definition.codec.answerHostRequest!(io, 'req-hook-2', { action: 'cancel' });
  await io.flush();
  assert.deepEqual(io.frames, [{ type: 'control_response', response: {
    subtype: 'success', request_id: 'req-hook-2', response: { action: 'cancel' },
  } }]);
  io.stdin.destroy(); io.stdout.destroy();

  // Without an id it names nothing: it stays a raw event.
  assert.deepEqual(definition.codec.parseLine(JSON.stringify({ type: 'control_cancel_request' })),
    [{ type: 'control_cancel_request', payload: { type: 'control_cancel_request' } }]);
});

test('an elicitation with a field of the wrong type leaves it out, so the daemon declines it as unreadable', () => {
  const [event] = definition.codec.parseLine(JSON.stringify({
    type: 'control_request', request_id: 'req-bad', request: { subtype: 'elicitation', mcp_server_name: 42, message: 'm', requested_schema: [1] },
  }));
  const payload = event!.payload as Record<string, unknown>;
  assert.equal('serverName' in payload, false);
  assert.equal(payload.requestedSchema, null);
});

test('an answer to a process whose stdin is closed writes nothing and does not throw; the daemon reaches it through the dialect', async () => {
  const io = await pipes();
  io.stdin.end();
  assert.doesNotThrow(() => definition.codec.answerHostRequest!(io, 'req-late', { action: 'cancel' }));
  const destroyed = await pipes();
  destroyed.stdin.destroy();
  assert.doesNotThrow(() => definition.codec.answerHostRequest!(destroyed, 'req-late', { action: 'cancel' }));
  assert.doesNotThrow(() => definition.codec.answerHostRequest!({} as never, 'req-late', { action: 'cancel' }));
  await io.flush();
  assert.deepEqual(io.frames, []);

  assert.equal(typeof dialect.answerHostRequest, 'function', 'the native dialect exposes the codec\'s answer');
  const live = await pipes();
  dialect.answerHostRequest!(live as never, 'req-dialect', { action: 'accept', content: { pick: ['a', 'b'] } });
  await live.flush();
  assert.deepEqual(live.frames, [{ type: 'control_response', response: {
    subtype: 'success', request_id: 'req-dialect', response: { action: 'accept', content: { pick: ['a', 'b'] } },
  } }]);
  live.stdin.destroy(); live.stdout.destroy();
});

test('C4: a Claude sign-in is read where the CLI keeps it, and its absence says how to sign in', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const configDir = mkdtempSync(join(tmpdir(), 'timon-claude-auth-'));
  const env = { CLAUDE_CONFIG_DIR: configDir };
  const missing = await definition.declares.authStatus!(env);
  assert.equal(missing.ok, false);
  assert.equal(missing.signInCommand, 'claude');
  writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'expired', expiresAt: 1, refreshToken: 'r' } }));
  assert.equal((await definition.declares.authStatus!(env)).ok, true, 'a refresh token renews an expired access token');
  assert.equal((await definition.declares.authStatus!({ ...env, ANTHROPIC_API_KEY: 'sk-test' })).source, 'environment');
});

test('an unfinished background job at resume says when its access is lost, without changing its status', () => {
  const notice = {
    type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'stopped',
    reason: 'unfinished_at_resume', summary: 'Background shell command did not finish.',
  };
  const [event] = definition.codec.parseLine(JSON.stringify(notice));
  const { summary } = event!.payload as typeof notice;
  assert.deepEqual(event, { type: 'system', payload: { ...notice, summary } });
  assert.ok(summary.startsWith(notice.summary));
  assert.match(summary, /may still be running/);
  assert.match(summary, /until the mission ends/);
  assert.match(summary, /401/);
  for (const other of [{ ...notice, reason: 'cancelled' }, { ...notice, status: 'completed', reason: undefined }]) {
    const raw = JSON.stringify(other);
    assert.deepEqual(definition.codec.parseLine(raw), [{ type: 'system', payload: JSON.parse(raw) }]);
  }
});

test('a claude api_retry is a provider retry with its attempt, ceiling, delay and kind', () => {
  const events = definition.codec.parseLine(JSON.stringify({
    type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1200,
    error_status: 529, error: 'overloaded_error', session_id: 's', uuid: 'u',
  }));
  assert.deepEqual(events, [{ type: 'provider_retry', payload: {
    type: 'provider_retry', attempt: 2, max: 10, delay_ms: 1200, kind: 'overloaded', cause: 'HTTP 529 overloaded_error',
  } }]);
  const [network] = definition.codec.parseLine(JSON.stringify({
    type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: null, error: 'unknown',
  }));
  assert.equal((network!.payload as { kind: string }).kind, 'transport');
});

test('a rewind resumes the session at the last message the CLI wrote before the cut', async () => {
  const rewind = definition.session.rewind!;
  const row = (id: number, type: string, payload: object) => ({ id, type, payload: JSON.stringify(payload) });
  const sessionId = 'session-a';
  const thread = [
    row(1, 'user', { type: 'user', message: { role: 'user', content: 'Timon logs this one, no uuid' } }),
    row(2, 'system', { type: 'system', subtype: 'init', uuid: 'init-uuid', session_id: sessionId }),
    row(3, 'assistant', { type: 'assistant', uuid: 'tool-call', session_id: sessionId }),
    row(4, 'user', { type: 'user', uuid: 'tool-result', session_id: sessionId }),
    row(5, 'assistant', { type: 'assistant', uuid: 'answer', session_id: sessionId }),
    row(6, 'result', { type: 'result', uuid: 'result-uuid', session_id: sessionId }),
    row(7, 'rewind', { type: 'rewind', from_event_id: 8 }),
  ];
  assert.deepEqual(await rewind({ missionId: 'm', sessionId, events: thread }), { resume: sessionId, resumeAt: 'answer' });
  // Rewound to the first message: nothing left to resume, a fresh session.
  assert.deepEqual(await rewind({ missionId: 'm', sessionId, events: [thread[6]!] }), { resume: null });
  // A message of an older session lacks what came after it: summary mode.
  await assert.rejects(rewind({ missionId: 'm', sessionId: 'session-b', events: thread }), /another session/);
  // The user spoke, the CLI wrote nothing that can be resumed at: summary mode, not a blank session.
  await assert.rejects(rewind({ missionId: 'm', sessionId, events: [thread[0]!, thread[1]!] }), /no message/);
});

test('an unknown resume point reads as a session not found, which the daemon turns into summary mode', () => {
  assert.equal(definition.session.notFound!('No message found with message.uuid of: 00000000-0000-0000-0000-000000000000\n'), true);
  assert.equal(definition.session.notFound!('No conversation found with session ID: x\n'), true);
  assert.equal(definition.session.notFound!('some other failure\n'), false);
});

test('#1104: the `claude` subscription profile keeps the CLI\'s own config folder', async () => {
  const spec = await dialect.buildSpawn({
    agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null, missionId: 'mission-claude-config-1',
    cfg: { cwd: scratch.path, permission_mode: 'auto', mcp_servers: [] },
  } as never, { id: 'claude', cmd: 'claude', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } } as never);
  assert.equal(spec.env?.CLAUDE_CONFIG_DIR, undefined);
});

test('tool search is off on an endpoint other than Anthropic\'s, which leaves deferred tool schemas unexpanded', async () => {
  const spawnEnv = async (id: string, env: Record<string, string>) => (await dialect.buildSpawn({
    agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null, missionId: `mission-claude-tool-search-${id}`,
    cfg: { cwd: scratch.path, permission_mode: 'auto', mcp_servers: [] },
  } as never, { id, cmd: 'claude', env } as never)).env;
  // A compatible endpoint (a local server, Z.ai, Kimi): every tool declared in full.
  assert.equal((await spawnEnv('local', { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080' }))?.[TOOL_SEARCH_ENV], 'false');
  assert.equal((await spawnEnv('zai', { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' }))?.[TOOL_SEARCH_ENV], 'false');
  // Anthropic's own API expands the references: the CLI keeps its default.
  assert.equal((await spawnEnv('direct', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }))?.[TOOL_SEARCH_ENV], undefined);
  // A profile that sets the switch itself keeps its value.
  assert.equal((await spawnEnv('proxy', { ANTHROPIC_BASE_URL: 'https://proxy.test', [TOOL_SEARCH_ENV]: 'true' }))?.[TOOL_SEARCH_ENV], 'true');
  // The base URL may come from the daemon's environment rather than the profile.
  assert.deepEqual(withToolSearchEnv(undefined, { ANTHROPIC_BASE_URL: 'https://llm.test' }), { [TOOL_SEARCH_ENV]: 'false' });
  assert.equal(withToolSearchEnv(undefined, {}), undefined);
  assert.equal(withToolSearchEnv({ ANTHROPIC_BASE_URL: 'not a url' }, {})?.[TOOL_SEARCH_ENV], 'false');
});

test('--prompt-suggestions is asked only when the person turned the setting on', async () => {
  const argsFor = async (id: string, extra: Record<string, unknown>) => (await dialect.buildSpawn({
    agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null, missionId: `mission-claude-suggest-${id}`,
    cfg: { cwd: scratch.path, permission_mode: 'auto', mcp_servers: [] }, ...extra,
  } as never, { id: 'claude', cmd: 'claude', env: {} } as never)).args;
  assert.ok(!(await argsFor('off', {})).includes('--prompt-suggestions'));
  assert.ok((await argsFor('on', { promptSuggestions: true })).includes('--prompt-suggestions'));
});

test('a prompt_suggestion line decodes to an event with the trimmed text; an empty or malformed one to nothing', () => {
  const decode = (line: unknown) => definition.codec.parseLine(JSON.stringify(line));
  assert.deepEqual(decode({ type: 'prompt_suggestion', suggestion: '  run the tests ', uuid: 'u', session_id: 's' }),
    [{ type: 'prompt_suggestion', payload: { suggestion: 'run the tests' } }]);
  assert.deepEqual(decode({ type: 'prompt_suggestion', suggestion: '   ' }), []);
  assert.deepEqual(decode({ type: 'prompt_suggestion', suggestion: 3 }), []);
  assert.deepEqual(decode({ type: 'prompt_suggestion' }), []);
});

test('the timon server lists its core toolset only where tool search is off, every schema otherwise sent in full', async () => {
  const asked: Array<{ toolset?: string }> = [];
  const services = { ...ctx.provider, mcp: (spawn: never, options: { toolset?: string }) => {
    asked.push(options);
    return ctx.provider.mcp(spawn, options as never);
  } };
  const spy = createClaudeProvider(services as never, token, usage);
  const toolsetFor = async (id: string, env: Record<string, string>) => {
    asked.length = 0;
    await spy.launch({
      agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null, missionId: `mission-claude-toolset-${id}`,
      cfg: { cwd: scratch.path, permission_mode: 'auto', mcp_servers: [] },
    } as never, { id, cmd: 'claude', env } as never);
    assert.equal(asked.length, 1);
    return asked[0]!.toolset;
  };
  // GLM/Z.ai, Kimi, a local server: core, the rest opened with tool_get.
  assert.equal(await toolsetFor('zai', { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' }), 'core');
  assert.equal(await toolsetFor('local', { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080' }), 'core');
  // Anthropic's API defers the schemas itself: the whole catalogue, as before.
  assert.equal(await toolsetFor('direct', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }), undefined);
  // A proxy whose profile turns tool search back on defers them too.
  assert.equal(await toolsetFor('proxy', { ANTHROPIC_BASE_URL: 'https://proxy.test', [TOOL_SEARCH_ENV]: 'true' }), undefined);
  assert.equal(claudeToolset(undefined), 'full');
  assert.equal(claudeToolset({ [TOOL_SEARCH_ENV]: 'false' }), 'core');
});

test('#1369: the account\'s claude.ai connectors are cut on an endpoint other than Anthropic\'s, whatever the agent excludes', async () => {
  const settingsOf = async (id: string, env: Record<string, string>) => {
    const { args } = await dialect.buildSpawn({
      agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null, missionId: `mission-claude-connectors-${id}`,
      cfg: { cwd: scratch.path, permission_mode: 'auto', mcp_servers: [] },
    } as never, { id, cmd: 'claude', env } as never);
    const at = args.indexOf('--settings');
    return at === -1 ? {} : JSON.parse(args[at + 1]!) as { disableClaudeAiConnectors?: boolean };
  };
  assert.equal((await settingsOf('zai', { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' })).disableClaudeAiConnectors, true);
  // A proxy that turns tool search back on still serves a model the account's data should not reach unasked.
  assert.equal((await settingsOf('proxy', { ANTHROPIC_BASE_URL: 'https://proxy.test', [TOOL_SEARCH_ENV]: 'true' })).disableClaudeAiConnectors, true);
  assert.equal((await settingsOf('direct', { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).disableClaudeAiConnectors, undefined);
  assert.equal(thirdPartyEndpoint(undefined, {}), false);
  assert.equal(thirdPartyEndpoint(undefined, { ANTHROPIC_BASE_URL: 'https://llm.test' }), true);
  assert.equal(thirdPartyEndpoint({ ANTHROPIC_BASE_URL: 'https://eu.api.anthropic.com' }, {}), false);
});

test('an agent\'s extra folders: --add-dir for each, an Edit rule refused on a read one, no read one without a fence', async () => {
  const dirs = [{ path: '/srv/notes', mode: 'write' }, { path: '/srv/library/', mode: 'read' }, { path: '/srv/my books', mode: 'read' }];
  assert.deepEqual(extraDirArgs(dirs, 'linux'), {
    args: ['--add-dir', '/srv/notes', '--add-dir', '/srv/library/', '--add-dir', '/srv/my books'],
    denied: ['Edit(//srv/library/**)'],
  });
  // Windows has no fence: a read folder is left to the permission classifier.
  assert.deepEqual(extraDirArgs([{ path: 'C:\\docs', mode: 'read' }, { path: 'C:\\work', mode: 'write' }], 'win32'), {
    args: ['--add-dir', 'C:\\work'], denied: [],
  });
  assert.deepEqual(extraDirArgs(undefined, 'linux'), { args: [], denied: [] });
});

test('the write guard runs the forms server\'s Node on the hook script beside it (TODO #1239)', () => {
  const forms = { role: 'forms', type: 'stdio', command: '/opt/node/bin/node', args: ['/opt/timon/bin/permission-mcp.mjs'], env: { TIMON_ORCH_URL: 'http://127.0.0.1:3001' } };
  const linux = writeGuardSettings([forms], 'linux');
  const hook = linux?.hooks.PreToolUse[0];
  assert.match(hook?.matcher ?? '', /^Edit\|MultiEdit\|Write\|NotebookEdit\|Bash/);
  assert.equal(hook?.hooks[0]?.command, "'/opt/node/bin/node' '/opt/timon/bin/write-guard-hook.mjs'");
  assert.equal(hook?.hooks[0]?.timeout, WRITE_GUARD_TIMEOUT_S);
  // Electron's binary as Node needs its variable on the line; a Windows shell cannot set it there.
  const electron = { ...forms, env: { ...forms.env, ELECTRON_RUN_AS_NODE: '1' } };
  assert.match(writeGuardSettings([electron], 'darwin')?.hooks.PreToolUse[0]?.hooks[0]?.command ?? '', /^ELECTRON_RUN_AS_NODE='1' '/);
  assert.equal(writeGuardSettings([electron], 'win32'), null);
  const win = { ...forms, command: 'C:\\Program Files\\Timon\\node.exe', args: ['C:\\Program Files\\Timon\\bin\\permission-mcp.mjs'] };
  assert.equal(writeGuardSettings([win], 'win32')?.hooks.PreToolUse[0]?.hooks[0]?.command,
    '"C:/Program Files/Timon/node.exe" "C:/Program Files/Timon/bin/write-guard-hook.mjs"');
  // No forms server (a launch without Timon's MCP): no guard.
  assert.equal(writeGuardSettings([], 'linux'), null);
});

/** The settings a launch passes inline (`--settings`), parsed: what the CLI reads of hooks and rules. */
async function launchSettings(permission_mode: string, extra: Record<string, unknown> = {}): Promise<{
  hooks?: { PreToolUse?: unknown[] };
  permissions?: { allow?: string[]; deny?: string[] };
}> {
  const spec = await dialect.buildSpawn({
    agentName: 'claude.contract', systemPrompt: 'contract', message: 'ping', resumeSession: null,
    missionId: `mission-claude-settings-${permission_mode}-${Object.keys(extra).join('-')}`,
    cfg: { cwd: scratch.path, permission_mode, mcp_servers: [] }, ...extra,
  } as never, { id: 'claude', cmd: 'claude', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } } as never);
  const at = spec.args.indexOf('--settings');
  return at < 0 ? {} : JSON.parse(spec.args[at + 1]!) as never;
}

test('bypassPermissions installs no write-guard hook; every guarded mode keeps it', async () => {
  assert.equal((await launchSettings('bypassPermissions')).hooks, undefined, 'no HTTP round trip before each command in bypass');
  for (const mode of ['auto', 'acceptEdits', 'default', 'plan']) {
    assert.equal((await launchSettings(mode)).hooks?.PreToolUse?.length, 1, `${mode} keeps the hook`);
  }
});

test('auto pre-allows edits in the project folders, never the shell; other modes add no allow rule', async () => {
  const root = scratch.path.replace(/\/+$/, '');
  const auto = await launchSettings('auto', {
    memoryDir: '/srv/agent-memory',
    tmpDir: '/srv/home/tmp/missions/m-1',
    extraDirs: [{ path: '/srv/notes/', mode: 'write' }, { path: '/srv/library', mode: 'read' }, { path: '/srv/odd(dir)', mode: 'write' }],
  });
  assert.deepEqual(auto.permissions?.allow, [
    `Edit(/${root}/**)`, 'Edit(//srv/agent-memory/**)', 'Edit(//srv/home/tmp/missions/m-1/**)', 'Edit(//srv/notes/**)',
  ]);
  assert.ok(!auto.permissions?.allow?.some((rule) => rule.startsWith('Bash')), 'a Bash rule cannot be bounded to a folder');
  for (const mode of ['acceptEdits', 'default', 'plan', 'bypassPermissions']) {
    assert.equal((await launchSettings(mode)).permissions?.allow, undefined, `${mode} gets no allow rule`);
  }
});

test('the mission\'s temporary folder is part of claude\'s workspace (--add-dir), in every mode', async () => {
  for (const permission_mode of ['auto', 'acceptEdits', 'default', 'plan', 'bypassPermissions']) {
    const spec = await dialect.buildSpawn({
      agentName: 'claude.contract', systemPrompt: '', message: 'ping', resumeSession: null,
      missionId: `mission-claude-tmp-${permission_mode}`,
      cfg: { cwd: scratch.path, permission_mode, mcp_servers: [] }, tmpDir: '/srv/home/tmp/missions/m-2',
    } as never, { id: 'claude', cmd: 'claude', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } } as never);
    const at = spec.args.indexOf('/srv/home/tmp/missions/m-2');
    assert.ok(at > 0 && spec.args[at - 1] === '--add-dir', permission_mode);
  }
});

/** The file a launch passes with `--append-system-prompt-file`, as the CLI reads it. */
async function appendedPrompt(permission_mode: string, extra: Record<string, unknown> = {}): Promise<string> {
  const spec = await dialect.buildSpawn({
    agentName: 'claude.contract', systemPrompt: 'Agent preamble.\n', message: 'ping', resumeSession: null,
    missionId: `mission-claude-prompt-${permission_mode}-${Object.keys(extra).join('-')}`,
    cfg: { cwd: scratch.path, permission_mode, mcp_servers: [] }, ...extra,
  } as never, { id: 'claude', cmd: 'claude', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } } as never);
  const at = spec.args.indexOf('--append-system-prompt-file');
  assert.ok(at >= 0, 'the launch appends a system prompt file');
  return readFileSync(spec.args[at + 1]!, 'utf8');
}

test('the appended system prompt contradicts auto mode\'s reminder to edit files through the shell, in every mode with tools', async () => {
  const auto = await appendedPrompt('auto');
  assert.ok(auto.startsWith('Agent preamble.\n\n'), 'the agent\'s own prompt comes first, untouched');
  assert.ok(auto.includes(FILE_EDIT_GUIDANCE));
  assert.match(auto, /sed, heredocs or short scripts/);
  assert.match(auto, /Read, Edit, Write and MultiEdit/);
  for (const mode of ['acceptEdits', 'default', 'plan', 'bypassPermissions']) {
    assert.ok((await appendedPrompt(mode)).includes(FILE_EDIT_GUIDANCE), `${mode} carries it too`);
  }
  // A mission with no built-in tool has nothing to edit with: its prompt stays the agent's.
  assert.equal(await appendedPrompt('auto', { readOnlyTools: true }), 'Agent preamble.\n');
});

test('the agent knows how to handle unfinished background jobs even when the CLI reports them internally', async () => {
  const text = await appendedPrompt('auto', { resumeSession: 'old-session' });
  assert.match(text, /unfinished_at_resume/);
  assert.match(text, /foreground/);
  assert.match(text, /before retrying/);
});

test('the product\'s deny list reaches claude in every guarded mode, never in bypass', async () => {
  for (const mode of ['auto', 'acceptEdits', 'default', 'plan']) {
    const deny = (await launchSettings(mode)).permissions?.deny ?? [];
    for (const rule of ['Bash(sudo)', 'Bash(sudo *)', 'Bash(rm -rf ~*)', 'Bash(systemctl --user restart timon-orchestrator*)', 'Bash(timon service *)', 'Bash(timon app restart)']) {
      assert.ok(deny.includes(rule), `${mode}: ${rule}`);
    }
  }
  // Whoever picks Bypass takes its risk: no command is blocked (decision of 06/12/2026).
  assert.equal((await launchSettings('bypassPermissions')).permissions?.deny, undefined, 'bypass carries no deny rule');
  assert.deepEqual(commandPolicyDenyRules(undefined), []);
});

test('the sign-in names the launch carries over are the manifest\'s, under the launch\'s own values', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../official-providers/provider-claude/package.json', import.meta.url), 'utf8')) as {
    timon: { provider: { backends: Array<{ id: string; signInKeys?: string[] }> } };
  };
  assert.deepEqual([...CLAUDE_SIGN_IN_ENV], manifest.timon.provider.backends.find((backend) => backend.id === 'claude')?.signInKeys);
  const granted = { ANTHROPIC_API_KEY: 'granted', PRIVATE_TOKEN: 'private', CLAUDE_CODE_OAUTH_TOKEN: 'granted-token' };
  assert.deepEqual(withSignInEnv(undefined, granted), { ANTHROPIC_API_KEY: 'granted', CLAUDE_CODE_OAUTH_TOKEN: 'granted-token' });
  // An account blanks the host's credentials; the token Timon keeps stays its own.
  assert.deepEqual(withSignInEnv({ ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: 'kept' }, granted), { ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: 'kept' });
  assert.equal(withSignInEnv(undefined, { PRIVATE_TOKEN: 'private' }), undefined);
});
