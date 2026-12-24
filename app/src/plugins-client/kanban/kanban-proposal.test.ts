/**
 * An agent's proposal of a Kanban pipeline or step template, on its card in
 * the conversation: the payload read as the daemon stores it, what a change
 * differs in, the unsaved draft "Open in the editor" hands over (once), and
 * the card itself — the read-only canvas with its arrows and visit budgets,
 * the steps' runners and models, the remote writes, Create / Apply / Open in
 * the editor / Dismiss, and Create claiming through the resolve route only
 * (the daemon stores it; the browser writes nothing).
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { toast } from 'sonner';
import { waitUntil } from '../../lib/test-wait';
import type { LayoutProposalView } from '@/lib/layout-proposals';
import {
  baseReplaced, fallbackLabel, parseKanbanProposal, pipelineDiff, templateDiff, type PipelineProposal, type TemplateProposal,
} from './kanban-proposal-model';
import { handOff, handoffHref, takeHandoff } from './proposal-handoff';

const REVIEW = {
  id: 'review', kind: 'review', role: 'review', scope: 'part', createdBy: 'daemon', terminal: false, maxIterations: 3, maxVisits: 2,
  instructions: '', output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
  proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], on: { pass: 'merge', fail: 'code' },
};
const STEPS = [
  { id: 'code', kind: 'code', role: 'code', scope: 'part', createdBy: 'daemon', terminal: false, maxIterations: 3, instructions: '', output: {}, proof: [], on: { pass: 'review' }, model: 'big-model', backend: 'claude' },
  REVIEW,
  {
    id: 'merge', kind: 'merge', role: 'merge', scope: 'part', createdBy: 'daemon', terminal: true, maxIterations: 3, instructions: '',
    output: { merged_sha: { type: 'git_sha', required: true } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }], on: {},
  },
  { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot', terminal: false, maxIterations: 3, instructions: '', output: {}, proof: [], on: {} },
];

function pipelinePayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    target: 'pipeline', op: 'create', id: null, baseVersion: null, body: {},
    proposed: { id: 'careful', name: 'Careful', version: 1, builtin: false, steps: STEPS },
    before: null, remoteSteps: ['pr'], rationale: 'Two reviews.', expiresAt: Date.now() + 60_000, ...over,
  };
}

const TEMPLATE = {
  id: 'audit', name: 'Audit', version: 1, builtin: false, executor: 'agent', kind: 'review', runner: { role: 'review' },
  description: '', instructions: 'Look for secrets.', output: REVIEW.output, proof: REVIEW.proof, capabilities: ['none'],
};

function templatePayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    target: 'step', op: 'update', id: 'audit', baseVersion: 1, body: {}, proposed: { ...TEMPLATE, version: 2, instructions: 'Secrets and tokens.' },
    before: TEMPLATE, remoteSteps: [], rationale: 'Tokens too.', expiresAt: Date.now() + 60_000, ...over,
  };
}

test('the payload is read as the daemon stores it; anything else is not a proposal', () => {
  const p = parseKanbanProposal(pipelinePayload()) as PipelineProposal;
  assert.equal(p.target, 'pipeline');
  assert.equal(p.proposed.steps.length, 4);
  assert.deepEqual(p.remoteSteps, ['pr']);
  const s = parseKanbanProposal(templatePayload()) as TemplateProposal;
  assert.equal(s.target, 'step');
  assert.equal(s.before?.instructions, 'Look for secrets.');
  assert.equal(parseKanbanProposal(null), null);
  assert.equal(parseKanbanProposal({ ...pipelinePayload(), op: 'delete' }), null);
  assert.equal(parseKanbanProposal({ ...pipelinePayload(), proposed: { id: 'x' } }), null);
  assert.equal(parseKanbanProposal({ ...templatePayload(), proposed: { ...TEMPLATE, executor: 'robot' } }), null);
});

test('a change says what differs, step by step or field by field', () => {
  const after = { name: 'Careful too', steps: [STEPS[0]!, { ...REVIEW, maxVisits: 3 }, { ...REVIEW, id: 'second' }] } as unknown as PipelineProposal['proposed'];
  const diff = pipelineDiff({ name: 'Careful', steps: STEPS } as unknown as PipelineProposal['proposed'], after);
  assert.deepEqual(diff, { renamed: true, landing: false, added: ['second'], removed: ['merge', 'pr'], changed: ['review'] });
  // A change of the landing alone is a change.
  const landed = { name: 'Careful', steps: STEPS, landing: { branch: 'job', finish: 'keep' } } as unknown as PipelineProposal['proposed'];
  assert.deepEqual(pipelineDiff({ name: 'Careful', steps: STEPS } as unknown as PipelineProposal['proposed'], landed),
    { renamed: false, landing: true, added: [], removed: [], changed: [] });
  const s = parseKanbanProposal(templatePayload()) as TemplateProposal;
  assert.deepEqual(templateDiff(s.before!, s.proposed), ['instructions']);
});

test('a draft handed to the editor is taken once, by its own page', () => {
  handOff({ target: 'step', id: null, version: null, body: { name: 'Audit', description: '', executor: 'agent', instructions: '', output: {}, proof: [] } });
  assert.equal(takeHandoff('pipeline'), null, 'the pipelines tab does not take a template');
  assert.equal(takeHandoff('step')?.body.name, 'Audit');
  assert.equal(takeHandoff('step'), null, 'never twice');
  assert.equal(handoffHref({ target: 'step', id: null, version: null, body: { name: 'x', description: '', executor: 'agent', instructions: '', output: {}, proof: [] } }), '/kanban/pipelines?tab=steps');
  assert.equal(handoffHref({ target: 'pipeline', id: null, version: 0, name: 'x', steps: [] }), '/kanban/pipelines?pipeline=%3Anew');
  assert.equal(handoffHref({ target: 'pipeline', id: 'careful', version: 2, name: 'x', steps: [] }), '/kanban/pipelines?pipeline=careful');
  // The record a change was made from, by its creation date: same id and version, another record.
  assert.equal(baseReplaced({ baseCreatedAt: 5 }, { created_at: 5 }), false);
  assert.equal(baseReplaced({ baseCreatedAt: 5 }, { created_at: 9 }), true);
  assert.equal(baseReplaced({}, { created_at: 9 }), false, 'nothing to compare');
});

// ── The card ────────────────────────────────────────────────────────────────

const card = (payload: Record<string, unknown>, over: Partial<LayoutProposalView> = {}): LayoutProposalView => ({
  id: 'p1', kind: payload.target === 'step' ? 'kanban-step' : 'kanban-pipeline', missionId: 'm1', agent: 'timon.planner',
  payload, note: String(payload.rationale), project: 'timon', missionTitle: 'Design', taskId: null,
  status: 'pending', createdAt: 1, resolvedAt: null, ...over,
});

type Call = { method: string; url: string; body?: unknown };

/** `resolve`: the daemon's answer to a claim, when not a plain success. */
async function mount(ctx: TestContext, resolve?: () => Response) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  const calls: Call[] = [];
  let current: LayoutProposalView | null = null;
  install('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.includes('/resolve')) {
      if (resolve) return resolve();
      const { decision } = JSON.parse(String(init!.body)) as { decision: 'applied' | 'dismissed' };
      return new Response(JSON.stringify({ ok: true, proposal: { ...current, status: decision, resolvedAt: 2 } }), { status: 200 });
    }
    if (url.startsWith('/api/ui/layout/proposals')) return new Response(JSON.stringify({ proposals: [] }), { status: 200 });
    return new Response(JSON.stringify({}), { status: 200 });
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { LayoutProposalCard } = await import('@/components/chat/layout-proposal-card');
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const navigations: string[] = [];
  dom.window.addEventListener('timon:navigate', (e) => { navigations.push(String((e as CustomEvent<string>).detail)); });
  const render = (view: LayoutProposalView) => act(() => {
    current = view;
    root.render(React.createElement(LayoutProposalCard, { proposal: view, time: '12:00', owner: 'user-1' }));
  });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-decision]'))
    .map((b) => [b.dataset.decision, (b.textContent ?? '').trim()]);
  const click = async (decision: string, done: () => boolean, what: string) => {
    await act(() => { document.querySelector<HTMLButtonElement>(`button[data-decision="${decision}"]`)!.click(); });
    await waitUntil(React.act, done, what);
  };
  return { render, buttons, click, calls, navigations };
}

