/**
 * An agent proposes a Kanban pipeline or a step template, a person creates it
 * (`kanban-proposals.ts`, `kanban-proposal-routes.ts`), behind the real
 * authentication middleware and the shared resolve route of the layout
 * proposals:
 *
 * - proposing is a mission's: checked as a save would be, issues by path and
 *   never a value sent back, and nothing stored;
 * - accepting is a person's session: anonymous 401, the daemon token and a
 *   mission token 403, another account 404; the person's own
 *   `kanban-pipelines:manage` is needed; the person owns what is created and
 *   is named on its remote-writes record;
 * - a change proposed from a version that moved meanwhile answers 409, as
 *   does a proposal past its delay;
 * - the proposing mission reads the outcome.
 *
 * `npm test -- src/plugins-bundled/kanban/kanban-proposal-routes.test.ts`
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-proposal-routes-'));
await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { db, dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { registerKanbanPipelineRoutes, KANBAN_PIPELINES_MANAGE } = await import('./kanban-pipeline-routes.js');
const { registerKanbanStepTemplateRoutes } = await import('./kanban-step-template-routes.js');
const { registerKanbanProposalRoutes } = await import('./kanban-proposal-routes.js');
const { registerLayoutProposalRoutes } = await import('../settings/layout-proposals.js');

const editor = createTestAccount(dbApi, { email: 'editor@example.test', name: 'Editor Person', passwordHash: 'x' });
const other = createTestAccount(dbApi, { email: 'other@example.test', name: 'Other', passwordHash: 'x' });
const reader = createTestAccount(dbApi, { email: 'reader@example.test', name: 'Reader', passwordHash: 'x' });
grantTestPermissions(dbApi, editor.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
grantTestPermissions(dbApi, other.id, ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE]);
grantTestPermissions(dbApi, reader.id, ['kanban:read', 'kanban:write']);

function sessionOf(userId: string): string {
  const raw = randomBytes(32).toString('hex');
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `${SESSION_COOKIE}=${encodeURIComponent(raw)}`;
}

const missions = new Map<string, string>();
function missionTokenOf(userId: string, name: string): string {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'planner.agent', 'brief', undefined, userId);
  missions.set(name, missionId);
  return issueMissionApiToken(missionId);
}

const daemonToken = ensureDaemonToken();
const CALLERS = {
  anonymous: {} as Record<string, string>,
  daemon: { authorization: `Bearer ${daemonToken}` },
  editor: { cookie: sessionOf(editor.id) },
  other: { cookie: sessionOf(other.id) },
  reader: { cookie: sessionOf(reader.id) },
  editorMission: { authorization: `Bearer ${missionTokenOf(editor.id, 'editorMission')}` },
  otherMission: { authorization: `Bearer ${missionTokenOf(other.id, 'otherMission')}` },
  readerMission: { authorization: `Bearer ${missionTokenOf(reader.id, 'readerMission')}` },
};
type Caller = keyof typeof CALLERS;

const delivered: { missionId: string; text: string }[] = [];
const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerKanbanPipelineRoutes(app);
registerKanbanStepTemplateRoutes(app);
registerKanbanProposalRoutes(app);
registerLayoutProposalRoutes(app, { deliver: (missionId, text) => { delivered.push({ missionId, text }); } });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & {
  id?: string; status?: string; code?: string; error?: string;
  issues?: { path: unknown[]; message: string }[]; problems?: { code: string; message: string }[];
  proposal?: Record<string, unknown>; pipeline?: Record<string, unknown>; template?: Record<string, unknown>;
};

async function call(method: string, path: string, as: Caller, body?: unknown): Promise<{ status: number; json: Json; text: string }> {
  const headers: Record<string, string> = { ...CALLERS[as] };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* a non-JSON answer keeps an empty body */ }
  return { status: r.status, json, text };
}

/** code → review (2 rounds) → merge, no doc. */
function steps(): unknown[] {
  return [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    {
      id: 'review', kind: 'review', role: 'review', maxIterations: 2,
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
      on: { pass: 'merge', fail: 'code' },
    },
    {
      id: 'merge', kind: 'merge', role: 'merge', terminal: true,
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    },
  ];
}

