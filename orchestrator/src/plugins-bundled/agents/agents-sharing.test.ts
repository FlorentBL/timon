/**
 * The agents module under project sharing: Alice and Bob on X, Bob alone on Y
 * (he registered it), Chloe outside the team.
 *
 * A member of X never learns who works on Y: not in the agents list, not in
 * the active strip, not in the trash, and a write cannot move an agent into
 * Y, create one there or launch one of Y's. The operator and a superadmin see
 * everything; an install that never went members-only behaves as before.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { createProject } = await import('../../projects.js');
const { deleteAgent } = await import('../../agent.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createProjectSharingGate } = await import('../../users/sharing-gate.js');
const { registerRoutes } = await import('./routes.js');

const root = createTestAccount(dbApi, { email: 'agents-share-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'agents-share-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'agents-share-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'agents-share-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) {
  grantTestPermissions(dbApi, account.id, ['agents:read', 'agents:manage', 'missions:spawn']);
}

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-agents-sharing-${name}-`)));
const xRoot = folder('x');
const yRoot = folder('y');
createProject('x', { name: 'X', cwd: xRoot });
createProject('y', { name: 'Y', cwd: yRoot });
dbApi.setProjectOwner('y', bob.id);

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('x.coder', { project: 'x', cwd: xRoot });
seedAgent('y.coder', { project: 'y', cwd: yRoot });
seedAgent('y.old', { project: 'y', cwd: yRoot });
seedAgent('hub', {});

// Missions launched before the install went members-only, still in the active strip.
dbApi.createMission('m-alice-x', 'x.coder', 'work', undefined, alice.id);
dbApi.createMission('m-alice-y', 'y.coder', 'work', undefined, alice.id);
dbApi.finishMission('m-alice-x', 'completed', 0);
dbApi.finishMission('m-alice-y', 'completed', 0);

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

const SEEDED = ['hub', 'x.coder', 'y.coder', 'y.old'];

async function seenBy(call: Call, who: string): Promise<{ list: string[]; active: string[]; trash: string[] }> {
  const list = await call('GET', '/api/agents', who);
  assert.equal(list.status, 200, who);
  const active = await call('GET', '/api/agents/active', who);
  assert.equal(active.status, 200, who);
  const trash = await call('GET', '/api/agent-trash', who);
  assert.equal(trash.status, 200, who);
  return {
    list: (list.json.agents as { name: string }[]).map((a) => a.name).filter((n) => SEEDED.includes(n)).sort(),
    active: (active.json.agents as { name: string }[]).map((a) => a.name).sort(),
    trash: (trash.json.entries as { name: string }[]).map((e) => e.name).sort(),
  };
}

test('before the install goes members-only, every account sees every agent', async () => {
  deleteAgent('y.old');
  await withServer(async (call) => {
    const seen = await seenBy(call, 'chloe');
    assert.deepEqual(seen.list, ['hub', 'x.coder', 'y.coder']);
    assert.deepEqual(seen.trash, ['y.old']);
  });
});

test('with a source, each account sees the agents of its projects and the unattached ones', async () => {
  registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'contributor' }]
      : userId === bob.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  await withServer(async (call) => {
    assert.deepEqual(await seenBy(call, 'alice'), { list: ['hub', 'x.coder'], active: ['x.coder'], trash: [] });
    assert.deepEqual(await seenBy(call, 'bob'), { list: ['hub', 'x.coder', 'y.coder'], active: [], trash: ['y.old'] });
    assert.deepEqual(await seenBy(call, 'chloe'), { list: ['hub'], active: [], trash: [] });
    for (const who of ['root', 'operator']) {
      const seen = await seenBy(call, who);
      assert.deepEqual(seen.list, ['hub', 'x.coder', 'y.coder'], who);
      assert.deepEqual(seen.trash, ['y.old'], who);
    }
  });
});

test('a trashed agent of a project out of reach cannot be restored or purged', async () => {
  await withServer(async (call) => {
    const entry = ((await call('GET', '/api/agent-trash', 'bob')).json.entries as { id: string }[])[0]!;
    assert.equal((await call('POST', `/api/agent-trash/${entry.id}/restore`, 'alice')).status, 404);
    assert.equal((await call('DELETE', `/api/agent-trash/${entry.id}`, 'alice')).status, 404);
    assert.equal(((await call('GET', '/api/agent-trash', 'bob')).json.entries as unknown[]).length, 1, 'still there');
  });
});

test('a write cannot move an agent into a project, nor create one there, outside its members', async () => {
  await withServer(async (call) => {
    // Alice contributes to X: she cannot move X's coder into Y, by name or by folder.
    for (const patch of [{ project: 'y' }, { project: null, cwd: join(yRoot, 'app') }]) {
      const moved = await call('PATCH', '/api/agents/x.coder/config', 'alice', patch);
      assert.equal(moved.status, 404, JSON.stringify(patch));
      assert.equal(moved.json.code, 'project_not_found');
    }
    // Bob only reads X: he cannot bring his own agent of Y there.
    const intoX = await call('PATCH', '/api/agents/y.coder/config', 'bob', { project: 'x' });
    assert.equal(intoX.status, 403);
    assert.equal(intoX.json.code, 'project_role_denied');
    // Creating an agent in Y, or saving over Y's, is refused to Alice.
    const created = await call('POST', '/api/agents', 'alice', { name: 'y.spy', system_prompt: 'x', config: { project: 'y' } });
    assert.equal(created.status, 404);
    const overwrite = await call('POST', '/api/agents', 'alice', { name: 'y.coder', system_prompt: 'x', config: { project: 'x' } });
    assert.equal(overwrite.status, 404);
    assert.equal(overwrite.json.code, 'agent_not_found');
    // Alice may still change her own project's agent where it stays.
    assert.equal((await call('PATCH', '/api/agents/x.coder/config', 'alice', { emoji: '🛠' })).status, 200);
  });
});

test('launching an agent of a project out of reach answers like an unknown agent', async () => {
  await withServer(async (call) => {
    const spawn = await call('POST', '/api/agents/spawn', 'chloe', { agent: 'y.coder', mission: 'hello' });
    assert.equal(spawn.status, 404);
    assert.equal(spawn.json.code, 'agent_not_found');
    // Bob reads X: he sees its coder, he does not launch it.
    const reader = await call('POST', '/api/agents/spawn', 'bob', { agent: 'x.coder', mission: 'hello' });
    assert.equal(reader.status, 403);
    assert.equal(reader.json.code, 'project_role_denied');
  });
});

test('a folder overlapping a project out of reach is refused to an agent, its manager too', async () => {
  grantTestPermissions(dbApi, alice.id, ['agents:read', 'agents:manage', 'missions:spawn', 'agents:privileged-config']);
  await withServer(async (call) => {
    // Around Y: no project holds the folder, yet it opens Y's files.
    const around = await call('PATCH', '/api/agents/x.coder/config', 'alice', { cwd: join(yRoot, '..') });
    assert.equal(around.status, 403);
    assert.equal(around.json.code, 'project_role_denied');
    const dirs = await call('PUT', '/api/agents/x.coder/extra-dirs', 'alice', { extra_dirs: [{ path: yRoot, mode: 'read' }] });
    assert.equal(dirs.status, 403);
    assert.equal(dirs.json.code, 'project_role_denied');
    const added = await call('POST', '/api/agents/x.coder/extra-dirs', 'alice', { path: yRoot, mode: 'read' });
    assert.equal(added.status, 403);
    // Her own project's folder stays hers.
    const own = await call('PUT', '/api/agents/x.coder/extra-dirs', 'alice', { extra_dirs: [{ path: xRoot, mode: 'read' }] });
    assert.equal(own.status, 200, JSON.stringify(own.json));
    // A manager of Y's is as unknown to her as any of Y's agents.
    const manager = await call('PATCH', '/api/agents/x.coder/config', 'alice', { reports_to: 'y.coder' });
    assert.equal(manager.status, 404);
    assert.equal(manager.json.code, 'agent_not_found');
    assert.equal((await call('PATCH', '/api/agents/x.coder/config', 'alice', { reports_to: 'hub' })).status, 200);
  });
});

test('skill attachments of a project out of reach are neither listed nor written', async () => {
  const { upsertSkill } = await import('../../skills.js');
  const { putSkillAttachment } = await import('../../skill-attachments.js');
  upsertSkill('share-notes', '---\nname: share-notes\ndescription: notes\n---\nTake notes.\n');
  const onY = putSkillAttachment({ skill: 'share-notes', scope: 'project', target: 'y', mode: 'include', exclude: false });
  putSkillAttachment({ skill: 'share-notes', scope: 'agent', target: 'y.coder', mode: 'include', exclude: false });
  const onX = putSkillAttachment({ skill: 'share-notes', scope: 'project', target: 'x', mode: 'include', exclude: false });
  await withServer(async (call) => {
    const targets = async (who: string) => {
      const res = await call('GET', '/api/skill-attachments', who);
      assert.equal(res.status, 200, who);
      return (res.json.attachments as { scope: string; target: string }[]).map((a) => `${a.scope}:${a.target}`).sort();
    };
    assert.deepEqual(await targets('alice'), ['project:x']);
    assert.deepEqual(await targets('chloe'), []);
    assert.deepEqual(await targets('root'), ['agent:y.coder', 'project:x', 'project:y']);
    const onProject = await call('POST', '/api/skill-attachments', 'alice', { skill: 'share-notes', scope: 'project', target: 'y', mode: 'import' });
    assert.equal(onProject.status, 404);
    assert.equal(onProject.json.code, 'project_not_found');
    const onAgent = await call('POST', '/api/skill-attachments', 'alice', { skill: 'share-notes', scope: 'agent', target: 'y.coder', mode: 'import' });
    assert.equal(onAgent.status, 404);
    assert.equal(onAgent.json.code, 'agent_not_found');
    const removed = await call('DELETE', `/api/skill-attachments/${onY.id}`, 'alice');
    assert.equal(removed.status, 404);
    assert.equal(removed.json.code, 'skill_attachment_not_found');
    // Bob reads X: he sees its attachment, he does not change it.
    const reader = await call('DELETE', `/api/skill-attachments/${onX.id}`, 'bob');
    assert.equal(reader.status, 403);
    assert.equal(reader.json.code, 'project_role_denied');
  });
});

test('a team takes in or lets go only the agents its writer may edit', async () => {
  await withServer(async (call) => {
    const team = await call('POST', '/api/teams', 'alice', { name: 'night crew' });
    assert.equal(team.status, 201);
    const id = team.json.id as string;
    const joined = await call('POST', `/api/teams/${id}/members`, 'alice', { agent: 'x.coder' });
    assert.equal(joined.status, 200, 'a contributor of X puts X\'s agent in her team');
    const outside = await call('POST', `/api/teams/${id}/members`, 'alice', { agent: 'y.coder' });
    assert.equal(outside.status, 404, 'Y\'s agent answers like an unknown one');
    assert.equal(outside.json.code, 'agent_not_found');
    const released = await call('DELETE', `/api/teams/${id}/members/y.coder`, 'alice');
    assert.equal(released.status, 404);
    assert.equal(released.json.code, 'agent_not_found');

    const bobTeam = await call('POST', '/api/teams', 'bob', { name: 'readers' });
    const reader = await call('POST', `/api/teams/${bobTeam.json.id as string}/members`, 'bob', { agent: 'x.coder' });
    assert.equal(reader.status, 403, 'a reader of X does not rewrite its agent');
    assert.equal(reader.json.code, 'project_role_denied');
    const rootTeam = await call('POST', '/api/teams', 'root', { name: 'ops' });
    assert.equal((await call('POST', `/api/teams/${rootTeam.json.id as string}/members`, 'root', { agent: 'y.coder' })).status, 200);
  });
});
