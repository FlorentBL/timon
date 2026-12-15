/**
 * Memory under project sharing: Alice contributes to X, Bob reads X and owns
 * Y, Chloe is outside the team.
 *
 * A rule, a proposal, a learning or a curation line about Y, or about one of
 * Y's agents, names Y and what it learned: a member of X does not get it from
 * the overview, the search, the rules list or the curation journal, through
 * the routes or through `ctx.memory`. A write on Y's memory answers like an
 * unknown project, a role too low is refused. Global rows stay visible; the
 * operator, a superadmin and an install that never went members-only see
 * everything.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { DbViewer } from '../../db.js';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { createProject } = await import('../../projects.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createProjectSharingGate } = await import('../../users/sharing-gate.js');
const { memoryFor, PluginMemoryError } = await import('../../plugins/memory-facade.js');
const { registerRoutes } = await import('./routes.js');

const root = createTestAccount(dbApi, { email: 'memory-share-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'memory-share-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'memory-share-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'memory-share-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, ['agents:read', 'agents:manage', 'projects:manage']);

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-memory-sharing-${name}-`)));
createProject('x', { name: 'X', cwd: folder('x') });
createProject('y', { name: 'Y', cwd: folder('y') });
dbApi.setProjectOwner('y', bob.id);
for (const [name, project] of [['x.coder', 'x'], ['y.coder', 'y']] as const) {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify({ project }));
}

const ruleX = dbApi.insertRule({ scope: 'project', project: 'x', kind: 'pitfall', text: 'zebracode x release goes through staging' });
const ruleY = dbApi.insertRule({ scope: 'project', project: 'y', kind: 'pitfall', text: 'zebracode y acquisition of Acme is secret' });
const ruleYAgent = dbApi.insertRule({ scope: 'agent', agent: 'y.coder', kind: 'pitfall', text: 'zebracode y coder uses the vault key' });
const ruleGlobal = dbApi.insertRule({ scope: 'global', kind: 'preference', text: 'zebracode answer in English' });
dbApi.insertLearning({ agent: 'y.coder', project: 'y', kind: 'decision', text: 'zebracode y learning about the merger' });
// Each owned by someone who no longer may act on it: Alice is no member of Y,
// Bob only reads X. Owning a proposal does not outlast the project's role.
const proposalY = dbApi.insertProposal({ project: 'y', kind: 'pitfall', text: 'proposal about y', ownerUserId: alice.id });
const proposalX = dbApi.insertProposal({ project: 'x', kind: 'pitfall', text: 'proposal about x', ownerUserId: bob.id });
dbApi.logMemoryAudit({ project: 'y', action: 'add', ruleId: ruleY, candidateText: 'audit about y' });
dbApi.logMemoryAudit({ project: 'x', action: 'add', ruleId: ruleX, candidateText: 'audit about x' });

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
};

type Call = (method: string, path: string, who: string, body?: unknown) => Promise<{ status: number; json: Record<string, unknown> }>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  app.use(createProjectSharingGate());
  app.use(express.json());
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-who': who },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

type Seen = { rules: number[]; hits: string[]; audit: string[]; proposals: number[]; projects: number };

async function seenBy(call: Call, who: string): Promise<Seen> {
  const rules = await call('GET', '/api/memory/rules', who);
  assert.equal(rules.status, 200, who);
  const search = await call('GET', '/api/memory/search?q=zebracode', who);
  assert.equal(search.status, 200, who);
  const audit = await call('GET', '/api/memory/audit', who);
  assert.equal(audit.status, 200, who);
  const overview = await call('GET', '/api/memory/overview', who);
  assert.equal(overview.status, 200, who);
  return {
    rules: (rules.json.rules as { id: number }[]).map((r) => r.id).sort((a, b) => a - b),
    hits: (search.json.hits as { text: string }[]).map((h) => h.text).sort(),
    audit: (audit.json.audit as { candidate_text: string | null }[]).map((a) => a.candidate_text ?? '').sort(),
    proposals: (overview.json.proposals as { id: number }[]).map((p) => p.id).sort((a, b) => a - b),
    projects: (overview.json.counts as { projects: number }).projects,
  };
}

const EVERY_RULE = [ruleX, ruleY, ruleYAgent, ruleGlobal].sort((a, b) => a - b);

test('before the install goes members-only, every account reads every memory row', async () => {
  await withServer(async (call) => {
    const seen = await seenBy(call, 'chloe');
    assert.deepEqual(seen.rules, EVERY_RULE);
    assert.equal(seen.hits.length, 5);
    assert.deepEqual(seen.audit, ['audit about x', 'audit about y']);
    assert.equal(seen.projects, 2);
  });
});

test('with a source, each account reads only the memory of the projects it sees', async () => {
  registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'contributor' }]
      : userId === bob.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  await withServer(async (call) => {
    const alices = await seenBy(call, 'alice');
    assert.deepEqual(alices.rules, [ruleX, ruleGlobal].sort((a, b) => a - b));
    assert.deepEqual(alices.hits, ['zebracode answer in English', 'zebracode x release goes through staging']);
    assert.deepEqual(alices.audit, ['audit about x']);
    assert.equal(alices.projects, 1);
    assert.ok(!alices.proposals.includes(proposalY));
    const chloes = await seenBy(call, 'chloe');
    assert.deepEqual(chloes.rules, [ruleGlobal]);
    assert.deepEqual(chloes.hits, ['zebracode answer in English']);
    assert.deepEqual(chloes.audit, []);
    assert.equal(chloes.projects, 0);
    for (const who of ['bob', 'root', 'operator']) {
      const seen = await seenBy(call, who);
      assert.deepEqual(seen.rules, EVERY_RULE, who);
      assert.equal(seen.hits.length, 5, who);
    }
    // A filter naming Y does not bring its rules back either: the answer of an unknown slug.
    const asked = await call('GET', '/api/memory/rules?project=y', 'alice');
    assert.equal(asked.status, 200);
    assert.deepEqual(asked.json.rules, []);
  });
});

test('a write on the memory of a project out of reach answers like an unknown one', async () => {
  await withServer(async (call) => {
    const added = await call('POST', '/api/memory/rules', 'alice', { scope: 'project', project: 'y', kind: 'pitfall', text: 'planted in y' });
    assert.equal(added.status, 404);
    assert.equal(added.json.code, 'project_not_found');
    const onAgent = await call('POST', '/api/memory/rules', 'alice', { scope: 'agent', agent: 'y.coder', kind: 'pitfall', text: 'planted in y coder' });
    assert.equal(onAgent.status, 404);
    assert.equal(onAgent.json.code, 'agent_not_found');
    for (const id of [ruleY, ruleYAgent]) {
      const edited = await call('PATCH', `/api/memory/rules/${id}`, 'alice', { text: 'rewritten' });
      assert.equal(edited.status, 404, `patch ${id}`);
      assert.equal(edited.json.code, 'rule_not_found');
      assert.equal((await call('DELETE', `/api/memory/rules/${id}`, 'alice')).status, 404, `delete ${id}`);
    }
    // Moving her own rule into Y is a write on Y.
    assert.equal((await call('PATCH', `/api/memory/rules/${ruleX}`, 'alice', { project: 'y' })).status, 404);
    const decided = await call('POST', `/api/memory/proposals/${proposalY}`, 'alice', { action: 'reject' });
    assert.equal(decided.status, 404);
    assert.equal(decided.json.code, 'proposal_not_found');
    // Bob reads X: he sees its rule but may not change it.
    const reader = await call('PATCH', `/api/memory/rules/${ruleX}`, 'bob', { text: 'by bob' });
    assert.equal(reader.status, 403);
    assert.equal(reader.json.code, 'project_role_denied');
    assert.equal((await call('POST', `/api/memory/proposals/${proposalX}`, 'bob', { action: 'reject' })).status, 403);
    assert.equal(dbApi.getRule(ruleY)?.text, 'zebracode y acquisition of Acme is secret', 'Y untouched');
    // Alice contributes to X: her own project's memory stays hers.
    assert.equal((await call('PATCH', `/api/memory/rules/${ruleX}`, 'alice', { text: 'zebracode x release goes through staging first' })).status, 200);
    assert.equal((await call('POST', '/api/memory/rules', 'alice', { scope: 'project', project: 'x', kind: 'pitfall', text: 'zebracode x new rule' })).status, 201);
  });
});

test('`ctx.memory` answers a request within its account, a job within its plugin', async () => {
  const viewerOf = (account: typeof alice): DbViewer => ({ id: account.id, isSuperadmin: false, permissions: ['agents:read', 'agents:manage'] });
  const asAlice = memoryFor({ pluginId: 'acme', job: false, superadmin: false, viewer: viewerOf(alice) });
  const code = (c: string) => (err: unknown) => err instanceof PluginMemoryError && err.code === c;
  const ruleIds = (await asAlice.rules.list()).map((r) => r.id);
  assert.ok(ruleIds.includes(ruleX) && !ruleIds.includes(ruleY) && !ruleIds.includes(ruleYAgent));
  const hits = (await asAlice.search('zebracode')).hits.map((h) => h.text);
  assert.ok(hits.every((text) => !text.includes(' y ')), hits.join(' | '));
  await assert.rejects(asAlice.show('project', 'y'), code('not_found'));
  await assert.rejects(asAlice.show('agent', 'y.coder'), code('not_found'));
  await assert.rejects(asAlice.rules.add({ scope: 'agent', agent: 'y.coder', kind: 'pitfall', text: 'planted' }), code('not_found'));
  await assert.rejects(asAlice.rules.add({ scope: 'project', project: 'y', kind: 'pitfall', text: 'planted' }), code('invalid'));
  await assert.rejects(asAlice.rules.rm(ruleY), code('not_found'));
  assert.ok(Array.isArray(await asAlice.show('project', 'x')));
  const asBob = memoryFor({ pluginId: 'acme', job: false, superadmin: false, viewer: viewerOf(bob) });
  await assert.rejects(asBob.rules.add({ scope: 'project', project: 'x', kind: 'pitfall', text: 'by bob' }), code('forbidden'));
  const asRoot = memoryFor({ pluginId: 'acme', job: false, superadmin: true, viewer: { id: root.id, isSuperadmin: true, permissions: [] } });
  assert.ok((await asRoot.rules.list()).some((r) => r.id === ruleY));
});