test('a proposed pipeline: the read-only canvas, each step\'s runner, models and budget, the remote writes, and Create', async (t) => {
  const w = await mount(t);
  await w.render(card(pipelinePayload()));
  const text = document.body.textContent ?? '';
  assert.match(text, /New pipeline “Careful”/);
  assert.match(text, /Two reviews\./, 'the rationale');
  assert.ok(document.querySelector('[data-proposal-canvas] [data-pipeline-canvas]'), 'the editor\'s canvas');
  assert.ok(document.querySelector('[data-step-card="review"]'));
  assert.equal(document.querySelectorAll('[data-proposal-canvas] [data-insert-after], [data-proposal-canvas] [data-insert-github]').length, 0, 'nothing to insert: read-only');
  assert.ok(document.querySelector('[data-arrow-from="review"][data-arrow-to="code"]'), 'the arrow back from the review');
  assert.match(document.querySelector('[data-proposal-step="code"]')?.textContent ?? '', /claude · big-model/);
  assert.match(document.querySelector('[data-proposal-step="review"]')?.textContent ?? '', /at most 2 times/);
  assert.match(document.querySelector('[data-proposal-remote]')?.textContent ?? '', /pr/);
  assert.deepEqual(w.buttons(), [['applied', 'Create'], ['secondary', 'Open in the editor'], ['dismissed', 'Dismiss']]);
  await w.click('applied', () => w.buttons().length === 0, 'Create to be recorded');
  const claims = w.calls.filter((c) => c.method === 'POST');
  assert.deepEqual(claims.map((c) => c.url), ['/api/ui/layout/proposals/p1/resolve'], 'the daemon stores it: the browser only claims');
  assert.match(document.body.textContent ?? '', /Saved/);
});