/** The steps above, then a job that opens a pull request: a remote write. */
function githubSteps(): unknown[] {
  return [...steps(), { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' }];
}

const name = (what = 'Flow') => `${what} ${randomUUID().slice(0, 8)}`;
const accept = (id: string, as: Caller) => call('POST', `/api/layout/proposals/${id}/resolve`, as, { decision: 'applied' });
const dismiss = (id: string, as: Caller) => call('POST', `/api/layout/proposals/${id}/resolve`, as, { decision: 'dismissed' });
const outcome = (id: string, as: Caller) => call('GET', `/api/kanban/proposals/${id}`, as);
const pipelineCount = () => dbApi.listKanbanPipelines().length;

async function proposePipeline(body: Record<string, unknown>, as: Caller = 'editorMission'): Promise<string> {
  const r = await call('POST', '/api/kanban/pipeline-proposals', as, body);
  assert.equal(r.status, 202, r.text);
  return String(r.json.id);
}

test('a mission proposes a pipeline: checked, shown as a card, nothing stored', async () => {
  const before = pipelineCount();
  const r = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: steps(), rationale: 'Two review rounds.' });
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.status, 'pending');
  assert.equal(pipelineCount(), before, 'a proposal stores no pipeline');
  const row = dbApi.getLayoutProposal(String(r.json.id))!;
  assert.equal(row.kind, 'kanban-pipeline');
  assert.equal(row.owner_user_id, editor.id);
  assert.equal(row.mission_id, missions.get('editorMission'));
  assert.equal(row.note, 'Two review rounds.');
  const payload = JSON.parse(row.payload) as { op: string; proposed: { steps: unknown[] }; expiresAt: number };
  assert.equal(payload.op, 'create');
  assert.equal(payload.proposed.steps.length, 3);
  assert.ok(payload.expiresAt > Date.now());
  // The mission reads it as pending.
  const read = await outcome(String(r.json.id), 'editorMission');
  assert.equal(read.status, 200, read.text);
  assert.equal(read.json.proposal?.status, 'pending');
});

test('a refused proposal names its fields by path and never repeats a value or a key it was sent', async () => {
  const secret = 'sk-live-DO-NOT-ECHO-4242';
  const bad = steps();
  (bad[1] as Record<string, unknown>).kind = secret;
  (bad[0] as Record<string, unknown>)[`x_${secret}`] = 1;
  const before = pipelineCount();
  const r = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: bad, rationale: 'why' });
  assert.equal(r.status, 400, r.text);
  assert.ok(r.json.issues?.some((i) => i.path.join('.').startsWith('steps.1')), r.text);
  assert.ok(!r.text.includes(secret), 'no value sent comes back');
  const unknownKey = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: steps(), rationale: 'why', [secret]: 1 });
  assert.equal(unknownKey.status, 400);
  assert.ok(!unknownKey.text.includes(secret));
  const noRationale = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: steps() });
  assert.equal(noRationale.status, 400);
  assert.deepEqual(noRationale.json.issues?.map((i) => i.path.join('.')), ['rationale']);
  // A graph without a reachable terminal step is refused at proposal time.
  const loop = [{ id: 'code', kind: 'code', role: 'code', on: { pass: 'code' } }];
  assert.equal((await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: loop, rationale: 'why' })).status, 400);
  assert.equal(pipelineCount(), before);
  assert.equal(dbApi.listLayoutProposals({ ownerUserId: editor.id }).filter((p) => p.kind === 'kanban-pipeline').length, 1, 'only the first test\'s card');
});

