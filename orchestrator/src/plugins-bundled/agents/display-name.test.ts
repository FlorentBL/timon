/**
 * An agent's display name through the agent routes: written by the config
 * PATCH (and the full upsert) for whoever holds `agents:manage`, never by an
 * anonymous caller or a read-only account; read back in the agent sheet, the
 * listing and its identity projection. The identifier never changes with it.
 * Isolated TIMON_HOME, witness on 127.0.0.1:0.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-agents-display-name-'));
process.env.TIMON_HOME = HOME;
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { agentConfig, agentDir } = await import('../../paths.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { buildPromptSegments, loadConfig } = await import('../../agent.js');
const { getBackend } = await import('../../backends/index.js');

const TOKEN = 'witness-daemon-token';

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgentRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

function sessionCookie(res: Response): string | undefined {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return undefined;
}

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string } = {},
): Promise<{ status: number; json: unknown; res: Response }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, res };
}

async function login(email: string, password: string, name: string, permissions: string[]): Promise<string> {
  const created = await postTestAccount(dbApi, { email, name, password });
  assert.equal(created.status, 201);
  const userId = (created.json as { user: { id: string } }).user.id;
  grantTestPermissions(dbApi, userId, permissions);
  const res = await call('POST', '/api/auth/login', { body: { email, password } });
  const cookie = sessionCookie(res.res);
  assert.ok(cookie);
  return cookie;
}

const setup = await call('POST', '/api/auth/setup', {
  body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' },
});
assert.equal(setup.status, 201);
const manager = await login('manager@example.com', 'manager-secret', 'Manager', ['agents:manage', 'agents:read']);
const reader = await login('reader@example.com', 'reader-secret', 'Reader', ['agents:read']);
/** No agent permission at all: the listing answers its identity projection. */
const visitor = await login('visitor@example.com', 'visitor-secret', 'Visitor', []);

const cwd = mkdtempSync(join(tmpdir(), 'timon-display-name-cwd-'));
dbApi.upsertProject('display-witness', { cwd });
const AGENT = 'display.target';
const created = await call('POST', '/api/agents', { bearer: TOKEN, body: { name: AGENT, system_prompt: 'witness', config: { cwd } } });
assert.equal(created.status, 200);

const SHOWN = 'Ada Lovelace, the Builder 🚀';
type Row = { name: string; display_name?: unknown; cwd?: unknown };
const stored = (): unknown => (JSON.parse(readFileSync(agentConfig(AGENT), 'utf8')) as { display_name?: unknown }).display_name;
const sheet = async (): Promise<Row> => (await call('GET', `/api/agents/${AGENT}`, { cookie: manager })).json as Row;
const listed = async (cookie: string): Promise<Row | undefined> => {
  const r = await call('GET', '/api/agents', { cookie });
  return (r.json as { agents: Row[] }).agents.find((a) => a.name === AGENT);
};

test('a fresh agent has no display name', async () => {
  assert.equal((await sheet()).display_name, null);
  assert.equal((await listed(manager))?.display_name, null);
  assert.equal(stored(), undefined);
});

test('an anonymous caller is refused and nothing is written', async () => {
  const r = await call('PATCH', `/api/agents/${AGENT}/config`, { body: { display_name: SHOWN } });
  assert.equal(r.status, 401);
  assert.equal(stored(), undefined);
});

test('an account without agents:manage gets a 403 and nothing is written', async () => {
  const r = await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: reader, body: { display_name: SHOWN } });
  assert.equal(r.status, 403);
  const rewrite = await call('POST', '/api/agents', { cookie: reader, body: { name: AGENT, system_prompt: 'x', config: { cwd, display_name: SHOWN } } });
  assert.equal(rewrite.status, 403);
  assert.equal(stored(), undefined);
});

test('a manager writes it; the sheet and the listing read it back, the identifier does not move', async () => {
  const r = await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: manager, body: { display_name: `  ${SHOWN}  ` } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal((r.json as Row).display_name, SHOWN);
  assert.equal((r.json as Row).name, AGENT);
  assert.equal(stored(), SHOWN);
  assert.equal((await sheet()).display_name, SHOWN);
  assert.equal((await listed(manager))?.display_name, SHOWN);
  assert.equal(existsSync(agentDir(AGENT)), true);
});

test('the identity projection of the listing carries it, and still no configuration', async () => {
  const row = await listed(visitor);
  assert.equal(row?.display_name, SHOWN);
  assert.equal(row?.cwd, undefined);
});

test('two agents may show the same display name', async () => {
  const twin = await call('POST', '/api/agents', { bearer: TOKEN, body: { name: 'display.twin', system_prompt: 'witness', config: { cwd, display_name: SHOWN } } });
  assert.equal(twin.status, 200, JSON.stringify(twin.json));
  assert.equal((twin.json as Row).display_name, SHOWN);
  assert.equal((await listed(manager))?.display_name, SHOWN);
});

test('a text off the rule is refused with a 400 that says why, and the stored name is untouched', async () => {
  for (const [value, reason] of [
    ['two\nlines', 'control'],
    ['evil\u202ename', 'bidi'],
    ['a'.repeat(65), 'too_long'],
    [42, 'not_text'],
  ] as const) {
    const r = await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: manager, body: { display_name: value } });
    assert.equal(r.status, 400, String(value));
    const body = r.json as { code: string; params?: { reason?: string } };
    assert.equal(body.code, 'agent_display_name_refused');
    assert.equal(body.params?.reason, reason);
  }
  const fresh = await call('POST', '/api/agents', { bearer: TOKEN, body: { name: 'display.bad', system_prompt: 'x', config: { cwd, display_name: 'a\u0000b' } } });
  assert.equal(fresh.status, 400);
  assert.equal((fresh.json as { code: string }).code, 'agent_display_name_refused');
  assert.equal(existsSync(agentDir('display.bad')), false);
  assert.equal(stored(), SHOWN);
});

test('a full rewrite that does not mention it keeps it', async () => {
  const r = await call('POST', '/api/agents', { cookie: manager, body: { name: AGENT, system_prompt: 'rewritten', config: { cwd } } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(stored(), SHOWN);
});

test('a rename of the identifier keeps the display name', async () => {
  const r = await call('POST', `/api/agents/${AGENT}/rename`, { cookie: manager, body: { newName: 'display.moved' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(loadConfig('display.moved').display_name, SHOWN);
  const back = await call('POST', '/api/agents/display.moved/rename', { cookie: manager, body: { newName: AGENT } });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.equal(stored(), SHOWN);
});

test('the preamble names the agent to itself only when it has a display name', async () => {
  const backend = getBackend('claude');
  const preamble = (): string => buildPromptSegments(AGENT, loadConfig(AGENT), backend).find((s) => s.id === 'preamble')?.body ?? '';
  const named = preamble();
  assert.match(named, new RegExp(`The user named you ${JSON.stringify(SHOWN).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(named, new RegExp(`Your identifier is \`${AGENT}\``));

  const cleared = await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: manager, body: { display_name: null } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  assert.equal((cleared.json as Row).display_name, null);
  assert.equal(stored(), undefined);
  assert.doesNotMatch(preamble(), /The user named you/);
});

test('a blank text clears it too', async () => {
  await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: manager, body: { display_name: SHOWN } });
  assert.equal(stored(), SHOWN);
  const r = await call('PATCH', `/api/agents/${AGENT}/config`, { cookie: manager, body: { display_name: '   ' } });
  assert.equal(r.status, 200);
  assert.equal(stored(), undefined);
});