test('Open in the editor hands the draft to the pipelines page and settles nothing', async (t) => {
  const w = await mount(t);
  await w.render(card(pipelinePayload({ op: 'update', id: 'careful', baseVersion: 3, before: { id: 'careful', name: 'Old', version: 3, steps: STEPS.slice(0, 3) } })));
  assert.match(document.body.textContent ?? '', /Changes to the pipeline “Careful”/);
  assert.match(document.querySelector('[data-proposal-diff="renamed"]')?.textContent ?? '', /Old/);
  assert.match(document.querySelector('[data-proposal-diff="added"]')?.textContent ?? '', /pr/);
  assert.equal(w.buttons()[0]![1], 'Apply');
  await w.click('secondary', () => w.navigations.length > 0, 'the page to be asked for');
  assert.deepEqual(w.navigations, ['/kanban/pipelines?pipeline=careful']);
  const draft = takeHandoff('pipeline');
  assert.equal(draft?.id, 'careful');
  assert.equal(draft?.version, 3, 'from the version it was proposed against');
  assert.equal(draft?.steps.length, 4);
  assert.equal(w.calls.filter((c) => c.method === 'POST').length, 0);
  assert.equal(w.buttons().length, 3, 'the card stays pending');
});

test('a proposed change of a step template: its fields, what differs, and an expired one says so', async (t) => {
  const w = await mount(t);
  await w.render(card(templatePayload({ expiresAt: Date.now() - 1 })));
  const text = document.body.textContent ?? '';
  assert.match(text, /Changes to the step “Audit”/);
  assert.match(document.querySelector('[data-proposal-diff="fields"]')?.textContent ?? '', /instructions/);
  assert.match(text, /Secrets and tokens\./);
  assert.ok(document.querySelector('[data-proof="review_verdict"]'));
  assert.ok(document.querySelector('[data-proposal-expired]'));
  await w.click('secondary', () => w.navigations.length > 0, 'the Steps tab to be asked for');
  assert.deepEqual(w.navigations, ['/kanban/pipelines?tab=steps']);
  const draft = takeHandoff('step');
  assert.equal(draft?.body.instructions, 'Secrets and tokens.');
  assert.equal(draft?.id, 'audit');
  assert.equal(draft?.version, 1, 'from the version it was proposed against, not the proposed one');
});