test('only a mission proposes: a person, the daemon token and anonymous are refused', async () => {
  const body = { name: name(), steps: steps(), rationale: 'why' };
  assert.equal((await call('POST', '/api/kanban/pipeline-proposals', 'anonymous', body)).status, 401);
  assert.equal((await call('POST', '/api/kanban/pipeline-proposals', 'daemon', body)).status, 403);
  assert.equal((await call('POST', '/api/kanban/pipeline-proposals', 'editor', body)).status, 403);
  assert.equal((await call('POST', '/api/kanban/step-proposals', 'editor', { name: 'S', executor: 'agent', kind: 'code', rationale: 'why' })).status, 403);
  // And a mission still never writes a pipeline itself.
  assert.equal((await call('POST', '/api/kanban/pipelines', 'editorMission', { name: name(), steps: steps() })).status, 403);
  assert.equal((await call('POST', '/api/kanban/steps', 'editorMission', { name: 'S', executor: 'agent', kind: 'code' })).status, 403);
});

test('accepting is a person\'s session: anonymous 401, tokens 403, another account 404; the person owns what is created', async () => {
  const pipelineName = name('Forge flow');
  const id = await proposePipeline({ name: pipelineName, steps: githubSteps(), rationale: 'Land through a pull request.' });
  assert.equal((await accept(id, 'anonymous')).status, 401);
  assert.equal((await accept(id, 'daemon')).status, 403);
  assert.equal((await accept(id, 'editorMission')).status, 403);
  assert.equal((await accept(id, 'other')).status, 404);
  assert.equal(dbApi.getLayoutProposal(id)?.status, 'pending');
  const ok = await accept(id, 'editor');
  assert.equal(ok.status, 200, ok.text);
  const stored = dbApi.listKanbanPipelines().find((p) => p.name === pipelineName);
  assert.ok(stored, 'the pipeline is stored once accepted');
  assert.equal(stored.owner_user_id, editor.id);
  assert.equal(stored.version, 1);
  const def = JSON.parse(stored.definition) as { remoteWrites?: { userId: string | null; name: string; steps: string[] } };
  assert.equal(def.remoteWrites?.userId, editor.id, 'the person who accepted allowed the remote writes');
  assert.equal(def.remoteWrites?.name, 'Editor Person');
  assert.deepEqual(def.remoteWrites?.steps, ['pr']);
  // Decided once; the agent heard it and reads the outcome.
  assert.equal((await accept(id, 'editor')).status, 409);
  assert.ok(delivered.some((d) => d.missionId === missions.get('editorMission') && /accepted your Kanban pipeline proposal/.test(d.text)));
  const read = await outcome(id, 'editorMission');
  assert.equal(read.json.proposal?.status, 'accepted');
  assert.deepEqual(read.json.proposal?.result, { id: stored.id, version: 1 });
  assert.equal((await outcome(id, 'otherMission')).status, 404, 'another mission does not read it');
  assert.equal((await outcome(id, 'other')).status, 404, 'nor another person');
  assert.equal((await outcome(id, 'editor')).status, 200, 'the person it was proposed to does');
});

test('accepting needs the person\'s own kanban-pipelines:manage', async () => {
  const pipelineName = name();
  const id = await proposePipeline({ name: pipelineName, steps: steps(), rationale: 'why' }, 'readerMission');
  const r = await accept(id, 'reader');
  // A right the person lacks, not a stale card: 403, nothing claimed.
  assert.equal(r.status, 403, r.text);
  assert.equal(r.json.error, 'forbidden');
  assert.equal(r.json.problems?.[0]?.code, 'forbidden');
  assert.equal(dbApi.getLayoutProposal(id)?.status, 'pending');
  assert.equal(dbApi.listKanbanPipelines().some((p) => p.name === pipelineName), false);
  // Granted since, the same card is accepted.
  grantTestPermissions(dbApi, reader.id, [KANBAN_PIPELINES_MANAGE]);
  assert.equal((await accept(id, 'reader')).status, 200);
  assert.equal(dbApi.listKanbanPipelines().some((p) => p.name === pipelineName), true);
});

