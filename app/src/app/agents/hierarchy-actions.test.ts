/**
 * A move of the Agents page is two daemon calls. When the second one (taking
 * the hand-set manager away) fails, the first one is put back: a refused move
 * must not leave the agent in its new project, or the project in its new pole.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPlan, type MoveSnapshot } from './hierarchy-actions';

type Call = { method: string; url: string; body: unknown };

/** Replaces fetch for one test: `refuse` names the calls the daemon rejects. */
function daemon(refuse: (call: Call) => boolean): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    const call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return refuse(call)
      ? new Response(JSON.stringify({ error: 'refused' }), { status: 500, headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const before: MoveSnapshot = { reportsTo: 'pilot', projectPole: 'Perso', project: 'blog' };
const clearsManager = (c: Call) => (c.body as { reports_to?: unknown } | undefined)?.reports_to === null;

test('an agent whose manager cannot be cleared goes back to its project', async () => {
  const d = daemon(clearsManager);
  try {
    const result = await applyPlan({ kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: true }, before);
    assert.equal(result.error, 'refused');
    assert.equal(result.undo, undefined);
    assert.deepEqual(d.calls.map((c) => c.body), [{ project: 'shop' }, { reports_to: null }, { project: 'blog' }]);
    assert.ok(d.calls.every((c) => c.method === 'PATCH' && c.url === '/api/ui/agents/free/config'));
  } finally {
    d.restore();
  }
});

test('a project whose lead keeps its manager goes back to its pole', async () => {
  const d = daemon(clearsManager);
  try {
    const plan = { kind: 'moveProject', agent: 'shop.main', project: 'shop', pole: { slug: 'lab', name: 'Lab' }, clearReportsTo: true } as const;
    const result = await applyPlan(plan, before);
    assert.equal(result.error, 'refused');
    assert.deepEqual(d.calls.map((c) => [c.method, c.url, c.body]), [
      ['PUT', '/api/ui/projects/shop/meta', { workspace: 'Lab' }],
      ['PATCH', '/api/ui/agents/shop.main/config', { reports_to: null }],
      ['PUT', '/api/ui/projects/shop/meta', { workspace: 'Perso' }],
    ]);
  } finally {
    d.restore();
  }
});

test('a rollback that fails too is said along with the first error', async () => {
  const d = daemon((c) => clearsManager(c) || (c.body as { project?: unknown }).project === 'blog');
  try {
    const result = await applyPlan({ kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: true }, before);
    assert.equal(result.error, 'refused (refused)');
  } finally {
    d.restore();
  }
});

test('a move that goes through rolls nothing back and can be undone', async () => {
  const d = daemon(() => false);
  try {
    const result = await applyPlan({ kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: true }, before);
    assert.equal(result.error, null);
    assert.equal(d.calls.length, 2);
    assert.equal(await result.undo?.(), null);
    assert.deepEqual(d.calls.slice(2).map((c) => c.body), [{ project: 'blog' }, { reports_to: 'pilot' }]);
  } finally {
    d.restore();
  }
});
