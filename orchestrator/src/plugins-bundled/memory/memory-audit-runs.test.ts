/**
 * The memory page's latest passes: `GET /api/memory/audit?view=runs` reads
 * the same window of lines as the plain journal, drops the same lines the
 * caller may not see, then sums them up per pass. Its answer is what the page
 * computed from the plain journal, without each line's text and rationale.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { MemoryAuditRow } from '../../db.js';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { createProject } = await import('../../projects.js');
const { removeMemoryRule } = await import('../../memory-queries.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createProjectSharingGate } = await import('../../users/sharing-gate.js');
const { registerRoutes } = await import('./routes.js');
const { summarizeAuditRuns } = await import('./audit-runs.js');

const root = createTestAccount(dbApi, { email: 'memory-runs-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alex = createTestAccount(dbApi, { email: 'memory-runs-alex@test.local', name: 'Alex', passwordHash: 'unused' });
grantTestPermissions(dbApi, alex.id, ['agents:read']);

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-memory-runs-${name}-`)));
createProject('sable', { name: 'Sable', cwd: folder('sable') });
createProject('prune', { name: 'Prune', cwd: folder('prune') });
mkdirSync(join(AGENTS_DIR, 'prune.coder'), { recursive: true });
writeFileSync(join(AGENTS_DIR, 'prune.coder', 'config.json'), JSON.stringify({ project: 'prune' }));

/** One journal line at a chosen time. */
function line(ts: number, runId: string | null, action: string, place: { project?: string; agent?: string } = {}, ruleId?: number) {
  const real = Date.now;
  Date.now = () => ts;
  try {
    dbApi.logMemoryAudit({ runId, project: place.project ?? null, agent: place.agent ?? null, action, ruleId: ruleId ?? null,
      candidateText: `a long wording of the decision ${'x'.repeat(300)}`, rationale: `why the curator chose it ${'y'.repeat(150)}` });
  } finally { Date.now = real; }
}

// Newest first: a pass on Prune that Alex may not see, then two passes at the
// same time, a pass whose rule was deleted since (the deletion writes a line
// of no pass), an agent of Prune's pass, then 16 passes of 26 lines, the
// oldest of them cut by the 400-line window, and an old pass past the window.
for (let i = 0; i < 3; i += 1) line(9_000, 'hidden', 'new', { project: 'prune' });
line(8_000, 'tie-a', 'merge', { project: 'sable' });
line(8_000, 'tie-b', 'reject');
const gone = dbApi.insertRule({ scope: 'project', project: 'sable', kind: 'pitfall', text: 'a rule deleted since' });
line(7_000, 'deleted', 'new', { project: 'sable' }, gone);
{
  const real = Date.now;
  Date.now = () => 6_900;
  try { removeMemoryRule(gone, 'test'); } finally { Date.now = real; }
}
line(6_500, 'agent-pass', 'supersede', { agent: 'prune.coder' });
for (let run = 0; run < 16; run += 1) {
  for (let i = 0; i < 26; i += 1) line(6_000 - run * 100 - i, `bulk-${run}`, i % 3 === 0 ? 'merge' : 'new', run % 2 ? { project: 'sable' } : {});
}
line(10, 'past-window', 'new');

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  alex: () => ({ kind: 'session', user: alex, isSuperadmin: false }),
};