test('a new pipeline is stored under the id its card showed; a taken one answers 409 and stays pending', async () => {
  const pipelineName = name('Same name');
  const first = await proposePipeline({ name: pipelineName, steps: steps(), rationale: 'why' });
  const second = await proposePipeline({ name: pipelineName, steps: steps(), rationale: 'why again' });
  const shown = (id: string) => (JSON.parse(dbApi.getLayoutProposal(id)!.payload) as { proposed: { id: string } }).proposed.id;
  assert.equal(shown(first), shown(second), 'nothing stored yet: both derive the same id');
  assert.equal((await accept(first, 'editor')).status, 200);
  assert.equal(dbApi.getKanbanPipeline(shown(first))?.name, pipelineName, 'stored under the id the card showed');
  const refused = await accept(second, 'editor');
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.problems?.[0]?.code, 'id_taken');
  assert.equal(dbApi.getLayoutProposal(second)?.status, 'pending');
  assert.equal(dbApi.listKanbanPipelines().filter((p) => p.name === pipelineName).length, 1);
});

test('a change proposed from a version that moved answers 409 on accept; from the current one it applies', async () => {
  const created = await call('POST', '/api/kanban/pipelines', 'editor', { name: name(), steps: steps() });
  assert.equal(created.status, 201, created.text);
  const pid = String(created.json.pipeline?.id);
  // Proposing from a version that is not the stored one is refused at once.
  const early = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { pipeline_id: pid, version: 7, name: 'Renamed', rationale: 'why' });
  assert.equal(early.status, 409, early.text);
  // A change needs its version.
  assert.equal((await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { pipeline_id: pid, name: 'Renamed', rationale: 'why' })).status, 400);
  const stale = await proposePipeline({ pipeline_id: pid, version: 1, name: 'Renamed by the agent', rationale: 'A clearer name.' });
  const payload = JSON.parse(dbApi.getLayoutProposal(stale)!.payload) as { before: { name: string }; proposed: { name: string; version: number } };
  assert.equal(payload.before.name, String(created.json.pipeline?.name), 'the card compares with the current version');
  assert.equal(payload.proposed.name, 'Renamed by the agent');
  assert.equal((await call('PATCH', `/api/kanban/pipelines/${pid}`, 'editor', { name: 'Renamed by hand', version: 1 })).status, 200);
  const refused = await accept(stale, 'editor');
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.problems?.[0]?.code, 'stale_version');
  assert.equal(dbApi.getKanbanPipeline(pid)?.name, 'Renamed by hand');
  assert.equal(dbApi.getLayoutProposal(stale)?.status, 'pending');
  const fresh = await proposePipeline({ pipeline_id: pid, version: 2, name: 'Renamed by the agent', rationale: 'A clearer name.' });
  assert.equal((await accept(fresh, 'editor')).status, 200);
  assert.equal(dbApi.getKanbanPipeline(pid)?.name, 'Renamed by the agent');
  assert.equal(dbApi.getKanbanPipeline(pid)?.version, 3);
  // Someone else's pipeline is not found for this mission.
  const theirs = await call('POST', '/api/kanban/pipelines', 'other', { name: name(), steps: steps() });
  const foreign = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission',
    { pipeline_id: String(theirs.json.pipeline?.id), version: 1, name: 'Mine now', rationale: 'why' });
  assert.equal(foreign.status, 404, foreign.text);
  // A built-in is read-only: duplicate it instead.
  const builtin = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { pipeline_id: 'full', version: 1, name: 'Mine', rationale: 'why' });
  assert.equal(builtin.status, 403, builtin.text);
});

test('a proposal carries the pipeline\'s landing: checked, shown, stored on accept, removed by null', async () => {
  const wrong = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission',
    { name: name(), steps: steps(), landing: { branch: 'target', finish: 'keep' }, rationale: 'why' });
  assert.equal(wrong.status, 400, wrong.text);
  assert.deepEqual(wrong.json.issues?.map((i) => i.path.join('.')), ['landing.finish']);
  const id = await proposePipeline({ name: name(), steps: steps(), landing: { branch: 'job', finish: 'keep' }, rationale: 'Kept on its branch.' });
  const payload = JSON.parse(dbApi.getLayoutProposal(id)!.payload) as { proposed: { id: string; landing?: unknown } };
  assert.deepEqual(payload.proposed.landing, { branch: 'job', finish: 'keep' });
  assert.equal((await accept(id, 'editor')).status, 200);
  const pid = payload.proposed.id;
  assert.deepEqual(JSON.parse(dbApi.getKanbanPipeline(pid)!.definition).landing, { branch: 'job', finish: 'keep' });
  // A change of the landing alone is a change; null removes it.
  const removal = await proposePipeline({ pipeline_id: pid, version: 1, landing: null, rationale: 'Follow the project.' });
  assert.equal((await accept(removal, 'editor')).status, 200);
  assert.equal('landing' in JSON.parse(dbApi.getKanbanPipeline(pid)!.definition), false);
});

