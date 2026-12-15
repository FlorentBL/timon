/**
 * The Chrome side panel under project sharing: it offers a person the projects
 * and agents Timon shows them, no more. Alice works on X, Y is Bob's alone,
 * Robin is the superadmin. Witness server on 127.0.0.1:0, never :3000.
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const HOME = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-chrome-sharing-')));
process.env.TIMON_HOME = HOME;
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const xRoot = join(HOME, 'work', 'x');
const yRoot = join(HOME, 'work', 'y');
for (const [name, config] of [
  ['x.main', { project: 'x', cwd: xRoot, role: 'orchestrator' }],
  ['y.main', { project: 'y', cwd: yRoot, role: 'orchestrator' }],
  ['hub', { cwd: HOME }],
] as const) {
  mkdirSync(join(HOME, 'agents', name), { recursive: true });
  writeFileSync(join(HOME, 'agents', name, 'config.json'), JSON.stringify(config));
}

await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerChromeExtensionRoutes } = await import('./routes.js');
const { registerGroupRoutes } = await import('./group-routes.js');
const { createProjectSharingGate } = await import('../../users/sharing-gate.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createProject } = await import('../../projects.js');
const { dbApi } = await import('../../db.js');
const { hashPassword } = await import('../../users/password.js');
const { SESSION_COOKIE } = await import('../../users/session.js');

const PASSWORD = 'super-secret';
const EXT = 'a'.repeat(32);
const EXT_ORIGIN = `chrome-extension://${EXT}`;

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'witness-daemon-token', required: true }));
app.use(createProjectSharingGate());
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerChromeExtensionRoutes(app, { synthesize: async (text) => Buffer.from(text) });
registerGroupRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

type Call = { status: number; json: Record<string, unknown>; res: Response };
async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}): Promise<Call> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  // The panel's own calls come from the extension; the person's sign-in does not.
  if (opts.bearer) { headers.authorization = `Bearer ${opts.bearer}`; headers.origin = EXT_ORIGIN; }
  const res = await fetch(`${base}${path}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as Record<string, unknown> : {}, res };
}

assert.equal((await call('POST', '/api/auth/setup', { body: { email: 'robin@example.com', name: 'Robin', password: PASSWORD } })).status, 201);
const alice = createTestAccount(dbApi, { email: 'alice@example.com', name: 'Alice', passwordHash: await hashPassword(PASSWORD), status: 'active' });
const bob = createTestAccount(dbApi, { email: 'bob@example.com', name: 'Bob', passwordHash: await hashPassword(PASSWORD), status: 'active' });
for (const account of [alice, bob]) grantTestPermissions(dbApi, account.id, ['agents:read', 'missions:spawn', 'kanban:read', 'kanban:write']);
createProject('x', { name: 'X', cwd: xRoot });
createProject('y', { name: 'Y', cwd: yRoot });
dbApi.setProjectOwner('y', bob.id);

async function tokenOf(email: string): Promise<string> {
  const login = await call('POST', '/api/auth/login', { body: { email, password: PASSWORD } });
  assert.equal(login.status, 200);
  let cookie = '';
  for (const line of login.res.headers.getSetCookie()) {
    const match = new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) cookie = decodeURIComponent(match[1]);
  }
  const res = await call('POST', '/api/chrome-extension/authorize', { cookie, body: { extension_id: EXT } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return String(res.json.token);
}
const robinToken = await tokenOf('robin@example.com');
const aliceToken = await tokenOf('alice@example.com');

const slugs = async (bearer: string) => ((await call('GET', '/api/chrome-extension/projects', { bearer })).json.projects as { slug: string }[]).map((p) => p.slug).sort();
const agents = async (bearer: string) => ((await call('GET', '/api/chrome-extension/agents', { bearer })).json.agents as { name: string }[]).map((a) => a.name).sort();

test('before the install goes members-only, the panel offers every project and agent', async () => {
  assert.deepEqual(await slugs(aliceToken), ['x', 'y']);
  assert.deepEqual(await agents(aliceToken), ['hub', 'x.main', 'y.main']);
});

test('with a source, the panel offers a member her projects and their agents only', async () => {
  registerProjectMembershipSource('acme-team', (userId) => (userId === alice.id ? [{ project: 'x', role: 'contributor' }] : []));
  assert.deepEqual(await slugs(aliceToken), ['x']);
  assert.deepEqual(await agents(aliceToken), ['hub', 'x.main']);
  assert.deepEqual(await slugs(robinToken), ['x', 'y'], 'the superadmin sees everything');
  assert.deepEqual(await agents(robinToken), ['hub', 'x.main', 'y.main']);
});

test('naming a project or an agent out of reach answers like an unknown one', async () => {
  const message = await call('POST', '/api/chrome-extension/messages', { bearer: aliceToken, body: { agent: 'y.main', message: 'hi' } });
  assert.equal(message.status, 404);
  assert.equal(message.json.code, 'agent_not_found');
  const conversations = await call('GET', '/api/chrome-extension/conversations?agent=y.main', { bearer: aliceToken });
  assert.equal(conversations.status, 404);
  const byAgent = await call('POST', '/api/chrome-extension/messages/group', { bearer: aliceToken, body: { agents: ['y.main'], message: 'hi' } });
  assert.equal(byAgent.status, 404);
  assert.equal(byAgent.json.code, 'agent_not_found');
  const byProject = await call('POST', '/api/chrome-extension/messages/group', { bearer: aliceToken, body: { projects: ['y'], message: 'hi' } });
  assert.equal(byProject.status, 404);
  assert.equal(byProject.json.code, 'project_not_found');
  // Her own project's conversations stay readable.
  assert.equal((await call('GET', '/api/chrome-extension/conversations?agent=x.main', { bearer: aliceToken })).status, 200);
});
