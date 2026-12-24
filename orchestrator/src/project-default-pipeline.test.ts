/**
 * A project's default Kanban pipeline (`project-default-pipeline.ts`): written
 * through the project's meta route (the CLI's `project update
 * --default-pipeline`), judged for the writer and the project, and applied
 * where nobody names a pipeline: a planner bloc with no proposal, a root task
 * created without one. A default that stopped being usable is skipped with
 * its reason, and the next fallback applies.
 *
 * `npm test -- src/project-default-pipeline.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/claude-provider.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';
import { dbApi } from './db.js';
import { createKanbanPipeline, deleteKanbanPipeline } from './kanban-pipelines.js';
import { listPending, requestPermission } from './permissions.js';
import { resolveFormBlocs } from './series-plan.js';
import { issueMissionApiToken } from './users/api-tokens.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { registerRoutes as projectRoutes } from './plugins-bundled/projects/routes.js';
import { registerRoutes as kanbanRoutes } from './plugins-bundled/kanban/routes.js';
import { registerKanbanPipelineRoutes } from './plugins-bundled/kanban/kanban-pipeline-routes.js';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';
import { mkAgent } from '../tests/helpers/kanban-chain.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const noCatalogue = { checkModels: () => [] };
const DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-project-default-')));
dbApi.upsertProject('acme', { cwd: DIR });
dbApi.upsertProject('other', { cwd: DIR });
mkAgent('_main', DIR, 'orchestrator', null);
mkAgent('acme.main', DIR, 'orchestrator', 'acme');
mkAgent('acme.coder', DIR, 'coder', 'acme');
mkAgent('acme.writer', DIR, 'research', 'acme');
mkAgent('other.main', DIR, 'orchestrator', 'other');

const alice = createTestAccount(dbApi, { email: 'default-alice@example.test', name: 'Alice', passwordHash: 'x' });
const bob = createTestAccount(dbApi, { email: 'default-bob@example.test', name: 'Bob', passwordHash: 'x' });
for (const user of [alice, bob]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write', 'projects:manage']);
const viewer = { id: alice.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(alice.id) };

// Alice's pipelines: `solo` runs on a coder (acme has one), `review-only` on a
// reviewer (acme has none), `notes` on a writer, a chore at its root as well.
const chore = (id: string, agentType: string) => createKanbanPipeline({
  id, name: id, steps: [{ id: 'build', agentType, repository: 'none', terminal: true }],
}, viewer, noCatalogue);
chore('solo', 'coder');
chore('notes', 'research');
chore('review-only', 'reviewer');
chore('doomed', 'coder');

const OPERATOR = 'project-default-operator';
function missionOf(agent: string, owner: string): { id: string; bearer: string } {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'pilot', undefined, owner);
  return { id, bearer: issueMissionApiToken(id) };
}
const CALLERS = {
  anonymous: null,
  operator: OPERATOR,
  acme: missionOf('acme.main', alice.id).bearer,
  foreign: missionOf('other.main', alice.id).bearer,
  bob: missionOf('acme.main', bob.id).bearer,
} as const;
type Caller = keyof typeof CALLERS;

const app = express();
app.use(createDaemonAuthMiddleware({ token: OPERATOR, required: true }));
app.use(express.json());
projectRoutes(app);
kanbanRoutes(app);
registerKanbanPipelineRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(method: string, path: string, as: Caller, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const bearer = CALLERS[as];
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', connection: 'close', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: res.status, body: json };
}

const setDefault = (as: Caller, value: string | null, slug = 'acme') =>
  call('PUT', `/api/projects/${slug}/meta`, as, { default_pipeline: value });
const stored = (slug = 'acme') => dbApi.getProjectRow(slug)?.default_pipeline ?? null;

test('an anonymous request and a mission of another project cannot set it', async () => {
  assert.equal((await setDefault('anonymous', 'solo')).status, 401);
  const foreign = await setDefault('foreign', 'solo');
  assert.equal(foreign.status, 403);
  assert.match(String(foreign.body.error), /other\.main.*project "other"/);
  assert.equal(stored(), null);
});

test('the project\'s own pilot sets it; the meta route and the pipeline list read it back', async () => {
  const set = await setDefault('acme', 'solo');
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((set.body.meta as Record<string, unknown>).default_pipeline, 'solo');
  assert.equal(stored(), 'solo');
  const meta = await call('GET', '/api/projects/acme/meta', 'acme');
  assert.equal((meta.body.meta as Record<string, unknown>).default_pipeline, 'solo');
  const list = await call('GET', '/api/kanban/pipelines?project=acme', 'acme');
  assert.deepEqual(list.body.project_default, { pipeline: 'solo', refusal: null });
  const solo = (list.body.pipelines as Array<Record<string, unknown>>).find((p) => p.id === 'solo')!;
  assert.deepEqual(solo.default_for, ['acme']);
  // The project's row shows who would run it there, as the planner card does.
  assert.deepEqual(solo.crew, [{ step: 'build', kind: 'chore', agents: ['acme.coder'], agentType: 'coder' }]);
  const unscoped = await call('GET', '/api/kanban/pipelines', 'acme');
  assert.equal((unscoped.body.pipelines as Array<Record<string, unknown>>)[0]!.crew, undefined);
  assert.equal(unscoped.body.project_default, undefined);
});

test('a pipeline the writer cannot use, or that cannot run in the project, is refused with the reason', async () => {
  const unknown = await setDefault('acme', 'nope');
  assert.equal(unknown.status, 400);
  assert.match(String(unknown.body.error), /does not exist, or this account cannot use it/);
  // Bob's account does not see Alice's pipeline: same refusal, nothing said of it.
  const others = await setDefault('bob', 'solo');
  assert.equal(others.status, 400);
  assert.match(String(others.body.error), /does not exist, or this account cannot use it/);
  const unavailable = await setDefault('acme', 'review-only');
  assert.equal(unavailable.status, 400);
  assert.match(String(unavailable.body.error), /no reviewer agent in this project/);
  assert.equal((await setDefault('acme', 'code-group')).status, 400);
  assert.equal((await setDefault('operator', 'full', 'missing')).status, 404);
  assert.equal(stored(), 'solo', 'a refusal leaves the default as it was');
});

test('clearing it is always allowed, even when the stored one is no longer usable', async () => {
  dbApi.setProjectDefaultPipeline('acme', 'review-only');
  const cleared = await setDefault('acme', null);
  assert.equal(cleared.status, 200);
  assert.equal(stored(), null);
  assert.equal((await setDefault('acme', 'full')).status, 200, 'a built-in can be the default');
  assert.equal((await call('PUT', '/api/projects/acme/meta', 'operator', { default_pipeline: '' })).status, 200);
  assert.equal(stored(), null);
});

async function createTask(type: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await call('POST', '/api/tasks', 'acme', { title: 'Part', agent_name: 'acme.coder', type, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return dbApi.getTask(String((res.body.task as Record<string, unknown>).id)) as unknown as Record<string, unknown>;
}

test('a root task created without a pipeline starts in the project\'s default; a named one wins', async () => {
  dbApi.setProjectDefaultPipeline('acme', 'solo');
  assert.equal((await createTask('chore')).pipeline, 'solo');
  assert.equal((await createTask('chore', { pipeline: 'notes' })).pipeline, 'notes');
  // Never a task that is not a root of that pipeline's kind.
  assert.equal((await createTask('research')).pipeline, null);
  assert.equal((await createTask('review')).pipeline, null);
});

test('a default that stopped being usable is skipped: the task falls back to no pipeline', async () => {
  dbApi.setProjectDefaultPipeline('acme', 'review-only');
  assert.equal((await createTask('chore')).pipeline, null);
  dbApi.setProjectDefaultPipeline('acme', 'doomed');
  deleteKanbanPipeline('doomed', viewer);
  assert.equal((await createTask('chore')).pipeline, null);
  const list = await call('GET', '/api/kanban/pipelines?project=acme', 'acme');
  assert.deepEqual(list.body.project_default, { pipeline: null, refusal: { pipeline: 'doomed', reason: 'not_found' } });
});

type Bloc = { destination: string; ready: boolean; project_default?: true };
type Form = { blocs: Record<string, Bloc>; project_default?: { pipeline: string; refusal?: { reason: string } } };

function openCard(form: Record<string, unknown>): Form {
  const { id } = missionOf('acme.main', alice.id);
  void requestPermission({
    mission_id: id, agent: 'acme.main', tool_name: 'ask_user',
    input: { form: { kind: 'series_plan', chantier: 'Feature', ...form } }, tool_use_id: `tu-${id}`,
  });
  return (listPending(id)[0]!.input as { form: Form }).form;
}

test('a planner bloc with no proposal takes the project\'s default and says so; the pilot may still name another', () => {
  dbApi.setProjectDefaultPipeline('acme', 'notes');
  const form = openCard({
    volets: [{ title: 'Front' }, { title: 'Back' }],
    blocs: { Back: { destination: 'solo' } },
  });
  assert.deepEqual(form.blocs.Front, { destination: 'notes', ready: true, project_default: true });
  assert.deepEqual(form.blocs.Back, { destination: 'solo', ready: true });
  assert.deepEqual(form.project_default, { pipeline: 'notes' });
});

test('an unusable default is not applied: the account\'s saved plan, else full, and the card says why', () => {
  dbApi.setProjectDefaultPipeline('acme', 'review-only');
  const form = openCard({ volets: [{ title: 'Front' }] });
  assert.deepEqual(form.blocs.Front, { destination: 'full', ready: true });
  assert.equal(form.project_default?.pipeline, 'review-only');
  assert.equal(form.project_default?.refusal?.reason, 'unavailable');
  dbApi.userSeriesPlanDefaultSet(alice.id, { mode: 'kanban-code-self', primaryPresetId: null, fallbackPresetId: null, skipDialog: false });
  assert.equal(openCard({ volets: [{ title: 'Front' }] }).blocs.Front!.destination, 'code-self');
  dbApi.userSeriesPlanDefaultSet(alice.id, null);
});

test('reading the card\'s blocs again keeps the mark; a destination named by the pilot never gets it', () => {
  const volets = [{ title: 'A' }, { title: 'B' }];
  const first = resolveFormBlocs({ volets, blocs: { B: { destination: 'full' } } }, 'notes', () => true, true);
  assert.equal(first.A!.project_default, true);
  assert.equal(first.B!.project_default, undefined);
  assert.deepEqual(resolveFormBlocs({ volets, blocs: first }, 'full', () => true, false), first);
});
