/**
 * Fixture of the tests that pin the answers behind the agent lists
 * (`src/plugins-bundled/agents/agent-list-answers*.test.ts`), byte for byte.
 *
 * The agent list, `GET /api/agents` (with and without `agents:read`), the
 * detail route, `effectiveOrchestration`, the `reports_to` subtrees, the
 * skills each agent holds, the provider overview's agent counts and
 * `GET /api/agents/active` are hashed (SHA-256 of their JSON) on fixed,
 * fictitious data: 10, 100 and 300 agents in a flat, a star and a chain
 * shape. The hashes were recorded before these reads were made cheaper: any
 * change in an answer (an agent, its order, a field) changes a hash.
 * Isolated TIMON_HOME, witness server on 127.0.0.1:0. Two test files share
 * it because 300 agents alone take half a file's time budget on Windows.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { postTestAccount } from './accounts.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-agent-answers-'));
process.env.TIMON_HOME = HOME;
await import('./paid-license.js');
await import('./claude-provider.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../../src/plugins-bundled/http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../../src/plugins-bundled/users/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('../../src/plugins-bundled/agents/routes.js');
const { dbApi, db } = await import('../../src/db.js');
const { SESSION_COOKIE } = await import('../../src/users/session.js');
const { listAgents } = await import('../../src/agent.js');
const { effectiveOrchestration } = await import('../../src/delegation-guard.js');
const { resolveOrchestrates } = await import('../../src/agent-orchestration.js');
const { mainAgentName, MAIN_AGENT_KEY } = await import('../../src/main-agent.js');
const { putSkillAttachment } = await import('../../src/skill-attachments.js');
const { providersOverview } = await import('../../src/plugins-bundled/backends/provider-overview.js');
const { AGENTS_DIR, agentDir } = await import('../../src/paths.js');

const TOKEN = 'witness-daemon-token';
const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgentRoutes(app);
const server = app.listen(0, '127.0.0.1');
// The fixtures are written synchronously and block the loop for seconds on Windows: without this, the
// server's idle timer and fetch's reuse of the kept-alive socket fire together ("fetch failed").
server.keepAliveTimeout = 0;
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

function sessionCookie(res: Response): string {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  throw new Error('no session cookie');
}

async function get(path: string, who: { cookie?: string } = {}): Promise<unknown> {
  const headers: Record<string, string> = who.cookie
    ? { cookie: `${SESSION_COOKIE}=${encodeURIComponent(who.cookie)}` }
    : { authorization: `Bearer ${TOKEN}` };
  const res = await fetch(`${base}${path}`, { headers }).catch((err: Error) => {
    throw new Error(`${path}: ${String(err.cause ?? err)}`);
  });
  assert.equal(res.status, 200, `${path} answered ${res.status}`);
  return res.json();
}

const setup = await fetch(`${base}/api/auth/setup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: 'admin-secret' }),
});
assert.equal(setup.status, 201);
// Alex holds no permission: the list carries identity only, and the activity
// strip shows Alex's own missions.
const alex = await postTestAccount(dbApi, { email: 'alex@example.com', name: 'Alex', password: 'alex-secret' });
assert.equal(alex.status, 201);
const alexId = (alex.json as { user: { id: string } }).user.id;
const alexLogin = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'alex@example.com', password: 'alex-secret' }),
});
const alexCookie = sessionCookie(alexLogin);

/** SHA-256 of the JSON, with the temporary home written out of it. */
function hash(value: unknown): string {
  const json = JSON.stringify(value)
    .replaceAll(JSON.stringify(HOME).slice(1, -1), '<home>')
    .replaceAll(HOME, '<home>');
  return createHash('sha256').update(json).digest('hex');
}

/*
 * The list follows the order of the agents folder, which the file system sets
 * (sorted on NTFS, not on ext4). The hashes are taken in name order so they
 * hold on every system, and the order itself is checked live in
 * `listAnswers`. Same for a `reports_to` subtree, walked in list order.
 */
type Named = { name: string };
type Effective = { orchestrates: string[] | '*'; source: string };
const byName = <T extends Named>(list: readonly T[]): T[] => [...list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
const sortedList = (list: string[] | '*'): string[] | '*' => (Array.isArray(list) ? [...list].sort() : list);
const canonicalEffective = (e: Effective | null | undefined) =>
  e && e.source === 'reports_to' ? { ...e, orchestrates: sortedList(e.orchestrates) } : e;
const canonicalAgent = (a: Record<string, unknown>) => (a.orchestrates_source === 'reports_to'
  ? { ...a, effective_orchestrates: sortedList(a.effective_orchestrates as string[] | '*') }
  : a);

/** The agents below `root` through `reports_to`, breadth first in list order: the walk the list promises. */
function walkBelow(root: string, roster: readonly { name: string; reports_to?: string }[]): string[] {
  const key = (s: string) => s.toLowerCase();
  const seen = new Set([key(root)]);
  const out: string[] = [];
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    for (const a of roster) {
      if (!a.reports_to || key(a.reports_to) !== key(queue[i]!) || seen.has(key(a.name))) continue;
      seen.add(key(a.name));
      out.push(a.name);
      queue.push(a.name);
    }
  }
  return out;
}

