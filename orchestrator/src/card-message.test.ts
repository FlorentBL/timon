/**
 * The `message` of every tool that shows a card (`CARD_TOOLS`, `chat-post.ts`).
 *
 * A blocking card returns only once the user answered: text the agent writes
 * after the call arrives after the click, and text written before it may land
 * in its reasoning. So each card tool takes a `message`, which the daemon posts
 * as a normal agent message right before the card.
 *
 * What is locked here, end to end — the MCP catalog's tool, the real route,
 * the card: the field is listed on every card tool and on those only; it rides
 * on the tool's call; it is posted once, right before the card, marked with
 * the tool; a call without it posts nothing; a refused call posts nothing.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { BusEvent } from './bus.js';
import type { PluginPublic } from './plugins/public.js';
import type { RequestAuth } from './users/identity.js';

const { dbApi } = await import('./db.js');
const { bus } = await import('./bus.js');
const { agentConfig, agentDir } = await import('./paths.js');
const { CARD_TOOLS, MAX_CHAT_POST_CHARS } = await import('./chat-post.js');
const { loadMcpCatalog } = await import('./remote-mcp/catalog.js');
const { registerLayoutProposalRoutes } = await import('./plugins-bundled/settings/layout-proposals.js');
const { registerNavRoutes } = await import('./plugins-bundled/settings/nav-routes.js');
const { registerNavigateRoutes } = await import('./plugins-bundled/settings/navigate-routes.js');
const { registerWidgetRoutes } = await import('./plugins-bundled/settings/widget-routes.js');
const { registerIslandRoutes } = await import('./plugins-bundled/settings/island-routes.js');
const { registerComputerRoutes } = await import('./plugins-bundled/computer-use/routes.js');
const { registerProposalRoute } = await import('./plugins-bundled/terminal-web/proposals.js');
const { registerRoutes: registerSecretRoutes } = await import('./plugins-bundled/secrets-vault/routes.js');
const { registerRoutes: registerUiDocumentRoutes } = await import('./plugins-bundled/ui-documents/routes.js');
const { registerRoutes: registerWorkflowRoutes } = await import('./plugins-bundled/workflows/routes.js');
const { registerRoutes: registerTriggerRoutes } = await import('./plugins-bundled/triggers/routes.js');
const { registerKanbanProposalRoutes } = await import('./plugins-bundled/kanban/kanban-proposal-routes.js');

type CardTool = (typeof CARD_TOOLS)[number];

const owner = createTestAccount(dbApi, { email: 'card-owner@example.com', name: 'owner', passwordHash: 'x', isSuperadmin: true });

// The screen's plugins: two widgets and an island content type.
const plugin = (id: string, kind: string, slot: string) =>
  ({ id, state: 'active', kind: [kind], source: 'bundled', route: null, slots: [slot] }) as unknown as PluginPublic;
const PLUGINS: PluginPublic[] = [
  plugin('@timon/git', 'widget', 'chat.right.widget'),
  plugin('@timon/missions', 'widget', 'chat.left.widget'),
  plugin('@timon/terminal-web', 'behavior', 'island.content'),
];

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use((req, _res, next) => {
  const missionId = req.header('x-test-mission');
  const session = req.header('x-test-session');
  let auth: RequestAuth | undefined;
  if (missionId) auth = { kind: 'api-token', user: owner, isSuperadmin: true, permissions: [], missionId };
  else if (session) auth = { kind: 'session', user: owner, isSuperadmin: true };
  if (auth) req.auth = auth;
  next();
});
registerLayoutProposalRoutes(app, { deliver: () => {} });
registerNavRoutes(app);
registerNavigateRoutes(app, { plugins: () => PLUGINS });
registerWidgetRoutes(app, { plugins: () => PLUGINS });
registerIslandRoutes(app, { plugins: () => PLUGINS });
registerComputerRoutes(app, { call: async () => ({}) });
registerProposalRoute(app, { waitMs: () => 1, permissionModel: () => 'mcp-bridge', deliverLate: () => {} });
registerSecretRoutes(app);
registerUiDocumentRoutes(app, { waitMs: () => 1 });
registerWorkflowRoutes(app);
registerTriggerRoutes(app, { listensOnLoopback: () => true });
registerKanbanProposalRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

/* ── What each card needs ──────────────────────────────────────────────── */