test('the fallback models a step or template sets, or turns off, are on the card: a fallback-only change shows its choice', async (t) => {
  assert.equal(fallbackLabel({}), null, 'inherited: nothing said');
  assert.deepEqual(fallbackLabel({ fallbackBackend: 'none' }), { key: 'kanbanPipelines.proposal.fallbackNone' });
  assert.deepEqual(fallbackLabel({ fallbackBackend: 'codex', fallbackModel: 'gpt-x' }), { key: 'kanbanPipelines.proposal.fallback', vars: { models: 'codex · gpt-x' } });

  const w = await mount(t);
  // A pipeline change that only turns the code step's fallback off.
  const changed = STEPS.map((s) => (s.id === 'code' ? { ...s, fallbackBackend: 'none' } : s));
  await w.render(card(pipelinePayload({
    op: 'update', id: 'careful', baseVersion: 1, baseCreatedAt: 5,
    proposed: { id: 'careful', name: 'Careful', version: 2, builtin: false, steps: changed },
    before: { id: 'careful', name: 'Careful', version: 1, steps: STEPS },
  })));
  assert.match(document.querySelector('[data-proposal-diff="changed"]')?.textContent ?? '', /code/);
  assert.match(document.querySelector('[data-proposal-step="code"] [data-proposal-fallback]')?.textContent ?? '', /fallback: never switches/);
  assert.ok(!document.querySelector('[data-proposal-step="review"] [data-proposal-fallback]'), 'an inherited fallback says nothing');
  await w.click('secondary', () => w.navigations.length > 0, 'the page to be asked for');
  assert.equal(takeHandoff('pipeline')?.baseCreatedAt, 5, 'the editor knows which record it was proposed against');

  // A template change that only picks its fallback models.
  await w.render(card(templatePayload({ id: 'p2', baseCreatedAt: 7, proposed: { ...TEMPLATE, version: 2, fallbackBackend: 'codex', fallbackModel: 'gpt-x' } }), { id: 'p2' }));
  assert.match(document.querySelector('[data-proposal-diff="fields"]')?.textContent ?? '', /fallbackBackend, fallbackModel/);
  assert.match(document.querySelector('[data-proposal-runs] [data-proposal-fallback]')?.textContent ?? '', /fallback: codex · gpt-x/);
});

test('Create refused for the person\'s rights (403): the card says which, and stays pending', async (t) => {
  const w = await mount(t, () => Response.json({
    error: 'forbidden', problems: [{ code: 'forbidden', message: 'creating a Kanban pipeline or step needs the kanban-pipelines:manage permission' }],
  }, { status: 403 }));
  const toasts = t.mock.method(toast, 'error', () => '');
  const errors = () => toasts.mock.calls.map((c) => String(c.arguments[0]));
  await w.render(card(pipelinePayload()));
  await w.click('applied', () => errors().length > 0, 'the refusal');
  assert.match(errors()[0]!, /needs the kanban-pipelines:manage permission\. Ask an administrator/);
  assert.equal(w.buttons().length, 3, 'still pending: Create, Open in the editor, Dismiss');
});