test('a proposal expires: the mission reads it so, and it is no longer accepted', async () => {
  const pipelineName = name();
  const id = await proposePipeline({ name: pipelineName, steps: steps(), rationale: 'why' });
  const row = dbApi.getLayoutProposal(id)!;
  const payload = { ...(JSON.parse(row.payload) as Record<string, unknown>), expiresAt: Date.now() - 1 };
  db.prepare('UPDATE layout_proposals SET payload = ? WHERE id = ?').run(JSON.stringify(payload), id);
  assert.equal((await outcome(id, 'editorMission')).json.proposal?.status, 'expired');
  const r = await accept(id, 'editor');
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.problems?.[0]?.code, 'expired');
  assert.equal(dbApi.listKanbanPipelines().some((p) => p.name === pipelineName), false);
  // Dismissing it still closes the card.
  assert.equal((await dismiss(id, 'editor')).status, 200);
  assert.equal((await outcome(id, 'editorMission')).json.proposal?.status, 'dismissed');
});

test('a dismissed proposal stores nothing and the agent is told', async () => {
  const pipelineName = name();
  const id = await proposePipeline({ name: pipelineName, steps: steps(), rationale: 'why' });
  assert.equal((await dismiss(id, 'editorMission')).status, 403);
  assert.equal((await dismiss(id, 'editor')).status, 200);
  assert.equal(dbApi.listKanbanPipelines().some((p) => p.name === pipelineName), false);
  assert.ok(delivered.some((d) => /dismissed your Kanban pipeline proposal/.test(d.text)));
  assert.equal((await outcome(id, 'editorMission')).json.proposal?.status, 'dismissed');
});

test('step templates: proposed new or changed, created by the person who accepts', async () => {
  const templateName = name('Audit');
  const body = {
    name: templateName, executor: 'agent', kind: 'review', instructions: 'Look for secrets.',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  };
  const r = await call('POST', '/api/kanban/step-proposals', 'editorMission', { ...body, rationale: 'A security pass.' });
  assert.equal(r.status, 202, r.text);
  const id = String(r.json.id);
  assert.equal(dbApi.getLayoutProposal(id)?.kind, 'kanban-step');
  assert.equal(dbApi.listKanbanStepTemplates().some((tpl) => tpl.name === templateName), false, 'nothing stored yet');
  assert.equal((await accept(id, 'editorMission')).status, 403);
  assert.equal((await accept(id, 'editor')).status, 200);
  const stored = dbApi.listKanbanStepTemplates().find((tpl) => tpl.name === templateName);
  assert.ok(stored);
  assert.equal(stored.owner_user_id, editor.id);
  // A change from its version: a new version once accepted; from a stale one, 409.
  const change = await call('POST', '/api/kanban/step-proposals', 'editorMission',
    { template_id: stored.id, version: 1, instructions: 'Look for secrets and tokens.', rationale: 'Tokens too.' });
  assert.equal(change.status, 202, change.text);
  const stale = await call('POST', '/api/kanban/step-proposals', 'editorMission',
    { template_id: stored.id, version: 1, description: 'Security.', rationale: 'A description.' });
  assert.equal((await accept(String(change.json.id), 'editor')).status, 200);
  assert.equal(dbApi.getKanbanStepTemplate(stored.id)?.version, 2);
  const refused = await accept(String(stale.json.id), 'editor');
  assert.equal(refused.status, 409);
  assert.equal(refused.json.problems?.[0]?.code, 'stale_version');
  // A built-in template is read-only, and an invalid one is refused by path.
  assert.equal((await call('POST', '/api/kanban/step-proposals', 'editorMission', { template_id: 'review', version: 1, instructions: 'x', rationale: 'why' })).status, 403);
  const invalid = await call('POST', '/api/kanban/step-proposals', 'editorMission', { name: 'Bad', executor: 'robot', rationale: 'why' });
  assert.equal(invalid.status, 400, invalid.text);
  assert.ok(invalid.json.issues?.some((i) => i.path[0] === 'executor'));
});