// The screen as the owner's browser published it: widgets and island types.
async function publish(path: string, body: unknown): Promise<void> {
  const r = await fetch(`${base}${path}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-session': '1' }, body: JSON.stringify(body),
  });
  assert.equal(r.status, 200, `${path}: ${await r.text()}`);
}
await publish('/api/widgets/snapshot', {
  catalog: [
    { id: 'plugin:@timon/git:Git', title: 'Git', pluginId: '@timon/git', slots: ['chat.right.widget'] },
    { id: 'plugin:@timon/missions:Missions', title: 'Missions', pluginId: '@timon/missions', slots: ['chat.left.widget'] },
  ],
  defaults: { '/chat': [{ id: 'plugin:@timon/missions:Missions', zone: 'chat.left.widget', rank: 0 }] },
  view: { path: '/chat', zones: [{ id: 'chat.left.widget', slot: 'chat.left.widget' }] },
});
await publish('/api/islands/snapshot', {
  types: [{
    type: '@timon/terminal-web:session',
    title: 'Terminal',
    params: { sessionId: { type: 'string', required: true, maxLength: 64 }, scope: { type: 'string', nullable: true, maxLength: 128 } },
    volatileParams: ['sessionId'],
    singletonBy: 'sessionId',
  }],
});

// The calling agent (its backend decides its permission level), and the one whose computer use is proposed.
for (const [name, config] of [['card.agent', { backend: 'claude' }], ['card-target', { backend: 'claude', computer_use: false, computer_use_apps: [] }]] as const) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify(config));
}

// The workflow a change is proposed for.
const WORKFLOW_DRAFT = {
  schemaVersion: 1 as const,
  nodes: [
    { id: 'manual', type: 'trigger.manual', config: {} },
    { id: 'out', type: 'output', config: { template: 'old' } },
  ],
  edges: [{ id: 'e', from: 'manual', fromPort: 'out', to: 'out', toPort: 'in' }],
  variables: [],
  settings: { maxParallel: 3, onError: 'fail' as const, overlap: 'skip' as const },
};
const workflowId = randomUUID();
dbApi.insertWorkflow({
  id: workflowId, slug: `wf-${workflowId.slice(0, 8)}`, name: 'Draft', description: null, project: null,
  owner_user_id: owner.id, draft: JSON.stringify(WORKFLOW_DRAFT), published_version: null, enabled: 1,
  created_at: Date.now(), updated_at: Date.now(), agent_name: null,
});

// The project folder a proposed script runs in.
const projectDir = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-card-message-'))), 'growth');
mkdirSync(projectDir, { recursive: true });
dbApi.upsertProject('card-growth', { cwd: projectDir });

/** Each tool, called with arguments that open a card, and how its card shows. */
const CASES: Record<CardTool, { args: Record<string, unknown>; isCard: (ev: BusEvent) => boolean }> = {
  terminal_propose: { args: { command: 'sudo systemctl restart nginx', note: 'needs root' }, isCard: eventOf('command_request') },
  ui_render: { args: { title: 'The plan', html: '<p>plan</p>' }, isCard: eventOf('ui_document') },
  secret_request: { args: { name: 'DEPLOY_TOKEN', reason: 'to deploy', lifetime: 'mission' }, isCard: eventOf('secret_request') },
  computer_use_propose: { args: { agent: 'card-target', addApps: ['Discord'] }, isCard: eventOf('layout_proposal') },
  widgets_propose: { args: { zones: { 'chat.right.widget': ['plugin:@timon/git:Git'] } }, isCard: eventOf('layout_proposal') },
  islands_propose: {
    args: { layout: { root: { dir: 'row', children: [{ tabs: [{ type: 'host:route' }] }, { tabs: [{ type: '@timon/terminal-web:session', params: { sessionId: 's1', scope: null } }] }], ratios: [2, 1] } } },
    isCard: eventOf('layout_proposal'),
  },
  nav_propose: { args: { hidden: ['/kanban'] }, isCard: eventOf('layout_proposal') },
  ui_navigate: { args: { path: '/settings', params: { section: 'agents' } }, isCard: eventOf('layout_proposal') },
  workflow_propose: {
    args: { workflow_id: workflowId, definition: WORKFLOW_DRAFT, rationale: 'same draft, reviewed' },
    // Shown in the workflow's own panel, from the bus.
    isCard: (ev) => ev.kind === 'workflow_proposal',
  },
  trigger_create: {
    args: {
      source: 'schedule', name: 'nightly script', config: { cron: '*/5 7-22 * * *' },
      actions: [{ type: 'script', command: process.execPath, args: ['-e', '1'], cwd: projectDir }],
    },
    isCard: eventOf('layout_proposal'),
  },
  kanban_pipeline_propose: {
    args: {
      name: 'Card flow',
      steps: [
        { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
        {
          id: 'merge', kind: 'merge', role: 'merge', terminal: true,
          output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
        },
      ],
      rationale: 'code then merge, no review',
    },
    isCard: eventOf('layout_proposal'),
  },
  kanban_step_propose: {
    args: { template: { name: 'Card audit', executor: 'agent', kind: 'code', instructions: 'Look for secrets.' }, rationale: 'a security pass' },
    isCard: eventOf('layout_proposal'),
  },
};

function eventOf(type: string): (ev: BusEvent) => boolean {
  return (ev) => ev.kind === 'event' && ev.type === type;
}

const REPORT = '## Why\n\n| step | effect |\n|---|---|\n| restart | reloads the config |';

function mission(): string {
  const id = randomUUID();
  dbApi.createMission(id, 'card.agent', 'show the user a card', undefined, owner.id);
  return id;
}

/** Calls the tool as the agent of `missionId` would, through the MCP catalog, and records what its mission heard. */
async function callTool(tool: CardTool, missionId: string, args: Record<string, unknown>) {
  const { httpCaller, runTool } = await loadMcpCatalog();
  const heard: BusEvent[] = [];
  const listen = (ev: BusEvent) => { heard.push(ev); };
  bus.on(`mission:${missionId}`, listen);
  try {
    const call = httpCaller(base, { 'x-test-mission': missionId });
    const result = await runTool(tool, args, { call, env: { missionId, agent: 'card.agent' }, hostFiles: true })
      .then((value) => ({ ok: true as const, value }), (err: unknown) => ({ ok: false as const, error: String(err) }));
    return { result, heard };
  } finally {
    bus.off(`mission:${missionId}`, listen);
  }
}

function posted(heard: BusEvent[]): Array<Extract<BusEvent, { kind: 'event' }>> {
  return heard.filter((ev): ev is Extract<BusEvent, { kind: 'event' }> => ev.kind === 'event' && ev.type === 'assistant');
}

function textOf(ev: Extract<BusEvent, { kind: 'event' }>): string {
  const content = (ev.payload as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [];
  return content.filter((b) => b.type === 'text').map((b) => b.text).join('');
}

/* ── The catalog ───────────────────────────────────────────────────────── */

type Property = { type?: string; maxLength?: number; description?: string };

function propertiesOf(tool: { inputSchema: unknown }): Record<string, Property | undefined> {
  return ((tool.inputSchema as { properties?: Record<string, Property> } | undefined)?.properties) ?? {};
}

test('the catalog lists `message` on every card tool, and on no other tool', async () => {
  const { TOOLS, CARD_TOOLS: catalogCards } = await loadMcpCatalog();
  assert.deepEqual([...catalogCards].sort(), [...CARD_TOOLS].sort(), 'the catalog and the daemon name the same card tools');
  for (const name of CARD_TOOLS) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool, `${name} is listed`);
    const property = propertiesOf(tool).message;
    assert.equal(property?.type, 'string', name);
    assert.equal(property?.maxLength, MAX_CHAT_POST_CHARS, name);
    assert.match(property?.description ?? '', /ABOVE the card/, name);
  }
  // A form and a chat message carry their own field; nothing else grows one by accident.
  for (const tool of TOOLS) {
    if (CARD_TOOLS.includes(tool.name as CardTool)) continue;
    const description = propertiesOf(tool).message?.description ?? '';
    assert.doesNotMatch(description, /ABOVE the card/, tool.name);
  }
});

test('the message rides on the card tool\'s call, and only when given', async () => {
  const { runTool } = await loadMcpCatalog();
  for (const name of CARD_TOOLS) {
    const sent: Array<{ method: string; body?: unknown }> = [];
    const call = async (method: string, _path: string, body?: unknown) => { sent.push({ method, body }); return { id: 'x', status: 'pending' }; };
    const ctx = { call, env: { missionId: 'm-1' }, hostFiles: true };
    await runTool(name, { ...CASES[name].args, message: REPORT }, ctx);
    const posts = sent.filter((s) => s.method === 'POST');
    assert.equal(posts.length, 1, `${name}: one POST`);
    assert.equal((posts[0]!.body as Record<string, unknown>).message, REPORT, name);
    sent.length = 0;
    await runTool(name, CASES[name].args, ctx);
    assert.ok(!('message' in (sent.find((s) => s.method === 'POST')!.body as Record<string, unknown>)), `${name}: no message, no field`);
  }
});

/* ── The daemon ────────────────────────────────────────────────────────── */

for (const name of CARD_TOOLS) {
  test(`${name}: the message is posted once, right before the card`, async () => {
    const id = mission();
    const { result, heard } = await callTool(name, id, { ...CASES[name].args, message: REPORT });
    assert.ok(result.ok, `${name}: ${'error' in result ? result.error : ''}`);
    const messages = posted(heard);
    assert.equal(messages.length, 1, `${name}: one message`);
    assert.equal(textOf(messages[0]!), REPORT);
    assert.equal((messages[0]!.payload as { timon_posted?: string }).timon_posted, name);
    const at = heard.indexOf(messages[0]!);
    const card = heard.findIndex(CASES[name].isCard);
    assert.ok(card >= 0, `${name}: a card opened (${heard.map((ev) => ev.kind === 'event' ? ev.type : ev.kind).join(', ')})`);
    assert.equal(card, at + 1, `${name}: the message comes right before the card`);
    // Stored in the same order, so a reload reads message then card.
    const rows = dbApi.listEvents(id);
    const row = rows.findIndex((e) => e.type === 'assistant');
    assert.equal(rows[row]!.id, messages[0]!.id);
    const cardEvent = heard[card]!;
    if (cardEvent.kind === 'event') assert.equal(rows[row + 1]?.type, cardEvent.type);
  });
}

test('a card tool called without a message posts none', async () => {
  for (const name of CARD_TOOLS) {
    const id = mission();
    const { result, heard } = await callTool(name, id, { ...CASES[name].args, message: '  ' });
    assert.ok(result.ok, `${name}: ${'error' in result ? result.error : ''}`);
    assert.ok(heard.some(CASES[name].isCard), `${name}: the card still opens`);
    assert.equal(posted(heard).length, 0, `${name}: a blank message is no message`);
  }
});

test('a refused call posts nothing: a wrong message, or a card that does not open', async () => {
  for (const name of CARD_TOOLS) {
    for (const message of [7, 'x'.repeat(MAX_CHAT_POST_CHARS + 1)]) {
      const id = mission();
      const { result, heard } = await callTool(name, id, { ...CASES[name].args, message });
      assert.ok(!result.ok, `${name}: a wrong message is refused`);
      assert.match(result.ok ? '' : result.error, /message/, name);
      assert.equal(heard.length, 0, `${name}: no message, no card`);
    }
  }
  const id = mission();
  const { result, heard } = await callTool('nav_propose', id, { hidden: ['//evil.example'], message: REPORT });
  assert.ok(!result.ok);
  assert.equal(heard.length, 0, 'an invalid proposal posts its message nowhere');
});

test('a secret already asked for posts its message once', async () => {
  const id = mission();
  const first = await callTool('secret_request', id, { ...CASES.secret_request.args, message: REPORT });
  const again = await callTool('secret_request', id, { ...CASES.secret_request.args, message: REPORT });
  assert.ok(first.result.ok && again.result.ok);
  assert.equal(posted(first.heard).length, 1);
  assert.equal(again.heard.length, 0, 'the pending card is reused: neither a second card nor a second message');
});