type Shape = 'flat' | 'star' | 'chain';
const FIRST_NAMES = ['Alex', 'sable', 'cannelle', 'Indigo', 'mousse', 'prune'] as const;
const BACKENDS = ['claude', undefined, '', 'claude', 'absent-backend'] as const;

function nameOf(i: number, shape: Shape): string {
  if (shape === 'chain' && i === 0) return '_main';
  return `${FIRST_NAMES[i % FIRST_NAMES.length]}.${i}`;
}

/** Replaces the agents folder and the agent-scope skills with `n` fictitious agents. */
function seedAgents(n: number, shape: Shape): string[] {
  rmSync(AGENTS_DIR, { recursive: true, force: true });
  mkdirSync(AGENTS_DIR, { recursive: true });
  db.prepare('DELETE FROM skill_attachments').run();
  dbApi.setSetting(MAIN_AGENT_KEY, '');
  const names = Array.from({ length: n }, (_, i) => nameOf(i, shape));
  db.exec('BEGIN');
  for (const [i, name] of names.entries()) {
    const cfg: Record<string, unknown> = {
      display_name: i % 3 === 0 ? `Agent ${i}` : undefined,
      backend: BACKENDS[i % BACKENDS.length],
      model: i % 4 === 0 ? 'model-a' : undefined,
      cwd: i % 5 === 0 ? `/work/projects/projet-${i % 3}` : undefined,
      project: i % 7 === 0 ? 'mousse' : undefined,
      team: i % 6 === 0 ? 'team-indigo' : undefined,
      emoji: i % 2 ? '⭐' : undefined,
      color: i % 3 === 1 ? '#336699' : undefined,
      role: i === 0 && shape !== 'flat' ? 'orchestrator' : i % 9 === 4 ? 'coder' : undefined,
      orchestrator: i % 17 === 3 ? true : undefined,
      ephemeral: i % 11 === 5 ? true : undefined,
      permission_mode: i % 8 === 2 ? 'auto' : undefined,
      allowed_tools: i % 10 === 1 ? ['Read'] : undefined,
      mcp_servers: i % 12 === 7 ? ['vault'] : undefined,
    };
    if (shape === 'star' && i > 0) cfg.reports_to = i % 4 === 1 ? names[0]!.toUpperCase() : names[0];
    if (shape === 'chain' && i > 0) cfg.reports_to = names[i - 1];
    // Explicit lists, with a name in another case and one that does not exist.
    if (i % 13 === 6) cfg.orchestrates = [names[(i + 1) % n]!.toLowerCase(), 'nobody',names[(i + 2) % n]!];
    if (i % 29 === 14) cfg.orchestrates = '*';
    mkdirSync(agentDir(name));
    if (i % 23 !== 22) writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(cfg));
    if (i % 2 === 0) writeFileSync(join(agentDir(name), 'system-prompt.md'), `Prompt of ${name}\n`);
    for (const [j, skill] of ['zeta', 'alpha', 'mu'].entries()) {
      if ((i + j) % 3 === 0) continue;
      putSkillAttachment({ skill, scope: 'agent', target: name, mode: j === 1 ? 'import' : 'include', exclude: (i + j) % 5 === 0 });
    }
  }
  db.exec('COMMIT');
  // Not agents: a hidden folder, a stray file.
  mkdirSync(join(AGENTS_DIR, '.stfolder'));
  writeFileSync(join(AGENTS_DIR, 'notes.txt'), 'x');
  putSkillAttachment({ skill: 'alpha', scope: 'project', target: names[0]!, mode: 'include', exclude: false });
  if (shape === 'flat') dbApi.setSetting(MAIN_AGENT_KEY, names[Math.min(1, n - 1)]!);
  return names;
}

const SHAPES: Shape[] = ['flat', 'star', 'chain'];