test('a refusal never repeats a schema-valid id it was sent: graph issues, a taken id, a moved version', async () => {
  // Valid ids, refused by the graph rules: a transition into a job step (whose
  // editor message quotes the target), on a step the routes label by its id.
  const entry = 'zz-marker-entry';
  const job = 'zz-marker-job';
  const graph = [
    { id: entry, kind: 'code', role: 'code', on: { pass: job } },
    ...steps().slice(1),
    { id: job, kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' },
  ];
  const r = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { name: name(), steps: graph, rationale: 'why' });
  assert.equal(r.status, 400, r.text);
  assert.ok(r.json.issues?.some((i) => i.path.join('.') === 'steps.0.on.pass'), r.text);
  assert.ok(!r.text.includes('zz-marker'), r.text);
  assert.ok(r.json.issues?.some((i) => i.message.includes('"(value)"')), 'the quoted target is masked, the message kept');
  // An explicit id already stored is refused at proposal time: no card that cannot be accepted.
  const taken = 'zz-marker-taken';
  assert.equal((await call('POST', '/api/kanban/pipelines', 'editor', { id: taken, name: name(), steps: steps() })).status, 201);
  const cards = dbApi.listLayoutProposals({ ownerUserId: editor.id }).length;
  const collision = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { id: taken, name: name(), steps: steps(), rationale: 'why' });
  assert.equal(collision.status, 409, collision.text);
  assert.equal(collision.json.code, 'kanban_proposal_id_taken');
  assert.ok(!collision.text.includes('zz-marker'), collision.text);
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: taken, name: 'Taken', executor: 'agent', kind: 'code' })).status, 201);
  const stepCollision = await call('POST', '/api/kanban/step-proposals', 'editorMission', { id: taken, name: 'Mine', executor: 'agent', kind: 'code', rationale: 'why' });
  assert.equal(stepCollision.status, 409, stepCollision.text);
  assert.ok(!stepCollision.text.includes('zz-marker'), stepCollision.text);
  assert.equal(dbApi.listLayoutProposals({ ownerUserId: editor.id }).length, cards, 'no card for a refused proposal');
  // A version that is not the stored one: neither the id nor the versions come back.
  const moved = await call('POST', '/api/kanban/pipeline-proposals', 'editorMission', { pipeline_id: taken, version: 917, name: 'Renamed', rationale: 'why' });
  assert.equal(moved.status, 409, moved.text);
  assert.ok(!moved.text.includes('zz-marker') && !moved.text.includes('917'), moved.text);
});

