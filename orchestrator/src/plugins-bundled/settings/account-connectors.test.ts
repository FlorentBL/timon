/**
 * The global switch over the claude.ai account connectors: who may change it,
 * what `removed` takes out of the lists while keeping what agents had, and the
 * notice an existing install gets once.
 */
import { createTestAccount, grantTestPermissions } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import '../../../tests/helpers/claude-provider.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerRoutes } from './routes.js';
import { registerRoutes as registerAgentRoutes } from '../agents/routes.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { dbApi } from '../../db.js';
import { setSetting } from '../../settings.js';
import { accountConnectorsEnv, accountConnectorsPolicy } from '../../account-connectors.js';
import {
  MCP_DIR, blockedNotesConnector, defaultExcludedMcpIds, getMcp, listMcp, listVisibleMcp, refreshToolsCacheFromInit,
} from '../../mcp.js';
import { announceBlockedAccountConnectors } from '../../account-connectors-notice.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
delete process.env.TIMON_ACCOUNT_CONNECTORS;

mkdirSync(MCP_DIR, { recursive: true });
const stub = (id: string, key: string, source: 'claude_ai' | 'claude_cli'): void => {
  writeFileSync(join(MCP_DIR, `${id}.json`), JSON.stringify({ id, name: key, transport: { type: 'external', claude_key: key }, source }));
};
stub('ext-claude.ai-notion', 'claude.ai Notion', 'claude_ai');
stub('ext-context7', 'context7', 'claude_cli');

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'test-daemon', required: true }));
app.use(express.json());
registerRoutes(app);
registerAgentRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

const account = (name: string, permissions: string[], isSuperadmin = false) => {
  const row = createTestAccount(dbApi, { email: `${name}@example.test`, name, passwordHash: 'unused', isSuperadmin });
  if (!isSuperadmin) grantTestPermissions(dbApi, row.id, permissions);
  dbApi.createSession({ userId: row.id, tokenHash: hashSessionToken(`${name}-session`), expiresAt: Date.now() + 60_000 });
  return row;
};
const admin = account('admin', [], true);
account('member', ['missions:read']);
account('settings', ['settings:write', 'page:/settings']);
account('mcp', ['mcp:manage']);

const session = (name: string) => ({ cookie: `${SESSION_COOKIE}=${name}-session` });
const operator = { authorization: 'Bearer test-daemon' };
const put = (headers: Record<string, string>, body: unknown = { value: 'allowed' }) => fetch(`${base}/api/settings/TIMON_ACCOUNT_CONNECTORS`, {
  method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const listed = async (): Promise<{ servers: { id: string }[]; account_connectors: { policy: string; locked: boolean; notes_connector: string | null } }> =>
  (await (await fetch(`${base}/api/mcp`, { headers: operator })).json()) as never;

test('blocked is the default, for the launches too', () => {
  assert.equal(accountConnectorsPolicy(), 'blocked');
  assert.deepEqual(accountConnectorsEnv(), { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
});

test('an anonymous caller cannot give the connectors back', async () => {
  assert.equal((await put({})).status, 401);
  assert.equal(accountConnectorsPolicy(), 'blocked');
});

test('a member without mcp:manage cannot, settings:write included', async () => {
  for (const name of ['member', 'settings']) assert.equal((await put(session(name))).status, 403, name);
  assert.equal(accountConnectorsPolicy(), 'blocked');
});

test("a mission token cannot, not even a superadmin's", async () => {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'dev.agent', 'work', undefined, admin.id);
  const res = await put({ authorization: `Bearer ${issueMissionApiToken(missionId)}` });
  assert.equal(res.status, 403);
  assert.equal(accountConnectorsPolicy(), 'blocked');
});

test('a value outside the three is refused', async () => {
  for (const body of [{ value: 'yes' }, { value: true }, { value: 'allowed', extra: 1 }, {}]) {
    assert.equal((await put(operator, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(accountConnectorsPolicy(), 'blocked');
});

test('whoever manages MCP servers can, and so can the operator', async () => {
  assert.equal((await put(session('mcp'))).status, 200);
  assert.equal(accountConnectorsPolicy(), 'allowed');
  assert.deepEqual(accountConnectorsEnv(), {});
  assert.equal((await put(operator, { value: null })).status, 200);
  assert.equal(accountConnectorsPolicy(), 'blocked');
});

test('removed: they are listed nowhere, discovery brings none back, and allowing them restores the same', async () => {
  dbApi.setSetting('TIMON_VAULT_MCP_SERVER', 'ext-claude.ai-notion');
  setSetting('TIMON_VAULT_MCP_SERVER', 'ext-claude.ai-notion');
  assert.equal((await listed()).account_connectors.notes_connector, 'claude.ai Notion');
  assert.equal((await put(operator, { value: 'removed' })).status, 200);

  const { servers, account_connectors: state } = await listed();
  assert.deepEqual(servers.map((s) => s.id), ['ext-context7']);
  assert.deepEqual(state, { policy: 'removed', locked: false, notes_connector: null });
  assert.equal((await fetch(`${base}/api/mcp/ext-claude.ai-notion`, { headers: operator })).status, 404);
  assert.equal((await fetch(`${base}/api/mcp/ext-claude.ai-notion`, { method: 'DELETE', headers: operator })).status, 404);
  assert.deepEqual(listVisibleMcp().map((s) => s.id), ['ext-context7']);

  refreshToolsCacheFromInit({ tools: [], mcp_servers: [{ name: 'claude.ai Gmail', status: 'connected' }, { name: 'local-tool', status: 'connected' }] });
  assert.equal(getMcp('ext-claude.ai-gmail'), null);
  assert.ok(getMcp('ext-local-tool'));
  // New agents still start without them: allowing them back must not hand them to everyone.
  assert.ok(defaultExcludedMcpIds().includes('ext-claude.ai-notion'));
  assert.ok(listMcp().some((s) => s.id === 'ext-claude.ai-notion'));

  assert.equal((await put(operator, { value: 'allowed' })).status, 200);
  assert.ok((await listed()).servers.some((s) => s.id === 'ext-claude.ai-notion'));
  assert.equal(blockedNotesConnector(), null);
});

test('an existing install is told once, with what leaned on a connector', () => {
  const notices = () => dbApi.listNotifications({}).filter((n) => n.title === 'claude.ai connectors are now blocked');
  setSetting('TIMON_ACCOUNT_CONNECTORS', null);
  announceBlockedAccountConnectors();
  announceBlockedAccountConnectors();
  assert.equal(notices().length, 1);
  assert.match(notices()[0]!.body ?? '', /claude\.ai Notion/);
  assert.match(notices()[0]!.body ?? '', /Marketplace → MCP connectors/);
});
