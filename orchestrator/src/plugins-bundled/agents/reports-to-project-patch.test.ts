/**
 * `PATCH /api/agents/:name/config` drops a stored `reports_to` that sits
 * outside the agent's project when the patch moves it to another project or
 * makes it an orchestrator, as the canvas and the agent editor do: the MCP
 * and the CLI follow the same rule. Isolated TIMON_HOME, witness on
 * 127.0.0.1:0.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-reports-to-project-'));
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../../../tests/helpers/claude-provider.js');

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { agentDir } = await import('../../paths.js');
const { patchDropsReportsTo } = await import('../../reports-to.js');

const TOKEN = 'witness-daemon-token';
const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

type Stored = { project?: string; role?: string; reports_to?: string | null };
function seed(name: string, config: Stored): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, backend: 'claude', ...config }));
}
const stored = (name: string): Stored => JSON.parse(readFileSync(join(agentDir(name), 'config.json'), 'utf8')) as Stored;

seed('boss', { role: 'orchestrator' });
seed('core.main', { role: 'orchestrator', project: 'core' });
seed('growth.main', { role: 'orchestrator', project: 'growth' });

async function patch(name: string, body: unknown, bearer: string | null = TOKEN): Promise<Response> {
  return fetch(`${base}/api/agents/${name}/config`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
}

test('an anonymous request is refused and keeps the line', async () => {
  seed('anon.coder', { role: 'coder', project: 'lab', reports_to: 'core.main' });
  const res = await patch('anon.coder', { project: 'shop' }, null);
  assert.equal(res.status, 401);
  assert.deepEqual(stored('anon.coder'), { cwd: process.env.TIMON_HOME, backend: 'claude', role: 'coder', project: 'lab', reports_to: 'core.main' });
});

test('a move to another project drops a manager outside it', async () => {
  seed('mover', { role: 'coder', project: 'lab', reports_to: 'core.main' });
  const res = await patch('mover', { project: 'growth' });
  assert.equal(res.status, 200);
  assert.equal(stored('mover').project, 'growth');
  assert.equal(stored('mover').reports_to, null);
});

test('a manager of no project counts as outside', async () => {
  seed('main.report', { role: 'coder', project: 'lab', reports_to: 'boss' });
  assert.equal((await patch('main.report', { project: 'growth' })).status, 200);
  assert.equal(stored('main.report').reports_to, null);
});

test('a move into the manager\'s own project keeps the line, in any case', async () => {
  seed('joiner', { role: 'coder', project: 'lab', reports_to: 'growth.main' });
  assert.equal((await patch('joiner', { project: 'Growth' })).status, 200);
  assert.equal(stored('joiner').reports_to, 'growth.main');
});

test('a promotion to orchestrator drops a manager outside the project', async () => {
  seed('growth.lead', { role: 'coder', project: 'growth', reports_to: 'core.main' });
  assert.equal((await patch('growth.lead', { role: 'orchestrator' })).status, 200);
  assert.equal(stored('growth.lead').role, 'orchestrator');
  assert.equal(stored('growth.lead').reports_to, null);
});

test('a reports_to sent with the move wins over the rule', async () => {
  seed('explicit', { role: 'coder', project: 'lab', reports_to: 'boss' });
  assert.equal((await patch('explicit', { project: 'growth', reports_to: 'core.main' })).status, 200);
  assert.equal(stored('explicit').reports_to, 'core.main');
});

test('a patch that neither moves nor promotes the agent keeps the line', async () => {
  seed('stays', { role: 'coder', project: 'lab', reports_to: 'core.main' });
  assert.equal((await patch('stays', { role: 'reviewer', emoji: 'x' })).status, 200);
  assert.equal(stored('stays').reports_to, 'core.main');
  assert.equal((await patch('stays', { project: 'lab' })).status, 200);
  assert.equal(stored('stays').reports_to, 'core.main');
});

test('the rule leaves alone an agent leaving every project, or an unknown manager', () => {
  seed('leaver', { role: 'coder', project: 'lab', reports_to: 'core.main' });
  assert.equal(patchDropsReportsTo('leaver', { project: null }), false);
  seed('orphan', { role: 'coder', project: 'lab', reports_to: 'ghost' });
  assert.equal(patchDropsReportsTo('orphan', { project: 'growth' }), false);
  assert.equal(patchDropsReportsTo('leaver', { project: 'growth' }), true);
});