test('a change never applies to a record deleted and created again under its id at the same version', async () => {
  const pid = 'zz-recreated-flow';
  assert.equal((await call('POST', '/api/kanban/pipelines', 'editor', { id: pid, name: 'Original', steps: steps() })).status, 201);
  const proposal = await proposePipeline({ pipeline_id: pid, version: 1, name: 'Renamed by the agent', rationale: 'why' });
  const payload = JSON.parse(dbApi.getLayoutProposal(proposal)!.payload) as { baseCreatedAt: number; baseFingerprint: string };
  assert.equal(payload.baseCreatedAt, dbApi.getKanbanPipeline(pid)?.created_at, 'the card knows which record it was shown');
  assert.equal(typeof payload.baseFingerprint, 'string');
  assert.equal((await call('DELETE', `/api/kanban/pipelines/${pid}`, 'editor')).status, 200);
  assert.equal((await call('POST', '/api/kanban/pipelines', 'editor', { id: pid, name: 'Replacement', steps: githubSteps() })).status, 201);
  assert.equal(dbApi.getKanbanPipeline(pid)?.version, 1, 'the replacement is at version 1 too');
  const refused = await accept(proposal, 'editor');
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.problems?.[0]?.code, 'stale_version');
  assert.equal(dbApi.getKanbanPipeline(pid)?.name, 'Replacement', 'the replacement is untouched');
  assert.equal(dbApi.getLayoutProposal(proposal)?.status, 'pending');

  const tid = 'zz-recreated-step';
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Original', executor: 'agent', kind: 'code' })).status, 201);
  const change = await call('POST', '/api/kanban/step-proposals', 'editorMission', { template_id: tid, version: 1, instructions: 'Agent text.', rationale: 'why' });
  assert.equal(change.status, 202, change.text);
  assert.equal((await call('DELETE', `/api/kanban/steps/${tid}`, 'editor')).status, 200);
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Replacement', executor: 'agent', kind: 'code', instructions: 'Not the original.' })).status, 201);
  const stepRefused = await accept(String(change.json.id), 'editor');
  assert.equal(stepRefused.status, 409, stepRefused.text);
  assert.equal(stepRefused.json.problems?.[0]?.code, 'stale_version');
  assert.equal(dbApi.getKanbanStepTemplate(tid)?.version, 1);
  assert.equal(dbApi.getKanbanStepTemplate(tid)?.name, 'Replacement');
});

/** The steps above with the first one taken from a step template, by its bare id. */
function templatedSteps(templateId: string): unknown[] {
  const [, ...rest] = steps();
  return [{ id: 'code', template: templateId, on: { pass: 'review' } }, ...rest];
}

test('what the person accepts is what the card showed: a template reference is pinned to the version resolved', async () => {
  const tid = 'zz-pinned-step';
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Pinned', executor: 'agent', kind: 'code', instructions: 'First.' })).status, 201);
  const proposal = await proposePipeline({ name: name('Pinned'), steps: templatedSteps(tid), rationale: 'Reuse the step.' });
  const payload = JSON.parse(dbApi.getLayoutProposal(proposal)!.payload) as {
    body: { steps: { template?: string }[] }; proposed: { steps: { template?: string; instructions?: string }[] };
  };
  assert.equal(payload.body.steps[0]?.template, `${tid}@1`, 'the body stores the pinned reference');
  assert.equal(payload.proposed.steps[0]?.template, `${tid}@1`, 'the card previews the pinned definition');
  // A new version published before the click changes nothing.
  assert.equal((await call('PATCH', `/api/kanban/steps/${tid}`, 'editor', { version: 1, instructions: 'Second.' })).status, 200);
  assert.equal(dbApi.getKanbanStepTemplate(tid)?.version, 2);
  const accepted = await accept(proposal, 'editor');
  assert.equal(accepted.status, 200, accepted.text);
  const stored = dbApi.listKanbanPipelines().find((p) => (JSON.parse(p.definition) as { steps: { template?: string }[] }).steps[0]?.template?.startsWith(tid));
  assert.ok(stored, 'the pipeline is stored');
  const def = JSON.parse(stored.definition) as { steps: { template?: string; instructions?: string }[] };
  assert.equal(def.steps[0]?.template, `${tid}@1`);
  assert.equal(def.steps[0]?.instructions, 'First.');
});

