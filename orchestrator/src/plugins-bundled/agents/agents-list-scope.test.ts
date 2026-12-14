/**
 * `GET /api/agents` once the TIMs view lists project agents too.
 *
 * The view used to drop them on the client; it now shows them, so what this
 * list hands to whom is what the view shows. Nothing widens: the core has no
 * per-account project visibility (every account reads the project list), so
 * the guards that hold are the ones the list already had — an anonymous caller
 * is refused, an account without `agents:read` gets the identity projection
 * (a project agent's working directory, tools and MCP servers stay behind the
 * permission), and a mission of a teamed bot sees its team, its pilot and its
 * `reports_to`, never the agents of a project. Isolated TIMON_HOME, witness on
 * 127.0.0.1:0.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-agents-list-scope-'));
process.env.TIMON_HOME = HOME;
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { hashApiToken, issueMissionApiToken } = await import('../../users/api-tokens.js');
const { SESSION_COOKIE } = await import('../../users/session.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: false }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgentRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

type Listed = { name: string; project?: string | null; cwd?: string; tools?: unknown; mcp_servers?: unknown };

function sessionCookie(res: Response): string | undefined {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return undefined;
}

async function list(opts: { cookie?: string; bearer?: string } = {}): Promise<{ status: number; agents: Listed[] }> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}/api/agents`, { headers });
  const json = (await res.json().catch(() => null)) as { agents?: Listed[] } | null;
  return { status: res.status, agents: json?.agents ?? [] };
}

const setup = await fetch(`${base}/api/auth/setup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: 'admin-secret' }),
});
assert.equal(setup.status, 201);

async function account(email: string, permissions: string[]): Promise<{ id: string; cookie: string }> {
  const created = await postTestAccount(dbApi, { email, name: email, password: 'pass-secret' });
  assert.equal(created.status, 201);
  const id = (created.json as { user: { id: string } }).user.id;
  grantTestPermissions(dbApi, id, permissions);
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'pass-secret' }),
  });
  const cookie = sessionCookie(res);
  assert.ok(cookie);
  return { id, cookie };
}

const viewer = await account('viewer@example.com', []);
const reader = await account('reader@example.com', ['agents:read']);

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}

const cwd = mkdtempSync(join(tmpdir(), 'timon-agents-list-scope-cwd-'));
dbApi.upsertProject('scope-proj', { cwd });
const team = dbApi.createTeam(`tm-${randomUUID()}`, 'Front desk');
seedAgent('scope.coder', { project: 'scope-proj', cwd, role: 'coder', tools: ['Read'], mcp_servers: ['witness'] });
seedAgent('desk-a', { team: team.id });
seedAgent('desk-b', { team: team.id });
seedAgent('loner', {});

function missionToken(agent: string, ownerId: string): string {
  const missionId = randomUUID();
  dbApi.createMission(missionId, agent, 'work', undefined, ownerId);
  const raw = issueMissionApiToken(missionId);
  assert.ok(dbApi.getLiveApiToken(hashApiToken(raw)));
  return raw;
}

test('an anonymous caller is refused once an account exists, even on loopback', async () => {
  const r = await list();
  assert.equal(r.status, 401);
  assert.deepEqual(r.agents, []);
});

test('an account without agents:read lists project agents by identity only', async () => {
  const r = await list({ cookie: viewer.cookie });
  assert.equal(r.status, 200);
  const coder = r.agents.find((a) => a.name === 'scope.coder');
  assert.ok(coder, 'the project agent is listed');
  assert.equal(coder.project, 'scope-proj');
  assert.equal(coder.cwd, undefined, 'no working directory without agents:read');
  assert.equal(coder.tools, undefined);
  assert.equal(coder.mcp_servers, undefined);
});

test('agents:read still reads the project agent in full', async () => {
  const r = await list({ cookie: reader.cookie });
  assert.equal(r.status, 200);
  assert.equal(r.agents.find((a) => a.name === 'scope.coder')?.cwd, cwd);
});

test('a teamed bot in mission does not get the agents of a project it cannot reach', async () => {
  const r = await list({ bearer: missionToken('desk-a', reader.id) });
  assert.equal(r.status, 200);
  const names = r.agents.map((a) => a.name).sort();
  assert.deepEqual(names, ['desk-a', 'desk-b']);
  assert.equal(r.agents.some((a) => a.project), false, 'no project agent leaks to a teamed mission');
});
