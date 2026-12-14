/**
 * The crew of the series planner card: who would run each step of each
 * pipeline in the job's project, read from the dispatcher's resolution
 * (`pipeline-crew.ts`), and the pilot a new-mission bloc runs as. Only the
 * account the card is for reads it: another account listing the pending
 * cards never sees the card, so never the agents of that project.
 *
 * `npm test -- src/series-plan-crew.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { dbApi } from './db.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { listPending, requestPermission } from './permissions.js';
import { registerRoutes } from './plugins-bundled/missions/routes.js';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';
import { mkAgent } from '../tests/helpers/kanban-chain.js';
import type { UserRow } from './db.js';

const noCatalogue = { checkModels: () => [] };
const PROJECT = 'crewco';
const DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-plan-crew-')));
dbApi.upsertProject(PROJECT, { cwd: DIR });
mkAgent('crewco.main', DIR, 'orchestrator', PROJECT);
mkAgent('crewco.coder', DIR, 'coder', PROJECT);
mkAgent('crewco.reviewer', DIR, 'reviewer', PROJECT);
mkAgent('crewco.merger', DIR, 'merger', PROJECT);
mkAgent('crewco.librarian', DIR, 'librarian', PROJECT);
mkAgent('crewco.writer-b', DIR, 'research', PROJECT);
mkAgent('crewco.writer-a', DIR, 'research', PROJECT);
// Another project's agent of the same type: never in this project's crew.
mkAgent('elsewhere.writer', DIR, 'research', 'elsewhere');

const alice = createTestAccount(dbApi, { email: 'crew-alice@example.test', name: 'Alice', passwordHash: 'x' });
const bob = createTestAccount(dbApi, { email: 'crew-bob@example.test', name: 'Bob', passwordHash: 'x' });
for (const user of [alice, bob]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write']);
// Alice's own pipelines: the card lists the pipelines of the account it is for.
const viewer = { id: alice.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(alice.id) };

createKanbanPipeline({
  id: 'solo', name: 'Solo',
  steps: [{ id: 'build', agentType: 'coder', repository: 'none', terminal: true }],
}, viewer, noCatalogue);
createKanbanPipeline({
  id: 'proofread', name: 'Proofread',
  steps: [
    { id: 'write', agentType: 'research', repository: 'none', on: { pass: 'proof' } },
    { id: 'proof', kind: 'human', output: { notes: { type: 'markdown', required: false } }, terminal: true },
  ],
}, viewer, noCatalogue);

type Crew = { pilot: string; pipelines: Record<string, Array<Record<string, unknown>>> };

function openCard(missionId: string, owner: UserRow): { crew: Crew; id: string } {
  dbApi.createMission(missionId, 'crewco.main', 'pilot', undefined, owner.id);
  void requestPermission({
    mission_id: missionId, agent: 'crewco.main', tool_name: 'ask_user',
    input: { form: { kind: 'series_plan', chantier: 'Feature', volets: [{ title: 'Front' }] } }, tool_use_id: `tu-${missionId}`,
  });
  const card = listPending(missionId)[0]!;
  return { crew: (card.input as { form: { crew: Crew } }).form.crew, id: card.id };
}

const card = openCard('crew-alice', alice);

test('the built-ins show the project post of each step, the doc step its librarian', () => {
  const agents = (id: string) => card.crew.pipelines[id]!.map((s) => [s.step, s.agents]);
  assert.deepEqual(agents('full'), [
    ['code', ['crewco.coder']], ['review', ['crewco.reviewer']], ['merge', ['crewco.merger']], ['doc', ['crewco.librarian']],
  ]);
  assert.deepEqual(agents('code-self'), [['code', ['crewco.coder']]]);
  assert.deepEqual(agents('code-group'), [['code', ['crewco.coder']], ['group-merge', ['crewco.merger']]]);
});

test('a one-step pipeline has one agent; every agent of a type shares its step, the project\'s only', () => {
  assert.deepEqual(card.crew.pipelines.solo, [{ step: 'build', kind: 'chore', agents: ['crewco.coder'], agentType: 'coder' }]);
  const write = card.crew.pipelines.proofread![0]!;
  assert.deepEqual(write.agents, ['crewco.writer-a', 'crewco.writer-b']);
  assert.equal(write.agentType, 'research');
});

test('a person\'s step names who it waits for, never their email; the pilot runs a new mission', () => {
  const proof = card.crew.pipelines.proofread![1]!;
  assert.equal(proof.kind, 'human');
  assert.deepEqual(proof.person, { name: 'Alice', avatar_url: null, you: true });
  assert.ok(!JSON.stringify(card.crew).includes('crew-alice@example.test'));
  assert.equal(card.crew.pilot, 'crewco.main');
});

test('another account cannot read the card, so never the agents of its project', async () => {
  const app = express();
  let who: UserRow | null = null;
  app.use((req, _res, next) => {
    if (who) req.auth = { kind: 'session', user: who, isSuperadmin: false };
    next();
  });
  app.use(express.json());
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const read = async (user: UserRow) => {
    who = user;
    const res = await fetch(`${base}/api/permissions?mission_id=crew-alice`, { headers: { connection: 'close' } });
    return { status: res.status, text: await res.text() };
  };

  const own = await read(alice);
  assert.equal(own.status, 200);
  assert.ok(own.text.includes('crewco.writer-a'), 'the owner reads the crew');
  const other = await read(bob);
  assert.equal(other.status, 200);
  assert.deepEqual(JSON.parse(other.text), { pending: [] });
  assert.ok(!other.text.includes('crewco.'), 'no agent of the project reaches another account');
});