/** One hash per answer, for `n` agents in every shape. */
export async function listAnswers(n: number): Promise<Record<string, string>> {
  const actual: Record<string, string> = {};
  for (const shape of SHAPES) {
    const names = seedAgents(n, shape);
    const key = `${shape}-${n}`;
    const roster = listAgents();
    const order = roster.map((a) => a.name);
    // The order: the folder's, hidden folders and stray files left out.
    assert.deepEqual(order, readdirSync(AGENTS_DIR).filter((e) => names.includes(e)));
    actual[`${key} listAgents`] = hash(byName(roster));
    const main = mainAgentName();
    actual[`${key} main`] = hash(main);
    for (const [label, who] of [['GET /api/agents', {}], ['GET /api/agents without agents:read', { cookie: alexCookie }]] as const) {
      const body = await get('/api/agents', who) as { agents: (Named & Record<string, unknown>)[]; main_seat: unknown };
      assert.deepEqual(body.agents.map((a) => a.name), order);
      actual[`${key} ${label}`] = hash({ ...body, agents: byName(body.agents).map(canonicalAgent) });
    }
    const effective = effectiveOrchestration();
    assert.deepEqual([...effective.keys()], order);
    actual[`${key} effectiveOrchestration`] = hash(byName([...effective].map(([name, e]) => ({ name, e: canonicalEffective(e) }))));
    const subtrees = names.map((name) => resolveOrchestrates(name, roster, main));
    for (const [i, e] of subtrees.entries()) {
      if (e?.source === 'reports_to') assert.deepEqual(e.orchestrates, walkBelow(names[i]!, roster), names[i]);
      assert.deepEqual(e, effective.get(names[i]!), names[i]);
    }
    actual[`${key} subtrees`] = hash(subtrees.map(canonicalEffective));
    const details: unknown[] = [];
    for (const name of [names[0]!, names[1]!, names[n - 1]!]) {
      details.push(canonicalAgent(await get(`/api/agents/${encodeURIComponent(name)}`) as Record<string, unknown>));
    }
    actual[`${key} GET /api/agents/:name`] = hash(details);
    const overview = providersOverview({ plugins: [], acpAgents: [], viewer: { id: 'admin', isSuperadmin: true } });
    // The provider list itself depends on the platform (setup cards differ on
    // Windows, macOS and Linux): only the providers that hold agents are pinned.
    const counts = overview.providers
      .filter((p) => Number(p.agentCount) > 0)
      .map((p) => [p.id, p.agentCount])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    assert.ok(counts.length > 0, 'some provider counts agents');
    actual[`${key} provider agent counts`] = hash(counts);
  }
  return actual;
}

/**
 * `/api/agents/active` on fixed missions. Times are written relative to the
 * moment of the request and read back the same way, so the hash does not
 * depend on the clock.
 */
function seedMissions(agents: number, missions: number, mixed: boolean): number {
  const names = seedAgents(agents, 'flat');
  db.prepare('DELETE FROM agent_messages').run();
  db.prepare('DELETE FROM missions').run();
  // An agent removed since its mission ran: the strip still shows the mission.
  rmSync(agentDir(names[0]!), { recursive: true, force: true });
  const now = Date.now();
  const put = db.prepare(
    `INSERT INTO missions (id, agent_name, mission, started_at, status, ended_at, interrupted_reason, task_id, source_channel, owner_user_id)
     VALUES (?, ?, 'x', ?, ?, ?, ?, ?, ?, ?)`,
  );
  const msg = db.prepare(
    `INSERT INTO agent_messages (id, from_mission, from_agent, to_agent, to_mission, payload, created_at) VALUES (?, ?, 'cannelle.2', ?, ?, 'ok', ?)`,
  );
  for (let i = 0; i < missions; i++) {
    const id = `m-${i}`;
    const name = names[i % agents]!;
    const running = mixed && i % 3 === 0;
    const autonomous = mixed && i % 5 === 1;
    // Ended 1 s to 25 min ago, far from the 2 min and 30 min edges.
    const endedAgo = autonomous ? (i % 2 ? 60_000 : 25 * 60_000) : 1_000 + i * 2_000;
    put.run(
      id, name, now - 200_000_000 - i * 1_000,
      running ? 'running' : i % 4 === 0 ? 'interrupted' : 'completed',
      running ? null : endedAgo > 29 * 60_000 ? now - 3 * 60 * 60_000 : now - endedAgo,
      i % 9 === 1 ? 'crash' : null,
      autonomous ? `task-${i}` : null,
      autonomous ? 'kanban' : null,
      i % 7 === 0 ? alexId : null,
    );
    if (i % 11 === 0) msg.run(`msg-${i}`, id, name, id, now);
  }
  return now;
}

/** Times out of the answer, relative to when the missions were written. */
function relative(answer: unknown, t0: number): Record<string, unknown>[] {
  const body = answer as { agents: Record<string, unknown>[]; computed_at: number };
  assert.ok(body.computed_at >= t0);
  return body.agents.map((a) => ({ ...a, at: (a.at as number) - t0, started_at: (a.started_at as number) - t0 }));
}

/** One hash per `/api/agents/active` answer, for the operator and for Alex. */
export async function activeAnswers(): Promise<Record<string, string>> {
  const actual: Record<string, string> = {};
  for (const [label, agents, missions, mixed] of [
    ['20 agents, 500 missions', 20, 500, false],
    ['20 agents, 500 missions, mixed', 20, 500, true],
    ['100 agents, 100 missions', 100, 100, false],
    ['13 agents, 180 missions, mixed', 13, 180, true],
  ] as const) {
    const t0 = seedMissions(agents, missions, mixed);
    const operator = relative(await get('/api/agents/active'), t0);
    const own = relative(await get('/api/agents/active', { cookie: alexCookie }), t0);
    // Not an empty answer pinned by accident: every agent shows, Alex sees Alex's own.
    assert.equal(operator.length, agents);
    assert.ok(own.length > 0 && own.length <= agents);
    // A running mission outranks a finished one: with some, every agent shows as idle.
    assert.deepEqual(new Set(operator.map((a) => a.state)), new Set([mixed ? 'idle' : 'done']));
    actual[`${label} operator`] = hash(operator);
    actual[`${label} alex`] = hash(own);
  }
  return actual;
}