type Call = (path: string, who: string) => Promise<{ status: number; json: Record<string, unknown>; bytes: number }>;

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
    await fn(async (path, who) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-test-who': who } });
      const text = await res.text();
      return { status: res.status, json: JSON.parse(text) as Record<string, unknown>, bytes: Buffer.byteLength(text) };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** What the memory page computes from the plain journal (its fallback). */
function pageSummary(rows: MemoryAuditRow[]) {
  const byRun = new Map<string | null, { runId: string | null; ts: number; project: string | null; counts: Record<string, number>; total: number }>();
  for (const row of rows) {
    let s = byRun.get(row.run_id);
    if (!s) { s = { runId: row.run_id, ts: row.ts, project: row.project, counts: {}, total: 0 }; byRun.set(row.run_id, s); }
    s.ts = Math.max(s.ts, row.ts);
    s.counts[row.action] = (s.counts[row.action] ?? 0) + 1;
    s.total += 1;
  }
  return [...byRun.values()].sort((a, b) => b.ts - a.ts).slice(0, 12);
}

async function both(call: Call, who: string) {
  const plain = await call('/api/memory/audit?limit=400', who);
  const runs = await call('/api/memory/audit?limit=400&view=runs', who);
  assert.equal(plain.status, 200, who);
  assert.equal(runs.status, 200, who);
  return { plain, runs, audit: plain.json.audit as MemoryAuditRow[], summary: runs.json.runs as ReturnType<typeof pageSummary> };
}

test('the plain journal keeps its window of 400 newest lines, then drops what the caller may not see', async () => {
  await withServer(async (call) => {
    const all = (await call('/api/memory/audit?limit=400', 'root')).json.audit as MemoryAuditRow[];
    assert.equal(all.length, 400);
    assert.ok(!all.some((row) => row.run_id === 'past-window'));
    // The oldest bulk pass is cut by the window: 26 lines, 2 inside.
    assert.equal(all.filter((row) => row.run_id === 'bulk-15').length, 2);
    assert.equal(all.find((row) => row.run_id === 'deleted')?.rule_deleted, 1);
  });
});

test('summary and journal agree before the install goes members-only', async () => {
  await withServer(async (call) => {
    for (const who of ['root', 'alex']) {
      const { audit, summary } = await both(call, who);
      assert.deepEqual(summary, pageSummary(audit), who);
      assert.deepEqual(summary.slice(0, 6).map((s) => s.runId), ['hidden', 'tie-a', 'tie-b', 'deleted', null, 'agent-pass'], who);
      assert.equal(summary.length, 12, who);
    }
  });
});

test('with project sharing, the summary drops the same lines as the journal, after the same window', async () => {
  registerProjectMembershipSource('memory-runs-team', (userId) => (userId === alex.id ? [{ project: 'sable', role: 'reader' }] : []));
  await withServer(async (call) => {
    const alexs = await both(call, 'alex');
    assert.deepEqual(alexs.summary, pageSummary(alexs.audit));
    const ids = alexs.summary.map((s) => s.runId);
    assert.ok(!ids.includes('hidden'));
    assert.ok(!ids.includes('agent-pass'));
    assert.deepEqual(ids.slice(0, 4), ['tie-a', 'tie-b', 'deleted', null]);
    // The hidden lines still took their place in the window: no line past it comes in.
    assert.ok(!alexs.audit.some((row) => row.run_id === 'past-window'));
    const roots = await both(call, 'root');
    assert.deepEqual(roots.summary, pageSummary(roots.audit));
    assert.equal(roots.summary[0]?.runId, 'hidden');
  });
});

test('the summary carries a pass per line group, not the lines: a few hundred bytes for 400 lines', async () => {
  await withServer(async (call) => {
    const { plain, runs } = await both(call, 'root');
    assert.ok(plain.bytes > 150_000, `journal ${plain.bytes} bytes`);
    assert.ok(runs.bytes < 3_000, `summary ${runs.bytes} bytes`);
  });
});

test('a pass is summed up from its lines, newest first, at most twelve', () => {
  const row = (id: number, ts: number, run: string | null, action: string, project: string | null = null) =>
    ({ id, ts, run_id: run, scope: null, project, agent: null, action, rule_id: null, target_rule_id: null, candidate_text: null, rationale: null, reverted: 0 }) as MemoryAuditRow;
  assert.deepEqual(summarizeAuditRuns([]), []);
  const rows = [row(1, 50, 'a', 'new', 'sable'), row(2, 50, null, 'merge'), row(3, 40, 'a', 'merge', 'prune'), row(4, 30, 'a', 'new')];
  // As the page receives it: through JSON (the counts carry no prototype).
  const sent = (summaries: ReturnType<typeof summarizeAuditRuns>) => JSON.parse(JSON.stringify(summaries)) as unknown;
  assert.deepEqual(sent(summarizeAuditRuns(rows)), [
    { runId: 'a', ts: 50, project: 'sable', counts: { new: 2, merge: 1 }, total: 3 },
    { runId: null, ts: 50, project: null, counts: { merge: 1 }, total: 1 },
  ]);
  const many = Array.from({ length: 20 }, (_, i) => row(i, 100 - i, `r${i}`, 'new'));
  assert.deepEqual(summarizeAuditRuns(many).map((s) => s.runId), many.slice(0, 12).map((r) => r.run_id));
  // An action named like an Object member counts as any other name.
  const odd = summarizeAuditRuns([row(1, 10, 'x', '__proto__'), row(2, 9, 'x', '__proto__'), row(3, 8, 'x', 'constructor')]);
  assert.equal(odd[0]?.counts['__proto__'], 2);
  assert.equal(odd[0]?.counts['constructor'], 1);
  assert.equal(odd[0]?.total, 3);
  assert.equal((JSON.parse(JSON.stringify(odd)) as typeof odd)[0]?.counts['__proto__'], 2, 'and the page reads it back');
});