test('a pinned template deleted and created again under its id since: accepting answers 409 and the card stays pending', async () => {
  const tid = 'zz-pinned-recreated';
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Original', executor: 'agent', kind: 'code', instructions: 'First.' })).status, 201);
  const before = pipelineCount();
  const proposal = await proposePipeline({ name: name('Recreated'), steps: templatedSteps(tid), rationale: 'Reuse the step.' });
  assert.equal((await call('DELETE', `/api/kanban/steps/${tid}`, 'editor')).status, 200);
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Replacement', executor: 'agent', kind: 'code', instructions: 'Other.' })).status, 201);
  assert.equal(dbApi.getKanbanStepTemplate(tid)?.version, 1, 'the replacement is at version 1 too');
  const refused = await accept(proposal, 'editor');
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.problems?.[0]?.code, 'stale_version');
  assert.equal(dbApi.getLayoutProposal(proposal)?.status, 'pending');
  assert.equal(pipelineCount(), before, 'nothing stored');

  // Deleted and not created again: the same answer.
  const gone = 'zz-pinned-gone';
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: gone, name: 'Gone', executor: 'agent', kind: 'code' })).status, 201);
  const second = await proposePipeline({ name: name('Gone'), steps: templatedSteps(gone), rationale: 'Reuse the step.' });
  assert.equal((await call('DELETE', `/api/kanban/steps/${gone}`, 'editor')).status, 200);
  const goneRefused = await accept(second, 'editor');
  assert.equal(goneRefused.status, 409, goneRefused.text);
  assert.equal(goneRefused.json.problems?.[0]?.code, 'stale_version');
});

/** Lets the clock move on, so a record created again never shares its creation date. */
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });

test('a save naming the record it was made from (expectedCreatedAt) is refused once that record was replaced; without it, unchanged', async () => {
  const pid = 'zz-expected-flow';
  const created = await call('POST', '/api/kanban/pipelines', 'editor', { id: pid, name: 'Original', steps: steps() });
  assert.equal(created.status, 201, created.text);
  const createdAt = dbApi.getKanbanPipeline(pid)!.created_at;
  // The record it was made from: the save goes through.
  const same = await call('PATCH', `/api/kanban/pipelines/${pid}`, 'editor', { name: 'Renamed', version: 1, expectedCreatedAt: createdAt });
  assert.equal(same.status, 200, same.text);
  assert.equal((await call('DELETE', `/api/kanban/pipelines/${pid}`, 'editor')).status, 200);
  await tick();
  assert.equal((await call('POST', '/api/kanban/pipelines', 'editor', { id: pid, name: 'Replacement', steps: steps() })).status, 201);
  const replaced = await call('PATCH', `/api/kanban/pipelines/${pid}`, 'editor', { name: 'From the old one', version: 1, expectedCreatedAt: createdAt });
  assert.equal(replaced.status, 409, replaced.text);
  assert.equal(dbApi.getKanbanPipeline(pid)?.name, 'Replacement');
  // Without the field, a save behaves as before.
  assert.equal((await call('PATCH', `/api/kanban/pipelines/${pid}`, 'editor', { name: 'Plain save', version: 1 })).status, 200);

  const tid = 'zz-expected-step';
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Original', executor: 'agent', kind: 'code' })).status, 201);
  const tplCreatedAt = dbApi.getKanbanStepTemplate(tid)!.created_at;
  assert.equal((await call('PATCH', `/api/kanban/steps/${tid}`, 'editor', { version: 1, instructions: 'v2', expectedCreatedAt: tplCreatedAt })).status, 200);
  // A later version keeps the first one's creation date.
  assert.equal((await call('PATCH', `/api/kanban/steps/${tid}`, 'editor', { version: 2, instructions: 'v3', expectedCreatedAt: tplCreatedAt })).status, 200);
  assert.equal((await call('DELETE', `/api/kanban/steps/${tid}`, 'editor')).status, 200);
  await tick();
  assert.equal((await call('POST', '/api/kanban/steps', 'editor', { id: tid, name: 'Replacement', executor: 'agent', kind: 'code' })).status, 201);
  const stepReplaced = await call('PATCH', `/api/kanban/steps/${tid}`, 'editor', { version: 1, instructions: 'From the old one', expectedCreatedAt: tplCreatedAt });
  assert.equal(stepReplaced.status, 409, stepReplaced.text);
  assert.equal(dbApi.getKanbanStepTemplate(tid)?.version, 1);
  assert.equal((await call('PATCH', `/api/kanban/steps/${tid}`, 'editor', { version: 1, instructions: 'Plain save' })).status, 200);
});
