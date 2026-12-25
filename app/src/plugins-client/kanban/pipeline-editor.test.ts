/**
 * The Kanban pipelines editor (`/kanban/pipelines`) and its slot
 * `kanban.pipeline.editor`: the three built-ins are drawn exactly as the
 * daemon's definitions say — read from `orchestrator/src/pipeline-modes.ts`
 * itself, so a change there shows here —, the slot is declared at boot with
 * the product's editor as its fallback, a plugin takes the whole surface and
 * reads `usePipelineEditor()`, and its removal gives the product's editor back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ComponentType } from 'react';
import { waitUntil } from '../../lib/test-wait';
import type { PipelineEditorValue } from './pipeline-editor-context';
import type { KanbanPipelineView, PipelineStepKind } from './pipeline-types';

const ACME = { id: 'acme-pipeline-editor', state: 'active', client: { url: '/x', rev: '1', slots: ['kanban.pipeline.editor'] } };

/**
 * The daemon's own modules, loaded by path so the app's typecheck does not
 * follow them into the orchestrator's package. `pipeline-modes.ts` only
 * imports types; `pipeline-definition.ts` loads zod from the orchestrator.
 */
async function daemon(): Promise<{
  builtins: KanbanPipelineView[];
  behaviours: Record<string, readonly string[]>;
}> {
  const src = resolve(process.cwd(), '..', 'orchestrator', 'src');
  const modes = await import(pathToFileURL(resolve(src, 'pipeline-modes.ts')).href) as {
    BUILTIN_PIPELINES: ReadonlyArray<Omit<KanbanPipelineView, 'owner_user_id' | 'created_at' | 'updated_at'>>;
  };
  const definition = await import(pathToFileURL(resolve(src, 'pipeline-definition.ts')).href) as {
    STEP_KIND_BEHAVIOURS: Record<string, readonly string[]>;
  };
  // As `GET /api/kanban/pipelines` answers a built-in (`view()` of the routes).
  const builtins = modes.BUILTIN_PIPELINES.map((def) => ({
    ...structuredClone(def), steps: structuredClone(def.steps), owner_user_id: null, created_at: null, updated_at: null,
  }));
  return { builtins, behaviours: definition.STEP_KIND_BEHAVIOURS };
}

const step = (id: string, kind: PipelineStepKind, extra: Partial<KanbanPipelineView['steps'][number]> = {}) => ({
  id, kind, role: kind, instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false,
  scope: 'part' as const, createdBy: 'daemon' as const, ...extra,
});

function userPipeline(): KanbanPipelineView {
  return {
    id: 'review-twice', name: 'Review twice', version: 2, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2,
    steps: [
      step('code', 'code', { on: { pass: 'review' }, instructions: 'Say which checks you ran.' }),
      step('review', 'review', {
        output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        on: { pass: 'merge', fail: 'code' }, maxIterations: 5, backend: 'claude', model: 'opus',
      }),
      step('merge', 'merge', { terminal: true }),
    ],
  };
}

/**
 * A review with no `fail`: its `changes_requested` verdict ends the chain
 * (the daemon skips, nothing is blocked).
 */
function noRepairPipeline(): KanbanPipelineView {
  return {
    id: 'review-once', name: 'Review once, no repair', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2,
    steps: [
      step('code', 'code', { on: { pass: 'review' } }),
      step('review', 'review', {
        output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        on: { pass: 'merge' },
      }),
      step('merge', 'merge', { terminal: true }),
    ],
  };
}

/**
 * A failed review declared to skip the merge and go on to the doc, and so a
 * review that times out: a forward `fail` (no loop, no round limit, whatever
 * `maxIterations` says) and a `timeout` to the same step. Valid for the
 * schema (`pipeline-definition.ts` only refuses a backward pass or timeout),
 * but the daemon runs neither: a readable `changes_requested` only ever
 * creates a code step (`verification-loop.ts`), and nothing reads a timeout.
 */
function forwardFailPipeline(): KanbanPipelineView {
  return {
    id: 'skip-merge', name: 'Skip the merge on failure', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2,
    steps: [
      step('code', 'code', { on: { pass: 'review' } }),
      step('review', 'review', {
        output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        on: { pass: 'merge', fail: 'doc', timeout: 'doc' }, maxIterations: 4,
      }),
      step('merge', 'merge', { on: { pass: 'doc' } }),
      step('doc', 'doc', { terminal: true }),
    ],
  };
}

type Sent = { url: string; method: string; body: unknown };

/** `can`: whether `/api/auth/me` grants `kanban-pipelines:manage` (no answer at all
 *  when absent: the editor stays read-only). `respond`: an answer of the test's
 *  own, tried before the defaults. */
async function mount(plugins: unknown[] = [], options: {
  renameBuiltins?: boolean;
  can?: boolean;
  respond?: (sent: Sent) => Response | undefined | Promise<Response | undefined>;
} = {}) {
  const { builtins, behaviours } = await daemon();
  // The names the daemon sends are its English labels: the editor must show
  // its own translated label for a built-in, whatever the daemon sent.
  const served = options.renameBuiltins ? builtins.map((p) => ({ ...p, name: `daemon label ${p.id}` })) : builtins;
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/kanban/pipelines?project=acme', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'SVGElement',
    'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'DocumentFragment',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLAnchorElement', 'InputEvent'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const requests: string[] = [];
  const sent: Sent[] = [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    requests.push(url);
    const call: Sent = { url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    sent.push(call);
    const own = await options.respond?.(call);
    if (own) return own;
    if (url === '/api/ui/auth/me' && options.can !== undefined) {
      return Response.json({ user: null, needsSetup: false, can: { 'kanban-pipelines:manage': options.can } });
    }
    if (url === '/api/ui/plugins') return Response.json({ plugins });
    // The daemon's order: the built-ins, then the account's own.
    if (url === '/api/ui/kanban/pipelines') return Response.json({ pipelines: [...served, forwardFailPipeline(), userPipeline(), noRepairPipeline()] });
    if (url === '/api/ui/agents') {
      return Response.json({ agents: [
        { name: 'acme.reviewer', project: 'acme', role: 'reviewer' }, { name: 'test-coder', project: 'acme', role: 'coder' },
        { name: 'globex.tester', project: 'globex' },
      ] });
    }
    if (url === '/api/ui/projects/acme/roles') {
      // As the daemon answers it: `doc` names the librarian the doc-task creator picks.
      return Response.json({ roles: {}, resolved: {
        code: { agent: 'acme.coder', source: 'role' }, review: { agent: 'acme.reviewer', source: 'role' },
        doc: { agent: 'acme.books', source: 'role', exists: true },
      } });
    }
    return Response.json({}, { status: 404 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const loader = await import('@/lib/plugin-host/loader');
  loader.resetClientPluginsForTests();
  const { PipelineEditorHost } = await import('./pipeline-editor-host');
  const context = await import('./pipeline-editor-context');
  const { ProductPipelineEditor } = await import('./product-pipeline-editor');
  const { UI_KIT } = await import('@/lib/plugin-host/ui-kit');
  // The account is cached for the page: each mount reads its own.
  await (await import('@/hooks/use-me')).refreshMe();
  // Drafts outlive the page for the document; each mount is a new document.
  (await import('./pipeline-draft-store')).resetKeptDraftsForTests();

  let root = createRoot(document.getElementById('root')!);
  const render = async () => {
    await React.act(async () => { root.render(React.createElement(PipelineEditorHost)); });
  };
  /** The page unmounted, as a route change does, then mounted again. */
  const leaveAndReturn = async (between: () => void | Promise<void> = () => {}) => {
    await React.act(async () => { root.unmount(); });
    await between();
    root = createRoot(document.getElementById('root')!);
    await render();
  };
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const click = async (el: Element | null) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const occupants = () => slots.slotEntries('kanban.pipeline.editor').map((e) => e.pluginId);
  /** The product's editor, registered as the bundled half of `@timon/kanban` does. */
  const registerProduct = () => slots.register({ slot: 'kanban.pipeline.editor', fallback: true, pluginId: '@timon/kanban' }, ProductPipelineEditor);

  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    loader.setLoadClientModuleForTests(null);
    loader.resetClientPluginsForTests();
    slots.resetSlotsForTests();
    await new Promise((r) => setTimeout(r, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return {
    React, slots, loader, context, UI_KIT, render, leaveAndReturn, until, click, occupants, registerProduct, unmount, requests, sent, builtins,
    behaviours,
  };
}

const stackCards = () => Array.from(document.querySelectorAll('[data-part-stack] [data-step-card]')).map((el) => el.getAttribute('data-step-card'));
const allCards = () => Array.from(document.querySelectorAll('[data-step-card]')).map((el) => el.getAttribute('data-step-card'));
const card = (id: string) => document.querySelector<HTMLElement>(`[data-step-card="${id}"]`);

/** "+ Add the first step" of an empty pipeline, then a step of `kind` from its list. */
async function addFirstStep(m: Awaited<ReturnType<typeof mount>>, kind = 'code'): Promise<void> {
  await m.until(() => !!document.querySelector('[data-add-first-step]'), 'the first-step control');
  await m.click(document.querySelector('[data-add-first-step]'));
  await m.until(() => !!document.querySelector(`[data-insert-kind="${kind}"]`), 'the step list');
  await m.click(document.querySelector(`[data-insert-kind="${kind}"]`));
  await m.until(() => !!document.querySelector('[data-step-card]'), 'the first step');
}

test('the model draws the three built-ins exactly as the daemon defines them', async () => {
  const { builtins, behaviours } = await daemon();
  const model = await import('./pipeline-editor-model');
  const types = await import('./pipeline-types');
  const byId = Object.fromEntries(builtins.map((p) => [p.id, p]));
  assert.deepEqual(builtins.map((p) => p.id), [...types.BUILTIN_PIPELINE_IDS]);

  const full = byId.full!;
  assert.deepEqual(model.canvasLayout(full).stack.map((s) => s.id), ['code', 'review', 'merge', 'doc']);
  assert.deepEqual(model.canvasLayout(full).job, []);
  assert.deepEqual(model.canvasArrows(full), [
    { from: 'code', to: 'review', kind: 'pass', adjacent: true },
    { from: 'review', to: 'merge', kind: 'pass', adjacent: true },
    { from: 'review', to: 'code', kind: 'loop', adjacent: false, max: 3 },
    { from: 'merge', to: 'doc', kind: 'pass', adjacent: true },
  ]);

  const self = byId['code-self']!;
  assert.deepEqual(model.canvasLayout(self).stack.map((s) => s.id), ['code']);
  assert.deepEqual(model.canvasArrows(self), []);

  const group = byId['code-group']!;
  assert.deepEqual(model.canvasLayout(group).stack.map((s) => s.id), ['code']);
  assert.deepEqual(model.canvasLayout(group).job.map((s) => s.id), ['group-merge'], 'the grouped merge sits outside the stack');
  assert.deepEqual(model.stepBehaviours(group.steps[1]!), ['waits_for_every_part', 'git_only']);

  // The behaviour lines are the daemon's, word for word.
  assert.deepEqual(types.STEP_KIND_BEHAVIOURS, behaviours);

  // A forward fail stays a fail, distinct from a timeout to the same step,
  // and carries no bound: only a backward fail is a loop. The engine follows
  // a review's fail wherever it leads; only a person's step with a deadline
  // times out, so the review's timeout is declared, not run.
  const skip = forwardFailPipeline();
  assert.deepEqual(model.canvasArrows(skip), [
    { from: 'code', to: 'review', kind: 'pass', adjacent: true },
    { from: 'review', to: 'merge', kind: 'pass', adjacent: true },
    { from: 'review', to: 'doc', kind: 'fail', adjacent: false },
    { from: 'review', to: 'doc', kind: 'timeout', adjacent: false, declared: true },
    { from: 'merge', to: 'doc', kind: 'pass', adjacent: true },
  ]);
  assert.equal(model.failGoesBack(skip, skip.steps[1]!), false);
  assert.equal(model.failGoesBack(full, full.steps[1]!), true);

  // What the daemon does when a review's proof is not met: back along its
  // fail (a loop), on along a forward one, a stop when it declares none; any
  // other kind is blocked by its own guard.
  assert.equal(model.proofOtherwise(full, full.steps[1]!), 'loop');
  assert.equal(model.transitionRuns(full, full.steps[1]!, 'fail'), true);
  assert.equal(model.proofOtherwise(skip, skip.steps[1]!), 'forward');
  assert.equal(model.transitionRuns(skip, skip.steps[1]!, 'fail'), true);
  assert.equal(model.transitionRuns(skip, skip.steps[1]!, 'timeout'), false);

  // The free graph: a pass and a timeout may lead back too. Each is drawn on
  // the loop side with its own event and its round bound, and every step a
  // loop can run again shows its visit budget.
  const back: KanbanPipelineView = {
    ...userPipeline(), id: 'back', steps: [
      step('code', 'code', { on: { pass: 'sign-off' } }),
      step('sign-off', 'human', {
        role: undefined, deadlineHours: 24, maxVisits: 2,
        output: { decision: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'decision', equals: 'pass' }],
        on: { pass: 'merge', fail: 'code', timeout: 'code' }, maxIterations: 4,
      }),
      step('merge', 'merge', { on: { pass: 'code' }, terminal: true }),
    ],
  };
  assert.deepEqual(model.canvasArrows(back), [
    { from: 'code', to: 'sign-off', kind: 'pass', adjacent: true },
    { from: 'sign-off', to: 'merge', kind: 'pass', adjacent: true },
    { from: 'sign-off', to: 'code', kind: 'loop', adjacent: false, max: 4 },
    { from: 'sign-off', to: 'code', kind: 'timeout', adjacent: false, max: 4, back: true },
    { from: 'merge', to: 'code', kind: 'pass', adjacent: false, max: 3, back: true },
  ]);
  assert.deepEqual([...model.stepsInLoops(back)].sort(), ['code', 'merge', 'sign-off']);
  // Its own `maxVisits`, else the ceiling: never its `maxIterations`.
  assert.deepEqual(back.steps.map((s) => model.visitBudget(s)), [10, 2, 10]);
  assert.deepEqual([...model.stepsInLoops(full)].sort(), ['code', 'review']);
  assert.deepEqual([...model.stepsInLoops(skip)], [], 'a forward fail loops nowhere');
  const once = noRepairPipeline();
  assert.equal(model.proofOtherwise(once, once.steps[1]!), 'end');
  assert.equal(model.proofOtherwise(full, full.steps[2]!), 'block');
});

test('the page lists the built-ins then the account\'s own, and draws each built-in from its definition', async () => {
  const m = await mount();
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the full pipeline on the canvas');
    assert.deepEqual(
      Array.from(document.querySelectorAll('[data-pipeline-item]')).map((el) => el.getAttribute('data-pipeline-item')),
      ['full', 'code-self', 'code-group', 'review-once', 'review-twice', 'skip-merge'],
    );

    // full: one stack of four cards, three green connectors, the loop back to code with its bound.
    assert.deepEqual(stackCards(), ['code', 'review', 'merge', 'doc']);
    assert.equal(document.querySelectorAll('svg[data-arrow="pass"]').length, 3);
    const loop = document.querySelector('g[data-arrow="loop"][data-arrow-from="review"][data-arrow-to="code"]');
    assert.ok(loop, 'the loop from the review back to the code');
    assert.equal(loop.textContent, 'max 3');
    const stackText = document.querySelector('[data-part-stack]')!.textContent ?? '';
    assert.ok(stackText.includes('Per part') && stackText.includes('× N parts, in parallel'));

    // The review card: who runs it (the project's agent), a built-in line, its "Done when" band; no instructions badge.
    const review = card('review')!;
    assert.ok(review.textContent?.includes('run by acme.reviewer, the project\'s review agent'));
    assert.ok(!review.textContent?.includes('no instructions'), 'no instructions badge on a card');
    assert.equal(review.querySelector('[data-behaviour-line]')?.textContent, 'Runs only if the branch has changes; otherwise the chain ends');
    assert.equal(review.querySelector('[data-leaves-when]')?.textContent, 'Done whenverdict is pass');
    assert.ok(card('merge')!.querySelector('[data-leaves-when]')?.textContent?.includes('the merged sha (merged_sha) is a real commit'));
    // The doc step names the librarian the daemon resolves for the project.
    assert.ok(card('doc')!.textContent?.includes('run by acme.books, the project\'s doc agent'));
    assert.equal(card('merge')!.textContent?.includes('acme.'), false, 'a role the project does not resolve stays a role');

    // code-self: one card, no arrow.
    await m.click(document.querySelector('[data-pipeline-item="code-self"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="code-self"]'), 'code-self');
    assert.deepEqual(allCards(), ['code']);
    assert.equal(document.querySelectorAll('[data-arrow]').length, 0);

    // code-group: the code step in the stack, the grouped merge outside it.
    await m.click(document.querySelector('[data-pipeline-item="code-group"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="code-group"]'), 'code-group');
    assert.deepEqual(stackCards(), ['code']);
    assert.deepEqual(allCards(), ['code', 'group-merge']);
    assert.ok(!document.querySelector('[data-part-stack] [data-step-card="group-merge"]'));
    assert.ok(card('group-merge')!.textContent?.includes('once per job'));
    assert.equal(document.querySelectorAll('g[data-arrow="loop"]').length, 0);
  } finally {
    await m.unmount();
  }
});

test('clicking a step shows it in the read-only inspector, a user pipeline included', async () => {
  const m = await mount();
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="code"]'), 'the first step in the inspector');
    await m.click(card('review'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="review"]'), 'the review in the inspector');
    const inspector = document.querySelector<HTMLElement>('[data-pipeline-inspector="review"]')!;
    const text = inspector.textContent ?? '';
    assert.ok(text.includes('Built-in behaviour') && text.includes('An unreadable verdict blocks the review'));
    assert.ok(text.includes('from the agent'), 'a built-in takes its models from the agent');
    assert.deepEqual(Array.from(inspector.querySelectorAll('[data-output-field]')).map((el) => el.getAttribute('data-output-field')),
      ['verdict', 'findings', 'suggested_fixes']);
    assert.ok(text.includes('Choice: pass · changes_requested'));
    assert.ok(text.includes("Otherwise: back to Code, at most 3 rounds, then Timon blocks the chain's first code task"));
    assert.equal(inspector.querySelector('[data-unreadable]')?.textContent, 'No readable verdict: Timon blocks the review');
    assert.equal(inspector.querySelector('[data-then="loop"]')?.hasAttribute('data-declared'), false, 'the repair loop runs');
    assert.ok(text.includes('max 3 rounds'));
    assert.equal(inspector.querySelector('[data-then="loop"]')?.textContent, 'back');
    assert.equal(inspector.querySelector('[data-proof]')?.getAttribute('data-otherwise'), 'loop');
    assert.ok(!inspector.querySelector('textarea, input'), 'nothing to edit');
    assert.equal(card('review')!.getAttribute('aria-pressed'), 'true');

    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the user pipeline');
    assert.ok(!card('code')!.textContent?.includes('own instructions'), 'no instructions badge on a card');
    assert.equal(document.querySelector('g[data-arrow="loop"]')?.textContent, 'max 5');
    await m.click(card('review'));
    const own = document.querySelector('[data-pipeline-inspector="review"]')?.textContent ?? '';
    assert.ok(own.includes('claude · opus'), 'the step\'s own models');

    // The doc step's inspector names the project's librarian too.
    await m.click(document.querySelector('[data-pipeline-item="full"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'full again');
    await m.click(card('doc'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="doc"]'), 'the doc in the inspector');
    assert.ok(document.querySelector('[data-pipeline-inspector="doc"]')!.textContent?.includes('acme.books'));
  } finally {
    await m.unmount();
  }
});

test('a forward fail and a timeout to the same step are two outcomes: the fail runs, the review\'s timeout is only declared', async () => {
  const m = await mount();
  const errors: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the editor');
    await m.click(document.querySelector('[data-pipeline-item="skip-merge"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="skip-merge"]'), 'the forward-fail pipeline');

    // Canvas: two arcs from the review to the doc, each with its own word, no
    // loop, no bound; the fail runs, the timeout is drawn as declared only.
    const fail = document.querySelector('g[data-arrow="fail"][data-arrow-from="review"][data-arrow-to="doc"]');
    const timeout = document.querySelector('g[data-arrow="timeout"][data-arrow-from="review"][data-arrow-to="doc"]');
    assert.equal(fail?.textContent, 'fail');
    assert.equal(timeout?.textContent, 'timeout · not run');
    assert.equal(fail?.getAttribute('data-declared'), null);
    assert.equal(timeout?.getAttribute('data-declared'), 'true');
    assert.equal(document.querySelectorAll('g[data-arrow="loop"]').length, 0);
    assert.equal(document.querySelector('[data-pipeline-canvas]')!.textContent?.includes('max'), false);
    assert.deepEqual(Array.from(document.querySelectorAll('[data-legend-kind]')).map((el) => el.getAttribute('data-legend-kind')),
      ['pass', 'fail', 'timeout', 'declared']);

    // Inspector: "fail → Doc" runs with no round limit, "timeout → Doc" is
    // declared only, and the proof says the chain goes on to the doc.
    await m.click(card('review'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="review"]'), 'the review in the inspector');
    const inspector = document.querySelector<HTMLElement>('[data-pipeline-inspector="review"]')!;
    assert.equal(inspector.querySelector('[data-then="fail"]')?.textContent, 'fail');
    assert.ok(!inspector.querySelector('[data-then="loop"]'));
    assert.equal(inspector.querySelector('[data-then="timeout"]')?.textContent, 'timeout');
    const text = inspector.textContent ?? '';
    assert.equal(text.includes('rounds'), false, 'a forward fail has no round limit');
    assert.ok(!inspector.querySelector('[data-then="fail"]')?.getAttribute('data-declared'));
    assert.equal(inspector.querySelector('[data-then="timeout"]')?.getAttribute('data-declared'), 'true');
    assert.ok(text.includes('declared, not run yet'));
    assert.equal(inspector.querySelector('[data-proof]')?.getAttribute('data-otherwise'), 'forward');
    assert.ok(text.includes('Otherwise: on to Doc'));
    assert.equal(inspector.querySelector('[data-unreadable]')?.textContent, 'No readable verdict: Timon blocks the review');
    assert.equal(errors.some((args) => String(args[0]).includes('same key')), false, 'each arrow has its own key');
  } finally {
    console.error = consoleError;
    await m.unmount();
  }
});

test('a review with no fail ends the chain on changes requested, and blocks only on an unreadable verdict', async () => {
  const m = await mount();
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the editor');
    await m.click(document.querySelector('[data-pipeline-item="review-once"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-once"]'), 'the no-repair pipeline');
    assert.equal(document.querySelectorAll('g[data-arrow]').length, 0, 'no fail arc, no loop');
    await m.click(card('review'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="review"]'), 'the review in the inspector');
    const inspector = document.querySelector<HTMLElement>('[data-pipeline-inspector="review"]')!;
    const proof = inspector.querySelector('[data-proof]')!;
    assert.equal(proof.getAttribute('data-otherwise'), 'end');
    const text = proof.textContent ?? '';
    assert.ok(text.includes('Otherwise: no repair round. Verification ends after this review, but a doc step can still follow if the pipeline has one'));
    assert.equal(text.includes('Otherwise: Timon blocks the task'), false, 'a readable changes_requested blocks nothing');
    assert.equal(proof.querySelector('[data-unreadable]')?.textContent, 'No readable verdict: Timon blocks the review');
    assert.ok(!inspector.querySelector('[data-then="fail"], [data-then="loop"]'));

    // A merge without a real sha is blocked by the merge's own guard.
    await m.click(document.querySelector('[data-pipeline-item="full"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'full again');
    await m.click(card('merge'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="merge"]'), 'the merge in the inspector');
    const merge = document.querySelector('[data-pipeline-inspector="merge"] [data-proof]')!;
    assert.equal(merge.getAttribute('data-otherwise'), 'block');
    assert.ok(merge.textContent?.includes('Otherwise: Timon blocks the task'));
    assert.ok(!merge.querySelector('[data-unreadable]'));
  } finally {
    await m.unmount();
  }
});

test('a built-in shows its translated name, an account\'s pipeline the name its author gave it', async () => {
  const m = await mount([], { renameBuiltins: true });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the editor');
    const listName = (id: string) => document.querySelector(`[data-pipeline-item="${id}"] span`)?.textContent;
    assert.equal(listName('full'), 'Code, review, merge, doc');
    assert.equal(listName('code-self'), 'Code and self-merge');
    assert.equal(listName('code-group'), 'Code in parts, merge once');
    assert.equal(listName('review-twice'), 'Review twice');
    assert.equal(document.querySelector('[data-pipeline-editor] h2')?.textContent, 'Code, review, merge, doc');
    assert.equal(document.body.textContent?.includes('daemon label'), false, 'the daemon\'s English label is never shown');

    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the user pipeline');
    assert.equal(document.querySelector('[data-pipeline-editor] h2')?.textContent, 'Review twice');
  } finally {
    await m.unmount();
  }
});

test('in a narrow pane, the list, canvas and inspector stack and the editor scrolls', async () => {
  const m = await mount();
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-inspector]'), 'the editor');
    const classes = (el: Element | null) => new Set((el?.getAttribute('class') ?? '').split(/\s+/));
    const editor = classes(document.querySelector('[data-pipeline-editor]'));
    // Side by side only in a wide pane (`pane-wide:`), measured on the editor's
    // own width: a narrow island in a wide window stacks too.
    assert.ok(classes(document.querySelector('[data-pipeline-editor]')!.parentElement).has('[container-type:inline-size]'));
    for (const c of ['flex-col', 'overflow-y-auto', 'pane-wide:flex-row', 'pane-wide:overflow-hidden']) assert.ok(editor.has(c), c);
    // No fixed width otherwise: each area takes the width of the pane.
    const list = classes(document.querySelector('nav[aria-label]'));
    assert.ok(list.has('w-full') && list.has('pane-wide:w-64') && !list.has('w-64'));
    // The list never scrolls on its own there: the editor holds the only scroll.
    assert.equal([...list].some((c) => c === 'overflow-y-auto' || c.startsWith('max-h-')), false);
    const inspector = classes(document.querySelector('[data-pipeline-inspector]'));
    assert.ok(inspector.has('w-full') && inspector.has('pane-wide:w-80') && !inspector.has('w-80'));
    const drawing = classes(document.querySelector('[data-pipeline-canvas]'));
    assert.ok(drawing.has('w-full') && drawing.has('pane-wide:w-fit') && !drawing.has('w-fit'), 'the drawing fits a narrow pane');
    const card = classes(document.querySelector('[data-step-card]')!.parentElement);
    assert.ok(card.has('w-full') && card.has('pane-wide:w-60') && !card.has('w-60'));
    const canvas = classes(document.querySelector('[data-pipeline-canvas]')!.parentElement);
    assert.ok(canvas.has('flex-none') && canvas.has('overflow-x-auto') && canvas.has('pane-wide:flex-1'), 'the canvas keeps its height');
  } finally {
    await m.unmount();
  }
});

test('in a narrow pane the list folds behind a button naming the pipeline, and a choice folds it back', async () => {
  const m = await mount([], { can: true });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the editor');
    const toggle = () => document.querySelector<HTMLButtonElement>('[data-list-toggle]')!;
    const list = () => document.querySelector('nav[aria-label]')!;
    const folded = () => list().classList.contains('hidden');
    assert.equal(toggle().getAttribute('aria-controls'), list().id);
    assert.ok(toggle().textContent?.includes('Code, review, merge, doc'), 'the button names what is shown');
    assert.ok(toggle().classList.contains('pane-wide:hidden') && list().classList.contains('pane-wide:flex'), 'a wide pane keeps the list');
    assert.deepEqual([folded(), toggle().getAttribute('aria-expanded')], [true, 'false']);

    await m.click(toggle());
    assert.deepEqual([folded(), toggle().getAttribute('aria-expanded')], [false, 'true']);
    assert.ok(list().querySelector('[data-pipeline-create]'), '"New" stays reachable');

    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the chosen pipeline');
    assert.equal(folded(), true);
    assert.ok(toggle().textContent?.includes('Review twice'));
    assert.equal(document.activeElement, toggle(), 'the focus is not lost with the folded list');

    await m.click(toggle());
    await m.React.act(async () => { list().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    assert.equal(folded(), true);
  } finally {
    await m.unmount();
  }
});

test('the slot is declared at boot, and an empty slot still paints the product\'s editor', async () => {
  const m = await mount();
  try {
    assert.equal(m.slots.slotKind('kanban.pipeline.editor'), 'single');
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas]'), 'the product editor');
    // The host listens to the slot: registering re-renders it, so inside act.
    let dispose = () => {};
    await m.React.act(async () => { dispose = m.registerProduct(); });
    assert.equal(m.slots.slotEntries('kanban.pipeline.editor')[0]?.fallback, true);
    await m.until(() => !!document.querySelector('[data-pipeline-canvas]'), 'the product editor through the slot');
    await m.React.act(async () => { dispose(); });
  } finally {
    await m.unmount();
  }
});

test('the kanban module registers the page and the product editor as the fallback of kanban.pipeline.editor', () => {
  const source = readFileSync(resolve(process.cwd(), 'src', 'plugins-client', 'kanban.tsx'), 'utf8');
  assert.match(source, /ctx\.register\(\{ slot: PIPELINE_EDITOR_SLOT, fallback: true \}, ProductPipelineEditor\)/);
  assert.match(source, /registerPage\(ctx, \{ route: '\/kanban\/pipelines', Component: KanbanPipelinesPage \}\)/);
  // The board's header keeps its way there, in the project it filters on.
  const board = readFileSync(resolve(process.cwd(), 'src', 'plugins-client', 'kanban', 'kanban-page.tsx'), 'utf8');
  assert.match(board, /'\/kanban\/pipelines' : `\/kanban\/pipelines\?project=\$\{encodeURIComponent\(filters\.project\)\}`/);
});

function acmeEditor(m: Awaited<ReturnType<typeof mount>>, seen: Array<PipelineEditorValue | null>): ComponentType {
  const { React, context } = m;
  return function AcmeEditor() {
    const editor = context.usePipelineEditor();
    seen.push(editor);
    if (!editor) return null;
    return React.createElement('ul', { 'data-acme-editor': editor.selected?.id ?? '' },
      ...editor.pipelines.map((p) => React.createElement('li', { key: p.id },
        React.createElement('button', { type: 'button', 'data-acme-pick': p.id, onClick: () => editor.select(p.id) }, p.name))));
  };
}

test('a plugin takes the editor, reads its state, calls the host, and its removal gives the product\'s editor back', async () => {
  const m = await mount([ACME]);
  const seen: Array<PipelineEditorValue | null> = [];
  try {
    const dispose = m.registerProduct();
    m.loader.setLoadClientModuleForTests(async () => ({
      apply(ctx) { ctx.slots.register({ slot: 'kanban.pipeline.editor' }, acmeEditor(m, seen)); },
    }));
    await m.loader.syncClientPlugins();
    assert.equal(m.occupants()[0], 'acme-pipeline-editor', 'the replacement wins over the fallback');
    await m.render();
    await m.until(() => document.querySelectorAll('[data-acme-pick]').length === 6, 'the replacement with the pipelines');
    assert.ok(!document.querySelector('[data-pipeline-canvas]'), 'the product editor is not painted under it');
    const last = seen.filter((v): v is PipelineEditorValue => !!v).at(-1)!;
    assert.equal(last.readOnly, true);
    assert.equal(last.project, 'acme');
    assert.equal(last.selected?.id, 'full');
    await m.click(document.querySelector('[data-acme-pick="code-group"]'));
    await m.until(() => document.querySelector('[data-acme-editor]')?.getAttribute('data-acme-editor') === 'code-group', 'the host\'s selection');

    m.loader.setLoadClientModuleForTests(null);
    await m.React.act(async () => { m.loader.resetClientPluginsForTests(); });
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="code-group"]'), 'the product editor back, on the same pipeline');
    await m.React.act(async () => { dispose(); });
  } finally {
    await m.unmount();
  }
});

test('usePipelineEditor is the kit\'s hook', async () => {
  const m = await mount();
  try {
    assert.equal(m.UI_KIT.usePipelineEditor, m.context.usePipelineEditor);
  } finally {
    await m.unmount();
  }
});

// ─── Part B: editing ─────────────────────────────────────────────────────

/** Types into a field as a person does: React reads the native value setter. */
async function type(m: Awaited<ReturnType<typeof mount>>, el: Element | null, value: string, commit = false): Promise<void> {
  assert.ok(el, 'the field to type in');
  const field = el as HTMLInputElement;
  await m.React.act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    if (commit) field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
  });
}

const json = (status: number, body: unknown) => Response.json(body, { status });
const patches = (m: Awaited<ReturnType<typeof mount>>) => m.sent.filter((s) => s.method === 'PATCH');
const editable = () => document.querySelectorAll('[data-pipeline-inspector] textarea, [data-pipeline-inspector] input, [data-pipeline-inspector] select').length;

async function openUserPipeline(m: Awaited<ReturnType<typeof mount>>): Promise<void> {
  await m.render();
  await m.until(() => !!document.querySelector('[data-pipeline-item="review-twice"]'), 'the list');
  await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
  await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the user pipeline');
}

test('without kanban-pipelines:manage the editor stays read-only and says why', async () => {
  const m = await mount([], { can: false });
  try {
    await openUserPipeline(m);
    assert.equal(editable(), 0, 'nothing to edit in the inspector');
    assert.ok(!document.querySelector('[data-pipeline-name]'));
    for (const action of ['save', 'delete', 'duplicate', 'create']) {
      assert.ok(!document.querySelector(`[data-pipeline-${action}]`), `no ${action}`);
    }
    assert.ok(!document.querySelector('[data-insert-after]'), 'no "+" on the arrows');
    assert.ok(document.querySelector('[role="note"]')?.textContent?.includes('you need permission to manage Kanban pipelines'));
  } finally {
    await m.unmount();
  }
});

test('a built-in opens read-only with "Duplicate to edit", which copies it and selects the copy', async () => {
  let copied = false;
  const copy = (): KanbanPipelineView => ({ ...userPipeline(), id: 'full-copy', name: 'Copy of full', version: 1 });
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => {
      if (url === '/api/ui/kanban/pipelines/full/duplicate' && method === 'POST') { copied = true; return json(201, { pipeline: copy() }); }
      if (url === '/api/ui/kanban/pipelines' && copied) return Response.json({ pipelines: [...m.builtins, userPipeline(), copy()] });
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'full');
    assert.equal(editable(), 0, 'a built-in is read-only');
    assert.ok(!document.querySelector('[data-pipeline-save]'));
    const duplicate = document.querySelector('[data-pipeline-duplicate]');
    assert.equal(duplicate?.textContent, 'Duplicate to edit');
    await m.click(duplicate);
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full-copy"]'), 'the copy selected');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement | null)?.value, 'Copy of full', 'the copy is editable');
    assert.ok(editable() > 0);
  } finally {
    await m.unmount();
  }
});

test('editing a pipeline: instructions, a step inserted with the "+", kept across selections, saved with its version', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        return Response.json({ pipeline: { ...userPipeline(), ...sent, version: 3 } });
      }
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    assert.equal((document.querySelector('[data-pipeline-save]') as HTMLButtonElement).disabled, true, 'nothing to save yet');
    await type(m, document.querySelector('[data-edit-instructions]'), 'Run the unit tests first.');
    assert.ok(document.querySelector('[data-pipeline-item="review-twice"] [data-unsaved-dot]'), 'the list marks the draft');

    // The "+" after the last step offers every kind, the doc included.
    await m.click(document.querySelector('[data-insert-after="merge"]'));
    await m.until(() => !!document.querySelector('[data-insert-kind]'), 'the kinds');
    assert.deepEqual(Array.from(document.querySelectorAll('[data-insert-kind]')).map((b) => b.getAttribute('data-insert-kind')), ['code', 'review', 'merge', 'doc', 'human']);
    await m.click(document.querySelector('[data-insert-kind="doc"]'));
    await m.until(() => !!card('doc'), 'the doc card');
    assert.ok(document.querySelector('[data-pipeline-inspector="doc"]'), 'the new step is selected');
    assert.ok(!document.querySelector('[data-insert-after="doc"]'), 'nothing goes after the doc');

    // Another pipeline, then back: the draft is still there.
    await m.click(document.querySelector('[data-pipeline-item="full"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'full');
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!card('doc'), 'the draft kept');

    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    const body = patches(m)[0]!.body as { version: number; name: string; steps: KanbanPipelineView['steps'] };
    assert.equal(body.version, 2, 'saved from the version it was read at');
    assert.deepEqual(body.steps.map((s) => [s.id, s.on.pass ?? null, s.terminal]), [
      ['code', 'review', false], ['review', 'merge', false], ['merge', 'doc', true], ['doc', null, false],
    ]);
    assert.equal(body.steps[0]!.instructions, 'Run the unit tests first.');
    await m.until(() => !document.querySelector('[data-unsaved-dot]'), 'nothing left unsaved');
  } finally {
    await m.unmount();
  }
});

test('a pipeline changed elsewhere answers 409: the editor says so and reloads on demand', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      ? json(409, { error: 'pipeline "review-twice" is at version 3, not 2: reload it', code: 'kanban_pipeline_conflict', params: { detail: 'x' } })
      : undefined),
  });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'Review twice, strictly');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');
    assert.ok(document.querySelector('[data-pipeline-conflict]')!.textContent!.includes('changed somewhere else'));
    assert.equal((document.querySelector('[data-pipeline-save]') as HTMLButtonElement).disabled, true);
    await m.click(document.querySelector('[data-pipeline-reload]'));
    await m.until(() => !document.querySelector('[data-pipeline-conflict]'), 'reloaded');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).value, 'Review twice', 'the stored version');
  } finally {
    await m.unmount();
  }
});

test('a refused save puts each API issue on its step and field', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      ? json(400, {
        error: 'invalid pipeline', code: 'kanban_pipeline_invalid', params: { detail: 'x' },
        issues: [
          { path: ['steps', 1, 'model'], message: 'model not served by this backend (see timon backends)', step: 'review' },
          { path: ['steps', 1, 'on'], message: 'the terminal step cannot be reached from this step', step: 'review' },
          { path: ['steps'], message: 'exactly one part step must be terminal' },
        ],
      })
      : undefined),
  });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-edit-instructions]'), 'Changed.');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-refused]'), 'the refusal');
    assert.equal(card('review')!.getAttribute('data-step-issues'), '2', 'on the faulty step');
    assert.equal(card('code')!.hasAttribute('data-step-issues'), false);
    assert.ok(document.querySelector('[data-pipeline-header]')!.textContent!.includes('exactly one part step must be terminal'),
      'the pipeline-wide issue under the header');
    await m.click(card('review'));
    const inspector = document.querySelector('[data-pipeline-inspector="review"]')!;
    const agent = inspector.querySelector('[data-edit-agent]')!;
    assert.ok(agent.querySelector('[data-step-issues]')?.textContent?.includes('model not served by this backend'), 'beside the model');
    // An issue about the step's ways out as a whole heads its transitions.
    const transitions = inspector.querySelector('[data-edit-transitions]')!;
    assert.ok(transitions.querySelector('[data-step-issues]')?.textContent?.includes('the terminal step cannot be reached'), 'beside the transitions');
  } finally {
    await m.unmount();
  }
});

test('a proof opens in a popover; the row keeps its shape until validated', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const row = () => document.querySelector('[data-pipeline-inspector="review"] [data-proof-open="review_verdict"]')!;
    assert.equal(row().textContent?.startsWith('verdict is pass'), true);
    await m.click(row());
    await m.until(() => !!document.querySelector('[data-proof-popover="review_verdict"]'), 'the popover');
    await type(m, document.querySelector('[data-proof-equals]'), 'changes_requested');
    assert.equal(row().textContent?.startsWith('verdict is pass'), true, 'unchanged until validated');
    await m.click(document.querySelector('[data-proof-validate]'));
    await m.until(() => !document.querySelector('[data-proof-popover]'), 'closed');
    assert.equal(row().textContent?.startsWith('verdict is changes_requested'), true);
    // Removing it from the popover leaves the review without a proof.
    await m.click(row());
    await m.until(() => !!document.querySelector('[data-proof-remove]'), 'the popover again');
    await m.click(document.querySelector('[data-proof-remove]'));
    await m.until(() => !document.querySelector('[data-pipeline-inspector="review"] [data-proof-open]'), 'the proof removed');
  } finally {
    await m.unmount();
  }
});

test('"Approved by you" is offered on any part step, once, and says who approves and what changes requested do', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const inspector = () => document.querySelector('[data-pipeline-inspector="review"]')!;
    await m.click(inspector().querySelector('[data-proof-add="approved_by_human"]'));
    const row = () => inspector().querySelector('[data-proof-open="approved_by_human"]');
    await m.until(() => !!row(), 'the approval row');
    assert.ok(!inspector().querySelector('[data-proof-add="approved_by_human"]'), 'one approval per step');
    assert.match(row()?.textContent ?? '', /^Approved by you/);
    // The review loops back to its code step: a request for changes goes there, bounded.
    assert.equal(row()?.closest('[data-proof]')?.getAttribute('data-otherwise'), 'loop');
    assert.match(row()?.textContent ?? '', /If they request changes: back to .+ with their comment, at most 5 rounds/);
    assert.match(card('review')?.querySelector('[data-leaves-when]')?.textContent ?? '', /approved by you/);

    await m.click(row());
    await m.until(() => !!document.querySelector('[data-proof-popover="approved_by_human"]'), 'the popover');
    const popover = document.querySelector('[data-proof-popover="approved_by_human"]')!;
    assert.ok(!popover.querySelector('[data-proof-field]'), 'the approval reads no field');
    assert.match(popover.querySelector('[data-proof-approvers]')?.textContent ?? '', /owner or an administrator.*Never an agent/);
    assert.match(popover.textContent ?? '', /If they request changes/);
    assert.match(popover.textContent ?? '', /Nothing expires/);
    await m.click(popover.querySelector('[data-proof-validate]'));
    await m.until(() => !document.querySelector('[data-proof-popover]'), 'closed');

    // A code step has no way back: the chain waits for its pilot.
    await m.click(card('code'));
    const code = () => document.querySelector('[data-pipeline-inspector="code"]')!;
    await m.click(code().querySelector('[data-proof-add="approved_by_human"]'));
    await m.until(() => !!code().querySelector('[data-proof="approved_by_human"]'), 'the approval on the code step');
    assert.equal(code().querySelector('[data-proof="approved_by_human"]')?.getAttribute('data-otherwise'), 'waits');
    assert.match(code().textContent ?? '', /the chain waits and Timon tells its pilot/);
    // The free graph: the request for changes may lead on to a later step, never back from the first one.
    assert.deepEqual(Array.from(code().querySelector<HTMLSelectElement>('[data-edit-fail]')!.options).map((o) => o.textContent),
      ['End verification', 'On to Review', 'On to Merge']);

    // A merge a person approves may send the work back to the code step.
    await m.click(card('merge'));
    const merge = () => document.querySelector('[data-pipeline-inspector="merge"]')!;
    assert.ok(!merge().querySelector('[data-edit-fail]'), 'a merge alone never fails');
    await m.click(merge().querySelector('[data-proof-add="approved_by_human"]'));
    await m.until(() => !!merge().querySelector('[data-edit-fail]'), 'the way back offered');
    await type(m, merge().querySelector('[data-edit-fail]'), 'code');
    await m.until(() => merge().querySelector('[data-proof="approved_by_human"]')?.getAttribute('data-otherwise') === 'loop', 'the loop');
  } finally {
    await m.unmount();
  }
});

test('a read-only pipeline shows its approval without the popover', async () => {
  const m = await mount([], { can: false, respond: ({ url }) => {
    if (url !== '/api/ui/kanban/pipelines') return undefined;
    const approved = userPipeline();
    approved.steps[2]!.proof = [{ id: 'approved_by_human' }];
    return Response.json({ pipelines: [approved] });
  } });
  try {
    await openUserPipeline(m);
    await m.click(card('merge'));
    const inspector = document.querySelector('[data-pipeline-inspector="merge"]')!;
    assert.ok(!inspector.querySelector('[data-proof-open]'));
    assert.match(inspector.querySelector('[data-proof="approved_by_human"]')?.textContent ?? '', /Approved by you.*the chain waits/);
  } finally {
    await m.unmount();
  }
});

test('the contract, the agent type, the fail transition and its rounds are edited in the inspector', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const inspector = () => document.querySelector('[data-pipeline-inspector="review"]')!;
    // A step stored with a post: picking an agent type converts it, its
    // repository setting and pass rule read from what it was.
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-edit-agent-type]')!.value, 'reviewer');
    assert.ok(inspector().querySelector('[data-legacy-runner="post"]'));
    await type(m, inspector().querySelector('[data-edit-agent-type]'), 'research');
    assert.ok(!inspector().querySelector('[data-legacy-runner]'));
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-edit-repository]')!.value, 'reads_worktree');
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-edit-pass-when]')!.value, 'decision');
    assert.deepEqual(Array.from(inspector().querySelectorAll<HTMLInputElement>('[data-edit-passing-value]')).map((el) => [el.getAttribute('data-edit-passing-value'), el.checked]),
      [['pass', true], ['changes_requested', false]]);
    await m.click(inspector().querySelector('[data-edit-field-add]'));
    await m.until(() => !!inspector().querySelector('[data-output-field="field"]'), 'the new field');
    await type(m, inspector().querySelector('[data-output-field="field"] [data-edit-field-type]'), 'enum');
    await type(m, inspector().querySelector('[data-output-field="field"] [data-edit-field-values]'), 'low, high', true);
    await type(m, inspector().querySelector('[data-edit-max-iterations]'), '7');
    assert.equal(document.querySelector('g[data-arrow="loop"]')?.textContent, 'max 7');
    await type(m, inspector().querySelector('[data-edit-fail]'), '');
    assert.ok(!document.querySelector('g[data-arrow="loop"]'), 'no loop drawn once the fail is gone');
    assert.equal(card('review')!.textContent?.includes('run by a Research agent'), true);
    assert.deepEqual(Array.from(inspector().querySelectorAll('[data-output-field]')).map((el) => el.getAttribute('data-output-field')),
      ['verdict', 'field']);
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-output-field="field"] [data-edit-field-type]')!.value, 'enum');
  } finally {
    await m.unmount();
  }
});

test('a new pipeline is created through POST; deleting one asks first', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  let answer = false;
  const asked: string[] = [];
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  let stored: KanbanPipelineView | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'POST') {
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        stored = { ...userPipeline(), id: 'quick', name: sent.name, version: 1, steps: sent.steps };
        return json(201, { pipeline: stored });
      }
      if (url === '/api/ui/kanban/pipelines' && stored) return Response.json({ pipelines: [...m.builtins, userPipeline(), stored] });
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'DELETE') return Response.json({ ok: true, id: 'review-twice' });
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft');
    // It starts empty: no step, one control to add the first, no inspector.
    assert.ok(document.querySelector('[data-pipeline-empty]'), 'an empty canvas');
    assert.deepEqual(allCards(), []);
    assert.ok(document.querySelector('[data-add-first-step]'));
    assert.ok(!document.querySelector('[data-pipeline-inspector]'));
    await type(m, document.querySelector('[data-pipeline-name]'), 'Quick');
    // Saved with no step: refused under the canvas, nothing sent.
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-no-steps]'), 'the refusal under the canvas');
    assert.ok(document.querySelector('[data-pipeline-empty] [data-pipeline-no-steps]'), 'said under the canvas');
    assert.equal(m.sent.some((s) => s.method === 'POST'), false, 'nothing sent');
    // The first step, from the same list as every "+".
    await m.click(document.querySelector('[data-add-first-step]'));
    await m.until(() => !!document.querySelector('[data-insert-kind="human"]'), 'the step list');
    assert.ok(document.querySelector('[data-insert-new-type]'), '"Create a new step type…" is offered');
    assert.ok(!document.querySelector('[data-insert-kind="doc"]'), 'never a doc first');
    await m.click(document.querySelector('[data-insert-kind="code"]'));
    await m.until(() => stackCards().length === 1, 'the first step');
    assert.ok(!document.querySelector('[data-pipeline-no-steps]'), 'the refusal goes with the empty canvas');
    assert.ok(document.querySelector('[data-pipeline-inspector="code"]'), 'the first step selected');
    assert.ok(document.querySelector('[data-insert-after="code"]'), 'and its "+" for the next');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => m.sent.some((s) => s.method === 'POST' && s.url === '/api/ui/kanban/pipelines'), 'the POST');
    const post = m.sent.find((s) => s.method === 'POST')!.body as { name: string; steps: Array<{ id: string; terminal: boolean }>; version?: number };
    assert.equal(post.name, 'Quick');
    assert.deepEqual(post.steps.map((s) => [s.id, s.terminal]), [['code', true]]);
    assert.equal('version' in post, false);
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="quick"]'), 'the stored pipeline selected');

    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the pipeline to delete');
    await m.click(document.querySelector('[data-pipeline-delete]'));
    await m.until(() => asked.length === 1, 'the question');
    assert.equal(m.sent.some((s) => s.method === 'DELETE'), false, 'no answer, no delete');
    answer = true;
    await m.click(document.querySelector('[data-pipeline-delete]'));
    await m.until(() => m.sent.some((s) => s.method === 'DELETE'), 'the DELETE');
    assert.equal(asked[1], 'Delete the pipeline “Review twice”?');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a pipeline says which projects start in it by default, and its deletion tells them they fall back', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const asked: Array<{ title: string; description?: string }> = [];
  answerConfirmsForTests((request) => { asked.push(request); return false; });
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines' && method === 'GET'
      ? Response.json({ pipelines: [...m.builtins, { ...userPipeline(), default_for: ['acme', 'shop'] }] })
      : undefined),
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-item="review-twice"]'), 'the list');
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-default-for]'), 'the read-only line');
    assert.equal(document.querySelector('[data-pipeline-default-for]')!.textContent, 'Default pipeline of the projects acme, shop');
    await m.click(document.querySelector('[data-pipeline-delete]'));
    await m.until(() => asked.length === 1, 'the question');
    assert.match(asked[0]!.description ?? '', /It is the default pipeline of acme, shop: their new work will follow the next default\.$/);
    assert.equal(m.sent.some((s) => s.method === 'DELETE'), false);
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a pipeline never saved offers Cancel, not Delete; Cancel asks only once it holds steps', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  let answer = false;
  const asked: string[] = [];
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  const m = await mount([], { can: true });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft');
    assert.ok(document.querySelector('[data-pipeline-cancel]'), 'Cancel on a draft');
    assert.ok(!document.querySelector('[data-pipeline-delete]'), 'no Delete: nothing is stored');
    // Empty: cancelled at once, nothing asked, nothing sent.
    await m.click(document.querySelector('[data-pipeline-cancel]'));
    await m.until(() => !document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft dropped');
    assert.deepEqual(asked, []);
    assert.equal(m.sent.some((s) => s.method === 'DELETE'), false);

    // With a step: asked first, kept on "no".
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-add-first-step]'), 'a new draft');
    await m.click(document.querySelector('[data-add-first-step]'));
    await m.until(() => !!document.querySelector('[data-insert-kind="code"]'), 'the step list');
    await m.click(document.querySelector('[data-insert-kind="code"]'));
    await m.until(() => stackCards().length === 1, 'the first step');
    await m.click(document.querySelector('[data-pipeline-cancel]'));
    await m.until(() => asked.length === 1, 'the question');
    assert.equal(asked[0], 'Discard this new pipeline?');
    assert.ok(document.querySelector('[data-pipeline-canvas=":new"]'), 'kept on "no"');
    answer = true;
    await m.click(document.querySelector('[data-pipeline-cancel]'));
    await m.until(() => !document.querySelector('[data-pipeline-canvas=":new"]'), 'dropped on "yes"');
    assert.equal(m.sent.some((s) => s.method === 'DELETE'), false, 'never a DELETE');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a step that can be deleted offers Delete both on its card and in the inspector, the first step included', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    const first = stackCards()[0]!;
    await m.click(document.querySelector(`[data-step-menu="${first}"]`));
    await m.until(() => !!document.querySelector(`[data-step-menu-replace="${first}"]`), 'the card menu');
    assert.ok(document.querySelector(`[data-step-menu-remove="${first}"]`), 'Delete on the card of the first step');
    await m.click(document.querySelector(`[data-step-menu="${first}"]`));
    await m.click(card(first));
    await m.until(() => !!document.querySelector(`[data-step-actions="${first}"]`), 'the inspector menu');
    await m.click(document.querySelector(`[data-step-actions="${first}"]`));
    await m.until(() => !!document.querySelector(`[data-step-replace="${first}"]`), 'its items');
    assert.ok(document.querySelector(`[data-step-remove="${first}"]`), 'Delete in the inspector too');
    await m.click(document.querySelector(`[data-step-remove="${first}"]`));
    await m.until(() => !stackCards().includes(first), 'the first step deleted');
  } finally {
    await m.unmount();
  }
});

test('the lists of the step inspector share one bordered style, their chevron off the border', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    const selects = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-pipeline-inspector] select'));
    assert.ok(selects.length > 0, 'the inspector has lists');
    for (const select of selects) {
      assert.match(select.className, /\bborder-input\b/, 'bordered');
      assert.match(select.className, /\bappearance-none\b/, 'the browser arrow is replaced');
      assert.match(select.className, /\bpr-8\b/, 'room for the chevron');
      assert.ok(select.parentElement!.querySelector('svg'), 'its own chevron');
    }
    const model = document.querySelector('[data-edit-model] button');
    if (model) assert.match(model.className, /\bborder-input\b/, 'the model picker has the same surface');
  } finally {
    await m.unmount();
  }
});

test('with unsaved changes, closing or reloading the page (beforeunload) and leaving it by an in-app link ask first', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const asked: string[] = [];
  answerConfirmsForTests((request) => { asked.push(request.title); return false; });
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    const link = document.createElement('a');
    link.href = '/kanban';
    document.body.appendChild(link);
    const follow = () => {
      const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      link.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // Closing or reloading the page: the browser asks when `beforeunload` is cancelled.
    const unload = () => {
      const event = new window.Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // Nothing unsaved: the link is not questioned (jsdom does not navigate).
    link.addEventListener('click', (e) => e.preventDefault(), { once: true });
    follow();
    assert.equal(asked.length, 0);
    assert.equal(unload(), false, 'closing is not questioned');

    await type(m, document.querySelector('[data-edit-instructions]'), 'Unsaved.');
    assert.equal(unload(), true, 'closing or reloading asks');
    assert.equal(follow(), true, 'held');
    await m.until(() => asked.length === 1, 'the question');
    assert.equal(asked[0], 'Leave with unsaved changes?');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a draft saves the version it was read at, even once the list moved on: a change made elsewhere still answers 409', async () => {
  let version = 2;
  const copy = (): KanbanPipelineView => ({ ...userPipeline(), id: 'full-copy', name: 'Copy of full', version: 1 });
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      // Duplicating another pipeline reads the list again; meanwhile someone saved this one.
      if (url === '/api/ui/kanban/pipelines/full/duplicate' && method === 'POST') { version = 3; return json(201, { pipeline: copy() }); }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && version === 3) {
        return Response.json({ pipelines: [...m.builtins, { ...userPipeline(), instructions: 'x', version: 3 }, copy()] });
      }
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return (body as { version: number }).version === 3
          ? Response.json({ pipeline: { ...userPipeline(), version: 4 } })
          : json(409, { error: 'pipeline "review-twice" is at version 3, not 2: reload it', code: 'kanban_pipeline_conflict', params: { detail: 'x' } });
      }
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-edit-instructions]'), 'Edited from version 2.');
    await m.click(document.querySelector('[data-pipeline-item="full"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-duplicate]'), 'full');
    await m.click(document.querySelector('[data-pipeline-duplicate]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full-copy"]'), 'the list read again');
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => (document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement | null)?.value === 'Edited from version 2.', 'the draft kept');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    assert.equal((patches(m)[0]!.body as { version: number }).version, 2, 'the draft\'s version, not the list\'s');
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');
    assert.ok(document.querySelector('[data-pipeline-item="review-twice"] [data-unsaved-dot]'), 'the draft is still there');
  } finally {
    await m.unmount();
  }
});

test('while a save is in flight the draft cannot change, and a second save is not sent', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let stored: KanbanPipelineView | null = null;
  const m = await mount([], {
    can: true,
    respond: async ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && stored) {
        return Response.json({ pipelines: [...m.builtins, stored] });
      }
      if (url !== '/api/ui/kanban/pipelines/review-twice' || method !== 'PATCH') return undefined;
      await held;
      const { name, steps } = body as Pick<KanbanPipelineView, 'name' | 'steps'>;
      stored = { ...userPipeline(), name, steps, version: 3 };
      return Response.json({ pipeline: stored });
    },
  });
  try {
    await openUserPipeline(m);
    const instructions = () => document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement;
    await type(m, instructions(), 'Sent.');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).disabled, true, 'the name is held');
    assert.equal(instructions().matches(':disabled'), true, 'the inspector is held');
    assert.equal((document.querySelector('[data-insert-after="merge"]') as HTMLButtonElement).disabled, true, 'no step inserted');
    // Typed anyway (a control the fieldset does not reach, a plugin): refused.
    await type(m, instructions(), 'Changed during the save.');
    await type(m, document.querySelector('[data-pipeline-name]'), 'Renamed during the save');
    await m.React.act(async () => { (document.querySelector('[data-pipeline-save]') as HTMLButtonElement).click(); });
    await m.React.act(async () => { release(); });
    await m.until(() => !document.querySelector('[data-unsaved-dot]'), 'saved, nothing left unsaved');
    assert.equal(patches(m).length, 1, 'one save');
    assert.equal((patches(m)[0]!.body as { steps: KanbanPipelineView['steps'] }).steps[0]!.instructions, 'Sent.');
    assert.equal(instructions().value, 'Sent.');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).value, 'Review twice');
    assert.equal(instructions().matches(':disabled'), false, 'editable again');
  } finally {
    await m.unmount();
  }
});

test('a contract field cannot be renamed onto another field: both stay, with their proofs', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const inspector = () => document.querySelector('[data-pipeline-inspector="review"]')!;
    await m.click(inspector().querySelector('[data-edit-field-add]'));
    await m.until(() => !!inspector().querySelector('[data-output-field="field"]'), 'the new field');
    const name = () => inspector().querySelector('[data-output-field="field"] [data-edit-field-name]');
    await type(m, name(), 'verdict');
    assert.ok(inspector().querySelector('[data-field-name-taken]')?.textContent?.includes('already has a field named verdict'));
    await type(m, name(), 'verdict', true);
    assert.deepEqual(Array.from(inspector().querySelectorAll('[data-output-field]')).map((el) => el.getAttribute('data-output-field')),
      ['verdict', 'field']);
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-output-field="verdict"] [data-edit-field-type]')!.value, 'enum');
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-output-field="field"] [data-edit-field-type]')!.value, 'text');
    assert.equal(inspector().querySelector('[data-proof-open="review_verdict"]')?.textContent?.startsWith('verdict is pass'), true);
  } finally {
    await m.unmount();
  }
});

test('a pipeline stored as "new-pipeline" is a pipeline like any other: saved through PATCH, deleted through DELETE', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  answerConfirmsForTests(() => true);
  let stored: KanbanPipelineView | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      const sent = body as { name: string; steps: KanbanPipelineView['steps']; version?: number };
      if (url === '/api/ui/kanban/pipelines' && method === 'POST') {
        // The daemon names it after its name, as `freeIdFrom` does.
        stored = { ...userPipeline(), id: 'new-pipeline', name: sent.name, version: 1, steps: sent.steps };
        return json(201, { pipeline: stored });
      }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && stored) return Response.json({ pipelines: [...m.builtins, userPipeline(), stored] });
      if (url === '/api/ui/kanban/pipelines/new-pipeline' && method === 'PATCH' && stored) {
        stored = { ...stored, name: sent.name, steps: sent.steps, version: stored.version + 1 };
        return Response.json({ pipeline: stored });
      }
      if (url === '/api/ui/kanban/pipelines/new-pipeline' && method === 'DELETE') { stored = null; return Response.json({ ok: true, id: 'new-pipeline' }); }
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft');
    await addFirstStep(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'New pipeline');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="new-pipeline"]'), 'the stored pipeline');
    assert.ok(!document.querySelector('[data-pipeline-item=":new"]'), 'the draft is gone');

    // Re-opened and saved again: an update of the stored one.
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'another one');
    await m.click(document.querySelector('[data-pipeline-item="new-pipeline"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="new-pipeline"]'), 'back');
    await type(m, document.querySelector('[data-edit-instructions]'), 'Again.');
    assert.ok(document.querySelector('[data-pipeline-discard]'), 'a stored pipeline\'s draft can be discarded');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    assert.equal(patches(m)[0]!.url, '/api/ui/kanban/pipelines/new-pipeline');
    assert.equal((patches(m)[0]!.body as { version: number }).version, 1);
    assert.equal(m.sent.filter((s) => s.method === 'POST').length, 1, 'not created twice');
    await m.until(() => !document.querySelector('[data-unsaved-dot]'), 'saved');

    // A new draft beside it does not take its place.
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-item=":new"]'), 'a second draft');
    assert.ok(document.querySelector('[data-pipeline-item="new-pipeline"]'));

    await m.click(document.querySelector('[data-pipeline-item="new-pipeline"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="new-pipeline"]'), 'the stored one');
    await m.click(document.querySelector('[data-pipeline-delete]'));
    await m.until(() => m.sent.some((s) => s.method === 'DELETE'), 'the DELETE');
    assert.equal(m.sent.find((s) => s.method === 'DELETE')!.url, '/api/ui/kanban/pipelines/new-pipeline');
    await m.until(() => !document.querySelector('[data-pipeline-item="new-pipeline"]'), 'deleted');
    assert.ok(document.querySelector('[data-pipeline-item=":new"]'), 'the draft is left alone');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('history Back and Forward between app routes are not questioned: the draft is kept and recovered on return', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const asked: string[] = [];
  answerConfirmsForTests((request) => { asked.push(request.title); return false; });
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-edit-instructions]'), 'Kept across Back.');
    // The page came from the board: Back returns there, the route unmounts the
    // page without any event the page can hold; Forward mounts it again.
    window.history.replaceState(null, '', '/kanban');
    window.history.pushState(null, '', '/kanban/pipelines?project=acme');
    const popped = () => new Promise<void>((r) => window.addEventListener('popstate', () => r(), { once: true }));
    await m.leaveAndReturn(async () => {
      const back = popped();
      window.history.back();
      await back;
      assert.equal(window.location.pathname, '/kanban');
      const forward = popped();
      window.history.forward();
      await forward;
    });
    await m.until(() => !!document.querySelector('[data-pipeline-item="review-twice"] [data-unsaved-dot]'), 'the draft marked again');
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the pipeline');
    assert.equal((document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement).value, 'Kept across Back.');
    // And the questioned ways out still ask.
    const link = document.createElement('a');
    link.href = '/kanban';
    document.body.appendChild(link);
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, 'held');
    await m.until(() => asked.length === 1, 'the question');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a save still running when the page is left ends once: the page mounted again waits for it and keeps no draft', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let stored: KanbanPipelineView | null = null;
  const m = await mount([], {
    can: true,
    respond: async ({ url, method, body }) => {
      if (url !== '/api/ui/kanban/pipelines') return undefined;
      if (method === 'POST') {
        await held;
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        stored = { ...userPipeline(), id: 'quick', name: sent.name, version: 1, steps: sent.steps };
        return json(201, { pipeline: stored });
      }
      return stored ? Response.json({ pipelines: [...m.builtins, userPipeline(), stored] }) : undefined;
    },
  });
  const posts = () => m.sent.filter((s) => s.method === 'POST' && s.url === '/api/ui/kanban/pipelines');
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft');
    await addFirstStep(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'Quick');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => posts().length === 1, 'the POST');

    // Left and back while the POST is held: the editor that sent it is gone.
    await m.leaveAndReturn();
    await m.until(() => !!document.querySelector('[data-pipeline-item=":new"]'), 'the draft, still pending');
    await m.click(document.querySelector('[data-pipeline-item=":new"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the pending draft');
    const save = () => document.querySelector('[data-pipeline-save]') as HTMLButtonElement;
    assert.equal(save().disabled, true, 'the save still running is seen');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).disabled, true, 'the draft is held');
    // Pressed anyway: nothing is sent a second time.
    await m.React.act(async () => { save().click(); });
    assert.equal(posts().length, 1);

    await m.React.act(async () => { release(); });
    await m.until(() => !!document.querySelector('[data-pipeline-item="quick"]'), 'the stored pipeline listed');
    await m.until(() => !document.querySelector('[data-pipeline-item=":new"]'), 'no draft left');
    assert.equal(posts().length, 1, 'one pipeline created');
    assert.ok(!document.querySelector('[data-unsaved-dot]'), 'nothing left unsaved');
    const store = await import('./pipeline-draft-store');
    assert.equal(store.keptDrafts('').size, 0, 'no draft kept for the next visit');
    assert.equal(store.isWriting(''), false);

    // And a further visit offers nothing to create again.
    await m.leaveAndReturn();
    await m.until(() => !!document.querySelector('[data-pipeline-item="quick"]'), 'the stored pipeline');
    assert.ok(!document.querySelector('[data-pipeline-item=":new"]'));
    assert.equal(posts().length, 1);
  } finally {
    await m.unmount();
  }
});

test('a conflict reload that cannot read the list keeps the draft and the conflict, and can be tried again', async () => {
  let failReads = false;
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return json(409, { error: 'pipeline "review-twice" is at version 3, not 2: reload it', code: 'kanban_pipeline_conflict' });
      }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && failReads) return json(503, { error: 'the daemon is restarting' });
      return undefined;
    },
  });
  const name = () => (document.querySelector('[data-pipeline-name]') as HTMLInputElement).value;
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'Review twice, strictly');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');

    failReads = true;
    const reads = () => m.sent.filter((s) => s.method === 'GET' && s.url === '/api/ui/kanban/pipelines').length;
    const before = reads();
    await m.click(document.querySelector('[data-pipeline-reload]'));
    await m.until(() => !!document.querySelector('[data-pipeline-reload-error]'), 'the failed read said');
    assert.equal(reads(), before + 1, 'the list was asked for');
    assert.ok(document.querySelector('[data-pipeline-conflict]'), 'the conflict stays');
    assert.ok(document.querySelector('[data-pipeline-canvas="review-twice"]'), 'the pipeline stays on screen');
    assert.equal(name(), 'Review twice, strictly', 'the draft is kept');
    assert.ok(document.querySelector('[data-pipeline-item="review-twice"] [data-unsaved-dot]'), 'still marked unsaved');

    failReads = false;
    await m.click(document.querySelector('[data-pipeline-reload]'));
    await m.until(() => !document.querySelector('[data-pipeline-conflict]'), 'reloaded');
    assert.equal(name(), 'Review twice', 'the stored version, once it was read');
    assert.ok(!document.querySelector('[data-pipeline-reload-error]'));
  } finally {
    await m.unmount();
  }
});

/** `examples/plugin-pipeline-editor`, loaded as the platform loads it: `react` and `@timon/ui` are the platform's own. */
async function loadExample(): Promise<{ apply: (ctx: unknown) => () => void; cleanup: () => void }> {
  const source = readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-pipeline-editor', 'lib', 'client.js'), 'utf8');
  const platform = source
    .replace(/import React from 'react'\n/, 'const React = globalThis.__pipelineTestReact\n')
    .replace(/import \{([^}]*)\} from '@timon\/ui'\n/, 'const {$1} = globalThis.__pipelineTestUi\n');
  assert.notEqual(platform, source, 'the client still imports react and @timon/ui');
  const React = await import('react');
  const { UI_KIT } = await import('@/lib/plugin-host/ui-kit');
  Object.assign(globalThis, { __pipelineTestReact: React, __pipelineTestUi: UI_KIT });
  const dir = mkdtempSync(join(tmpdir(), 'plugin-pipeline-editor-'));
  const file = join(dir, 'client.mjs');
  writeFileSync(file, platform);
  const mod = await import(pathToFileURL(file).href) as { apply: (ctx: unknown) => () => void };
  return { apply: mod.apply, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the examples/plugin-pipeline-editor template edits and saves a pipeline with the SDK alone', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      ? json(400, { error: 'invalid pipeline', issues: [{ path: ['steps', 0, 'instructions'], message: 'too long', step: 'code' }] })
      : undefined),
  });
  const example = await loadExample();
  const off = example.apply({ id: 'example-pipeline-editor', slots: {
    register: (options: { slot: string }, Component: ComponentType) => m.slots.register({ ...options, pluginId: 'example-pipeline-editor' }, Component),
  } });
  try {
    await m.render();
    await m.until(() => document.querySelectorAll('[data-example-pick]').length === 6, 'the template\'s list');
    assert.ok(!document.querySelector('[data-pipeline-canvas]'), 'the product\'s editor is not painted under it');
    assert.ok(document.querySelector('[data-example-duplicate]'), 'a built-in offers its copy');
    await m.click(document.querySelector('[data-example-pick="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-example-pipeline="review-twice"]'), 'the user pipeline');
    await type(m, document.querySelector('[data-example-step="code"] textarea'), 'Name the tests you ran.');
    assert.ok(document.querySelector('[data-example-pick="review-twice"]')?.textContent?.includes('unsaved'));
    await m.click(document.querySelector('[data-example-save]'));
    await m.until(() => !!document.querySelector('[data-example-issue="code"]'), 'the issue on its step');
    const body = patches(m)[0]!.body as { version: number; steps: KanbanPipelineView['steps'] };
    assert.equal(body.version, 2);
    assert.equal(body.steps[0]!.instructions, 'Name the tests you ran.');
    assert.equal(body.steps[1]!.backend, 'claude', 'the fields it did not touch are kept');
  } finally {
    off();
    example.cleanup();
    await m.unmount();
  }
});

test('the template settles a conflict through the host: the draft goes only once the list was read', async () => {
  let failReads = false;
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return json(409, { error: 'changed elsewhere', code: 'kanban_pipeline_conflict' });
      }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && failReads) return json(503, { error: 'the daemon is restarting' });
      return undefined;
    },
  });
  const example = await loadExample();
  const off = example.apply({ id: 'example-pipeline-editor', slots: {
    register: (options: { slot: string }, Component: ComponentType) => m.slots.register({ ...options, pluginId: 'example-pipeline-editor' }, Component),
  } });
  const unsaved = () => !!document.querySelector('[data-example-pick="review-twice"]')?.textContent?.includes('unsaved');
  const reloadButton = () => Array.from(document.querySelectorAll('[role="alert"] button')).find((b) => b.textContent === 'Reload') ?? null;
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-example-pick="review-twice"]'), 'the template\'s list');
    await m.click(document.querySelector('[data-example-pick="review-twice"]'));
    await m.until(() => !!document.querySelector('[data-example-pipeline="review-twice"]'), 'the user pipeline');
    await type(m, document.querySelector('[data-example-name]'), 'Renamed here');
    await m.click(document.querySelector('[data-example-save]'));
    await m.until(() => !!reloadButton(), 'the conflict');

    failReads = true;
    await m.click(reloadButton());
    await m.until(() => !!document.querySelector('[role="alert"]')?.textContent?.includes('restarting'), 'the failed read said');
    assert.ok(reloadButton(), 'the conflict stays, to try again');
    assert.equal(unsaved(), true, 'the draft is kept');
    assert.equal((document.querySelector('[data-example-name]') as HTMLInputElement).value, 'Renamed here');

    failReads = false;
    await m.click(reloadButton());
    await m.until(() => !reloadButton(), 'settled');
    assert.equal(unsaved(), false, 'the draft dropped once the list was read');
    assert.equal((document.querySelector('[data-example-name]') as HTMLInputElement).value, 'Review twice');
  } finally {
    off();
    example.cleanup();
    await m.unmount();
  }
});

/** A stored pipeline whose id reads `Object.prototype` from a plain object, as are its step and role. */
function constructorPipeline(): KanbanPipelineView {
  return {
    id: 'constructor', name: 'Constructor', version: 4, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2,
    steps: [
      step('constructor', 'code', { role: 'constructor', on: { pass: 'review' } }),
      step('review', 'review', {
        output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        on: { pass: 'merge', fail: 'constructor' },
      }),
      step('merge', 'merge', { terminal: true }),
    ],
  };
}

test('a pipeline stored as "constructor" is listed, edited, marked and saved like any other', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'GET') {
        return Response.json({ pipelines: [...m.builtins, userPipeline(), constructorPipeline()] });
      }
      if (url === '/api/ui/kanban/pipelines/constructor' && method === 'PATCH') {
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        return Response.json({ pipeline: { ...constructorPipeline(), name: sent.name, steps: sent.steps, version: 5 } });
      }
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-item="constructor"]'), 'the list');
    assert.equal(document.querySelectorAll('[data-unsaved-dot]').length, 0, 'nothing is marked unsaved');
    await m.click(document.querySelector('[data-pipeline-item="constructor"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="constructor"]'), 'the pipeline');
    assert.ok(card('constructor'), 'its step named "constructor" is drawn');
    assert.equal(document.body.textContent!.includes('native code'), false, 'no role or agent read from Object.prototype');
    assert.ok(!document.querySelector('[data-pipeline-write-error], [data-pipeline-conflict]'), 'no note read from Object.prototype');

    await type(m, document.querySelector('[data-pipeline-name]'), 'Constructor, renamed');
    await m.until(() => !!document.querySelector('[data-pipeline-item="constructor"] [data-unsaved-dot]'), 'marked unsaved');
    assert.equal(document.querySelectorAll('[data-unsaved-dot]').length, 1, 'only that one');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !document.querySelector('[data-unsaved-dot]'), 'saved');
    const patch = m.sent.find((s) => s.method === 'PATCH')!;
    assert.equal(patch.url, '/api/ui/kanban/pipelines/constructor');
    assert.equal((patch.body as { version: number }).version, 4);
  } finally {
    await m.unmount();
  }
});

test('the draft store keys drafts by id: "constructor" is a pipeline, not Object.prototype\'s', async () => {
  const store = await import('./pipeline-draft-store');
  store.resetKeptDraftsForTests();
  assert.equal(store.keptDrafts('u1').get('constructor'), undefined);
  assert.equal(store.keptDrafts('u1').has('constructor'), false);
  const draft = constructorPipeline();
  store.updateDrafts('u1', (all) => new Map(all).set('constructor', draft));
  assert.equal(store.keptDrafts('u1').get('constructor'), draft);
  assert.deepEqual([...store.keptDrafts('u1').keys()], ['constructor']);
  store.resetKeptDraftsForTests();
});

test('while a conflict reload reads the list, Reload and editing wait, and only the draft agreed to goes', async () => {
  let release: (() => void) | null = null;
  let hold = false;
  const m = await mount([], {
    can: true,
    respond: async ({ url, method }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return json(409, { error: 'pipeline "review-twice" is at version 3, not 2: reload it', code: 'kanban_pipeline_conflict' });
      }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && hold) {
        await new Promise<void>((r) => { release = r; });
      }
      return undefined;
    },
  });
  const nameField = () => document.querySelector('[data-pipeline-name]') as HTMLInputElement;
  const reloadButton = () => document.querySelector('[data-pipeline-reload]') as HTMLButtonElement;
  const reads = () => m.sent.filter((s) => s.method === 'GET' && s.url === '/api/ui/kanban/pipelines').length;
  try {
    await openUserPipeline(m);
    await type(m, nameField(), 'Review twice, strictly');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');

    hold = true;
    const before = reads();
    await m.click(reloadButton());
    await m.until(() => release !== null, 'the read pending');
    assert.equal(reloadButton().disabled, true, 'Reload waits for the read');
    assert.equal(nameField().disabled, true, 'the name waits for the read');
    assert.equal(document.querySelector<HTMLButtonElement>('[data-pipeline-save]')!.textContent, 'Save', 'Save does not claim to be saving');
    // A second Reload, and an edit, while the read runs: neither goes through.
    reloadButton().disabled = false;
    await m.click(reloadButton());
    await type(m, nameField(), 'Typed during the read');
    assert.equal(reads(), before + 1, 'one read');
    assert.equal(nameField().value, 'Review twice, strictly', 'the edit was refused');

    // A newer draft of the same pipeline, put in by another way than this
    // editor while the read runs: it is not the one the person agreed to drop.
    const store = await import('./pipeline-draft-store');
    const agreed = store.keptDrafts('').get('review-twice')!;
    const newer = { ...agreed, name: 'Newer than the reload' };
    await m.React.act(async () => { store.updateDrafts('', (all) => new Map(all).set('review-twice', newer)); });
    hold = false;
    await m.React.act(async () => { release!(); });
    await m.until(() => !document.querySelector('[data-pipeline-conflict]'), 'the conflict settled');
    assert.equal(store.keptDrafts('').get('review-twice'), newer, 'the newer draft stays');
    await m.until(() => nameField().value === 'Newer than the reload' && !nameField().disabled, 'editable again, the newer draft shown');
  } finally {
    await m.unmount();
  }
});

test('the agreed draft alone goes after a delayed conflict reload', async () => {
  let release: (() => void) | null = null;
  let hold = false;
  const m = await mount([], {
    can: true,
    respond: async ({ url, method }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return json(409, { error: 'changed elsewhere', code: 'kanban_pipeline_conflict' });
      }
      if (url === '/api/ui/kanban/pipelines' && method === 'GET' && hold) {
        await new Promise<void>((r) => { release = r; });
      }
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'Mine, conflicting');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');
    hold = true;
    await m.click(document.querySelector('[data-pipeline-reload]'));
    await m.until(() => release !== null, 'the read pending');
    hold = false;
    await m.React.act(async () => { release!(); });
    await m.until(() => !document.querySelector('[data-pipeline-conflict]'), 'the conflict settled');
    const store = await import('./pipeline-draft-store');
    assert.equal(store.keptDrafts('').has('review-twice'), false, 'the draft agreed to is gone');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).value, 'Review twice');
  } finally {
    await m.unmount();
  }
});

test('a create refused with 409 (no free id for its name) is no conflict: the draft stays, a rename saves it', async () => {
  let posts = 0;
  let stored: KanbanPipelineView | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'POST') {
        posts += 1;
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        if (sent.name === 'Taken') return json(409, { error: 'no free id is left for the name "Taken": choose another name' });
        stored = { ...userPipeline(), id: 'free', name: sent.name, version: 1, steps: sent.steps };
        return json(201, { pipeline: stored });
      }
      if (url === '/api/ui/kanban/pipelines' && stored) return Response.json({ pipelines: [...m.builtins, userPipeline(), stored] });
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft');
    await addFirstStep(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'Taken');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-write-error]'), 'the refusal');
    assert.ok(document.querySelector('[data-pipeline-write-error]')!.textContent!.includes('no free id'));
    assert.ok(!document.querySelector('[data-pipeline-conflict]'), 'no conflict');
    assert.ok(!document.querySelector('[data-pipeline-reload]'), 'no Reload offered');
    assert.ok(document.querySelector('[data-pipeline-canvas=":new"]'), 'the draft stays');
    assert.equal((document.querySelector('[data-pipeline-name]') as HTMLInputElement).value, 'Taken');
    assert.equal(document.querySelector<HTMLButtonElement>('[data-pipeline-save]')!.disabled, false, 'Save still possible');

    await type(m, document.querySelector('[data-pipeline-name]'), 'Free');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="free"]'), 'created under the new name');
    assert.equal(posts, 2);
  } finally {
    await m.unmount();
  }
});

test('the template shows a refused copy (POST 409) as an error, with no Reload', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/full/duplicate' && method === 'POST'
      ? json(409, { error: 'no free id is left for the name' })
      : undefined),
  });
  const example = await loadExample();
  const off = example.apply({ id: 'example-pipeline-editor', slots: {
    register: (options: { slot: string }, Component: ComponentType) => m.slots.register({ ...options, pluginId: 'example-pipeline-editor' }, Component),
  } });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-example-pick="full"]'), 'the template\'s list');
    await m.click(document.querySelector('[data-example-pick="full"]'));
    await m.until(() => !!document.querySelector('[data-example-pipeline="full"] [data-example-duplicate]'), 'the built-in');
    await m.click(document.querySelector('[data-example-duplicate]'));
    await m.until(() => !!document.querySelector('[data-example-write-error]'), 'the refusal');
    assert.ok(document.querySelector('[data-example-write-error]')!.textContent!.includes('no free id'));
    const reload = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Reload');
    assert.equal(reload, undefined, 'no Reload offered');
  } finally {
    off();
    example.cleanup();
    await m.unmount();
  }
});

// ── GitHub steps ───────────────────────────────────────────────────────────

/** The user pipeline, then a job that opens its pull request, waits for its
 *  checks (repaired automatically) and for its merge, as the daemon stores it. */
function forgePipeline(): KanbanPipelineView {
  const base = userPipeline();
  const job = (id: string, kind: PipelineStepKind, extra: Partial<KanbanPipelineView['steps'][number]> = {}) => {
    const { role: _role, ...rest } = step(id, kind, { scope: 'job', ...extra });
    return rest;
  };
  return {
    ...base, id: 'to-forge', name: 'To the forge',
    remoteWrites: { userId: 'u1', name: 'Ada Lovelace', at: Date.UTC(2026, 11, 1) },
    steps: [
      ...base.steps,
      { ...job('pr', 'open_pr'), role: 'merge', createdBy: 'pilot' },
      job('checks', 'wait_checks', { proof: [{ id: 'checks_green' }], onFail: 'repair' }),
      job('merged', 'wait_remote_merge', { proof: [{ id: 'pr_merged' }] }),
    ],
  };
}

test('the GitHub steps are drawn after the stack, in order, with what they leave on and who allowed them', async () => {
  const m = await mount([], { can: false, respond: ({ url }) => (url === '/api/ui/kanban/pipelines' ? Response.json({ pipelines: [...m.builtins, forgePipeline()] }) : undefined) });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-item="to-forge"]'), 'the list');
    await m.click(document.querySelector('[data-pipeline-item="to-forge"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="to-forge"]'), 'the pipeline');
    assert.deepEqual(stackCards(), ['code', 'review', 'merge']);
    assert.deepEqual(allCards(), ['code', 'review', 'merge', 'pr', 'checks', 'merged'], 'after the stack, in order');
    assert.match(card('pr')?.textContent ?? '', /Pull request.*run by the project's merge agent.*once per job.*the pull request is open/);
    assert.match(card('checks')?.textContent ?? '', /Wait for checks.*run by Timon.*all pull request checks passed/);
    assert.match(card('merged')?.querySelector('[data-leaves-when]')?.textContent ?? '', /the pull request is merged/);
    assert.match(document.querySelector('[data-pipeline-remote-writes]')?.textContent ?? '', /Pushes branches and opens pull requests on GitHub\. Allowed by Ada Lovelace on/);

    await m.click(card('checks'));
    const inspector = document.querySelector('[data-pipeline-inspector="checks"]')!;
    assert.match(inspector.textContent ?? '', /Timon, with no agent/);
    assert.ok(!inspector.querySelector('[data-edit-agent]'), 'no agent, model or instructions');
    assert.equal(inspector.querySelector('[data-proof="checks_green"]')?.getAttribute('data-otherwise'), 'repair');
    assert.match(inspector.textContent ?? '', /Timon asks for a repair on its own, at most 3 per job/);
    assert.match(inspector.textContent ?? '', /On failure.*Repair automatically/);

    await m.click(card('pr'));
    const pr = document.querySelector('[data-pipeline-inspector="pr"]')!;
    assert.equal(pr.querySelector('[data-remote-writes]')?.getAttribute('data-remote-writes'), 'allowed');
    assert.match(pr.textContent ?? '', /run by the project's merge agent/);
    assert.match(pr.textContent ?? '', /The job lands through this pull request, even in a project that merges locally/);
  } finally {
    await m.unmount();
  }
});

test('the "+" after the stack adds the GitHub steps still missing; saving one asks to allow the remote writes', async () => {
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  let answer = false;
  const asked: string[] = [];
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        const sent = body as { name: string; steps: KanbanPipelineView['steps'] };
        return Response.json({ pipeline: { ...userPipeline(), ...sent, version: 3, remoteWrites: { userId: 'u1', name: 'Ada', at: 1 } } });
      }
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    const offered = async () => {
      await m.click(document.querySelector('[data-insert-github]'));
      await m.until(() => !!document.querySelector('[data-insert-kind]'), 'the GitHub kinds');
      return Array.from(document.querySelectorAll('[data-insert-kind]')).map((b) => b.getAttribute('data-insert-kind'));
    };
    assert.deepEqual(await offered(), ['open_pr'], 'the pull request first');
    await m.click(document.querySelector('[data-insert-kind="open_pr"]'));
    await m.until(() => !!card('open-pr'), 'the pull request step');
    assert.deepEqual(await offered(), ['wait_checks', 'wait_remote_review', 'wait_remote_merge']);
    await m.click(document.querySelector('[data-insert-kind="wait_remote_merge"]'));
    await m.until(() => !!card('wait-remote-merge'), 'the merge wait');
    assert.deepEqual(await offered(), ['wait_checks', 'wait_remote_review']);
    await m.click(document.querySelector('[data-insert-kind="wait_checks"]'));
    await m.until(() => !!card('wait-checks'), 'the checks wait');
    assert.deepEqual(allCards().slice(3), ['open-pr', 'wait-checks', 'wait-remote-merge'], 'each at its place');

    const inspector = () => document.querySelector('[data-pipeline-inspector="wait-checks"]')!;
    assert.equal((inspector().querySelector('[data-onfail]') as HTMLSelectElement).value, 'ask', 'a person by default');
    await type(m, inspector().querySelector('[data-onfail]'), 'repair');
    await m.until(() => inspector().querySelector('[data-proof="checks_green"]')?.getAttribute('data-otherwise') === 'repair', 'repair');
    assert.ok(!document.querySelector('[data-remote-writes]'), 'shown on the pull request step only');
    assert.ok(!inspector().querySelector('[data-edit-publication-approval]'), 'a wait step never waits for a person');

    // The pull request may wait for a person before anything is pushed.
    await m.click(card('open-pr'));
    const pr = () => document.querySelector('[data-pipeline-inspector="open-pr"]')!;
    assert.ok(!pr().querySelector('[data-proof="approved_by_human"]'));
    await m.click(pr().querySelector('[data-edit-publication-approval] input'));
    await m.until(() => !!pr().querySelector('[data-proof="approved_by_human"]'), 'the approval line');
    assert.match(pr().querySelector('[data-proof="approved_by_human"]')?.textContent ?? '', /approved by you before anything is pushed.*pushes nothing/);

    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => asked.length === 1, 'the question');
    assert.equal(asked[0], 'This pipeline pushes and opens pull requests on GitHub');
    assert.equal(patches(m).length, 0, 'not allowed, not saved');
    answer = true;
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    const body = patches(m)[0]!.body as { steps: KanbanPipelineView['steps'] } & Record<string, unknown>;
    assert.equal('remoteWrites' in body, false, 'who allowed it is the daemon\'s to record');
    assert.deepEqual(body.steps.slice(3).map((s) => [s.kind, s.scope, s.createdBy, s.role ?? null, s.onFail ?? null]), [
      ['open_pr', 'job', 'pilot', 'merge', null], ['wait_checks', 'job', 'daemon', null, 'repair'], ['wait_remote_merge', 'job', 'daemon', null, null],
    ]);
    assert.deepEqual(body.steps[3]!.proof, [{ id: 'approved_by_human' }]);
    await m.until(() => !document.querySelector('[data-unsaved-dot]'), 'saved');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

const EXTENSIONS = {
  kinds: [{
    kind: 'acme-notes:post_summary', plugin_id: 'acme-notes', plugin_version: '1.2.0', label: 'Post a summary',
    description: 'Posts what the job did to the notification center.', scope: 'job',
    config_fields: {
      title: { type: 'text', label: 'Title', required: true },
      tone: { type: 'enum', values: ['short', 'long'], required: false },
      tags: { type: 'list', required: false },
    },
    output_fields: { posted: { type: 'boolean', required: true } },
    proofs: [{ id: 'acme-notes:is_true', field: 'posted' }], writes_remote: false,
  }],
  proofs: [{
    proof: 'acme-notes:is_true', plugin_id: 'acme-notes', plugin_version: '1.2.0', label: 'Is true', description: null,
    field_type: 'boolean', settings_fields: {},
  }],
};

test('the "+" after the stack lists the plugin kinds by label; the inspector draws their settings from the declared fields', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipeline-extensions') return Response.json(EXTENSIONS);
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        return Response.json({ pipeline: { ...userPipeline(), ...(body as object), version: 3 } });
      }
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    await m.until(() => m.requests.includes('/api/ui/kanban/pipeline-extensions'), 'the extensions read');
    await m.click(document.querySelector('[data-insert-github]'));
    await m.until(() => !!document.querySelector('[data-insert-plugin-kind]'), 'the plugin kinds');
    const plugin = document.querySelector('[data-insert-plugin-kind="acme-notes:post_summary"]')!;
    assert.match(plugin.textContent ?? '', /Post a summary.*Posts what the job did/);
    // The forge steps are offered beside it while the pipeline has neither.
    assert.ok(document.querySelector('[data-insert-kind="open_pr"]'));
    await m.click(plugin);
    await m.until(() => !!card('post-summary'), 'the plugin step');
    assert.equal(card('post-summary')?.getAttribute('data-step-kind'), 'acme-notes:post_summary');
    assert.match(card('post-summary')?.textContent ?? '', /Run by Timon: Post a summary/);

    const inspector = () => document.querySelector('[data-pipeline-inspector="post-summary"]')!;
    assert.match(inspector().textContent ?? '', /Post a summary, from the plugin acme-notes/);
    assert.ok(!inspector().querySelector('[data-edit-agent]'), 'no agent, model or instructions');
    // Settings from the closed vocabulary: a text input, a select of the enum's values, a list area.
    assert.equal(inspector().querySelector('input[data-plugin-config="title"]')?.tagName, 'INPUT');
    const tone = inspector().querySelector('select[data-plugin-config="tone"]') as HTMLSelectElement;
    assert.deepEqual(Array.from(tone.options).map((o) => o.value), ['', 'short', 'long']);
    assert.equal(inspector().querySelector('[data-plugin-config="tags"]')?.tagName, 'TEXTAREA');
    assert.match(inspector().querySelector('[data-proof="acme-notes:is_true"]')?.textContent ?? '', /posted passes the Is true check/);
    await type(m, inspector().querySelector('input[data-plugin-config="title"]'), 'Weekly');
    await type(m, tone, 'short');

    // Once a plugin step is there, the forge steps are not offered (the daemon refuses the mix).
    await m.click(document.querySelector('[data-insert-github]'));
    await m.until(() => !!document.querySelector('[data-insert-plugin-kind]'), 'the menu again');
    assert.ok(!document.querySelector('[data-insert-kind="open_pr"]'));

    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    const sent = (patches(m)[0]!.body as { steps: KanbanPipelineView['steps'] }).steps.at(-1)!;
    assert.deepEqual(
      { kind: sent.kind, scope: sent.scope, createdBy: sent.createdBy, role: sent.role, config: sent.config, output: sent.output, proof: sent.proof },
      {
        kind: 'acme-notes:post_summary', scope: 'job', createdBy: 'daemon', role: undefined, config: { title: 'Weekly', tone: 'short' },
        output: { posted: { type: 'boolean', required: true } }, proof: [{ id: 'acme-notes:is_true', field: 'posted' }],
      },
    );
  } finally {
    await m.unmount();
  }
});

test('a plugin step whose plugin is gone says the job waits, and is still shown read-only', async () => {
  const withPlugin = (): KanbanPipelineView => ({
    ...userPipeline(),
    steps: [...userPipeline().steps, {
      ...step('summary', 'acme-notes:post_summary', { scope: 'job', role: undefined }), config: { title: 'Weekly' },
      output: { posted: { type: 'boolean', required: true } },
    }],
    plugins: { 'acme-notes:post_summary': { plugin: 'acme-notes', version: '1.0.0' } },
  });
  // Set once mounted: the daemon's built-ins come back from `mount`.
  let builtins: unknown[] = [];
  const m = await mount([], {
    can: true,
    respond: ({ url }) => {
      if (url === '/api/ui/kanban/pipeline-extensions') return Response.json({ kinds: [], proofs: [] });
      if (url === '/api/ui/kanban/pipelines') return Response.json({ pipelines: [...builtins, withPlugin()] });
      return undefined;
    },
  });
  builtins = m.builtins;
  try {
    await openUserPipeline(m);
    await m.click(card('summary'));
    const inspector = document.querySelector('[data-pipeline-inspector="summary"]')!;
    assert.match(inspector.querySelector('[data-plugin-missing]')?.textContent ?? '', /The plugin acme-notes doesn't provide this step right now.*never runs a built-in step instead/i);
    assert.match(inspector.querySelector('[data-plugin-setting="title"]')?.closest('div')?.textContent ?? '', /Weekly/);
    assert.match(card('summary')?.textContent ?? '', /No plugin provides this step right now/);
  } finally {
    await m.unmount();
  }
});

// ─── Kind and runner (slice 9) ─────────────────────────────────────────────

test('the inspector shows each setting\'s label above its control', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const inspector = document.querySelector('[data-pipeline-inspector="review"]')!;
    const labelled = Array.from(inspector.querySelectorAll('[data-labelled]'));
    assert.ok(labelled.length >= 3, 'run by, model, fallback at least');
    for (const el of labelled) {
      assert.match(el.className, /flex-col/, 'label, then the control below it');
      assert.equal(el.firstElementChild?.tagName, 'SPAN', 'the label comes first');
    }
    // What the runner means is a muted line under the control.
    const runner = inspector.querySelector('[data-edit-runner] [data-labelled]')!;
    assert.equal(runner.querySelector('[data-labelled-aside]')?.textContent, 'Run by the Reviewer agent chosen for the task, else the one pinned on the project, else the least busy.');
    // One label per setting: no heading repeats the label of the field under it.
    const labels = new Set(labelled.map((el) => el.firstElementChild!.textContent!.toLowerCase()));
    for (const heading of Array.from(inspector.querySelectorAll('h3'))) {
      assert.equal(labels.has(heading.textContent!.toLowerCase()), false, `the heading ${heading.textContent} repeats a label`);
    }
  } finally {
    await m.unmount();
  }
});

test('one header bar spans the canvas and the inspector; the list runs the full height; the canvas starts with the steps', async () => {
  const m = await mount([], { can: true });
  try {
    await openUserPipeline(m);
    const header = document.querySelector('[data-pipeline-header]')!;
    const workspace = document.querySelector('[data-pipeline-workspace]')!;
    assert.equal(workspace.firstElementChild, header, 'the bar comes first, over the canvas and the inspector');
    assert.ok(workspace.querySelector('[data-pipeline-inspector]'), 'the inspector sits under the same bar');
    const bar = header.querySelector('header')!;
    assert.match(bar.className, /pane-wide:flex-nowrap/, 'one line in a wide pane');
    const [left, right] = Array.from(bar.children);
    assert.ok(left!.querySelector('[data-pipeline-name]'), 'the name and its badges on the left');
    assert.ok(right!.querySelector('[data-pipeline-delete]') && right!.querySelector('[data-pipeline-save]'), 'Delete and Save on the right');
    const canvas = document.querySelector('[data-pipeline-canvas]')!;
    assert.equal(canvas.parentElement!.firstElementChild, canvas, 'the canvas starts directly with the steps');
    // Its button first, painted in a narrow pane only.
    const [toggle, list] = Array.from(document.querySelector('[data-pipeline-editor]')!.children);
    assert.ok(toggle!.matches('[data-list-toggle]') && toggle!.classList.contains('pane-wide:hidden'));
    assert.equal(list!.tagName, 'NAV', 'the list, from the top');
  } finally {
    await m.unmount();
  }
});

test('no kind picker: a step is run by an agent type or a person, with its repository and pass rule', async () => {
  let saved: KanbanPipelineView['steps'] | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        saved = (body as { steps: KanbanPipelineView['steps'] }).steps;
        return json(200, { pipeline: { ...userPipeline(), version: 3, steps: saved } });
      }
    },
  });
  try {
    await openUserPipeline(m);
    assert.ok(!document.querySelector('[data-edit-kind-select], [data-kind-readonly]'), 'no kind control anywhere');
    await m.click(card('merge'));
    const merge = () => document.querySelector('[data-pipeline-inspector="merge"]')!;
    const picker = () => merge().querySelector<HTMLSelectElement>('[data-edit-agent-type]')!;
    // The agent types (the roles; the built-in ones when the roles cannot be read), then a person.
    assert.deepEqual(Array.from(picker().options).map((o) => o.value), ['coder', 'reviewer', 'merger', 'librarian', 'ops', 'research', ':person']);
    assert.equal(picker().value, 'merger');
    assert.ok(merge().querySelector('[data-agent-types-link][href="/agents"]'), 'roles are created in the roles page, never here');

    // A person instead: the card becomes a person's step; back to an agent type, its settings again.
    await type(m, picker(), ':person');
    assert.equal(card('merge')!.getAttribute('data-step-kind'), 'human');
    await type(m, picker(), 'merger');
    assert.equal(card('merge')!.getAttribute('data-step-kind'), 'merge');
    assert.equal(merge().querySelector<HTMLSelectElement>('[data-edit-repository]')!.value, 'merges_branch');
    assert.match(merge().querySelector('[data-edit-repository-field]')!.textContent ?? '', /Merges the chain's branch into its base/);

    // No Git: the step becomes a chore of the chain, and no longer proves a merge commit.
    await type(m, merge().querySelector('[data-edit-repository]'), 'none');
    assert.equal(card('merge')!.getAttribute('data-step-kind'), 'chore');
    assert.match(merge().querySelector('[data-edit-repository-field]')!.textContent ?? '', /no Git: writing, research, images/);
    // A decision needs a choice field: offered disabled until there is one.
    const decision = merge().querySelector<HTMLOptionElement>('[data-edit-pass-when] option[value="decision"]')!;
    assert.equal(decision.disabled, true);
    await type(m, merge().querySelector('[data-edit-pass-when]'), 'approved_by_human');

    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => saved !== null, 'the save');
    const sent = saved!.find((s) => s.id === 'merge')!;
    assert.deepEqual([sent.kind, sent.agentType, sent.repository, sent.passWhen, sent.role, sent.agent],
      ['chore', 'merger', 'none', { rule: 'approved_by_human' }, undefined, undefined]);
    assert.deepEqual(sent.proof, [{ id: 'approved_by_human' }]);
  } finally {
    await m.unmount();
  }
});

test('a pass may lead back to an earlier step, and the arrow is saved', async () => {
  let saved: KanbanPipelineView['steps'] | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        saved = (body as { steps: KanbanPipelineView['steps'] }).steps;
        return json(200, { pipeline: { ...userPipeline(), version: 3, steps: saved } });
      }
    },
  });
  try {
    await openUserPipeline(m);
    await m.click(card('code'));
    // The first step can only go forward: nothing comes before it.
    assert.deepEqual(Array.from(document.querySelector<HTMLSelectElement>('[data-pipeline-inspector="code"] [data-edit-pass]')!.options)
      .map((o) => o.textContent), ['End the chain here', 'Go on to Review', 'Go on to Merge']);
    assert.equal(document.querySelector<HTMLSelectElement>('[data-pipeline-inspector="code"] [data-edit-pass]')!.value, 'review');
    // Every part step shows its visit budget, on a loop or not.
    assert.equal(card('merge')?.querySelector('[data-visit-budget]')?.textContent, 'runs at most 10 times per chain');
    assert.equal(card('merge')?.querySelector('[data-visit-budget]')?.hasAttribute('data-visit-looped'), false);
    await m.click(card('merge'));
    const inspector = () => document.querySelector('[data-pipeline-inspector="merge"]')!;
    const pass = () => inspector().querySelector<HTMLSelectElement>('[data-edit-pass]')!;
    assert.deepEqual(Array.from(pass().options).map((o) => o.textContent), ['End the chain here', 'Back to Code', 'Back to Review']);
    await type(m, pass(), 'review');
    assert.equal(pass().value, 'review');
    assert.match(inspector().textContent ?? '', /including an earlier one\. A loop like that/);
    // The arrow back is drawn on the loop side, with its round bound, and both
    // steps on the loop say how many times a chain may run them.
    const arrow = document.querySelector('g[data-arrow="pass"][data-arrow-from="merge"][data-arrow-to="review"]');
    assert.equal(arrow?.getAttribute('data-arrow-back'), 'true');
    assert.equal(arrow?.textContent, 'max 3');
    assert.equal(card('merge')?.querySelector('[data-visit-budget]')?.getAttribute('data-visit-looped'), 'true');
    assert.equal(inspector().querySelector('[data-then="pass"]')?.textContent, 'pass, back');
    // The visit budget is the step's own once set.
    await type(m, inspector().querySelector('[data-edit-max-visits]'), '2');
    assert.equal(card('merge')?.querySelector('[data-visit-budget]')?.getAttribute('data-visit-budget'), '2');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => saved !== null, 'the save');
    assert.deepEqual(saved!.find((s) => s.id === 'merge')!.on, { pass: 'review' });
    assert.equal(saved!.find((s) => s.id === 'merge')!.maxVisits, 2);
  } finally {
    await m.unmount();
  }
});

test('a step stored with a named agent keeps running as written; the editor offers its agent type', async () => {
  let saved: KanbanPipelineView['steps'] | null = null;
  const named = (): KanbanPipelineView => ({
    ...userPipeline(), steps: userPipeline().steps.map((s) => (s.id === 'review' ? { ...s, agent: 'acme.reviewer' } : s)),
  });
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'GET') return Response.json({ pipelines: [...m.builtins, named()] });
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        saved = (body as { steps: KanbanPipelineView['steps'] }).steps;
        return json(200, { pipeline: { ...named(), version: 3, steps: saved } });
      }
    },
  });
  try {
    await openUserPipeline(m);
    await m.click(card('review'));
    const inspector = () => document.querySelector('[data-pipeline-inspector="review"]')!;
    assert.match(card('review')!.textContent ?? '', /run by acme\.reviewer/, 'as written');
    await m.until(() => inspector().querySelector<HTMLSelectElement>('[data-edit-agent-type]')?.value === 'reviewer', 'the agent\'s role, read from the agents');
    assert.match(inspector().querySelector('[data-legacy-runner="agent"]')?.textContent ?? '', /Saved with the agent acme\.reviewer/);
    await m.click(inspector().querySelector('[data-legacy-convert]'));
    assert.ok(!inspector().querySelector('[data-legacy-runner]'));
    assert.match(card('review')!.textContent ?? '', /run by a Reviewer agent/);
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => saved !== null, 'the save');
    const review = saved!.find((s) => s.id === 'review')!;
    assert.deepEqual([review.agentType, review.agent, review.role, review.repository, review.passWhen],
      ['reviewer', undefined, undefined, 'reads_worktree', { rule: 'decision', field: 'verdict', passing: ['pass'] }]);
    assert.deepEqual(review.on, { pass: 'merge', fail: 'code' }, 'its arrows stay');
  } finally {
    await m.unmount();
  }
});

test('a person\'s step from the "+": its assignee, its deadline with a timeout way out, and the form it makes', async () => {
  let saved: KanbanPipelineView['steps'] | null = null;
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/users/directory') return json(200, { users: [{ id: 'u-1', name: 'Olivia' }, { id: 'u-2', name: 'Oscar' }] });
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        saved = (body as { steps: KanbanPipelineView['steps'] }).steps;
        return json(200, { pipeline: { ...userPipeline(), version: 3, steps: saved } });
      }
    },
  });
  try {
    await openUserPipeline(m);
    await m.click(document.querySelector('[data-insert-after="code"]'));
    await m.until(() => !!document.querySelector('[data-insert-kind="human"]'), 'the person\'s step offered');
    await m.click(document.querySelector('[data-insert-kind="human"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="sign-off"]'), 'the person\'s step selected');
    assert.deepEqual(stackCards(), ['code', 'sign-off', 'review', 'merge']);
    assert.match(card('sign-off')!.textContent ?? '', /answered by The chain's owner/);
    const inspector = () => document.querySelector('[data-pipeline-inspector="sign-off"]')!;
    // No agent, no model: who answers, what they read, until when.
    assert.ok(!inspector().querySelector('[data-edit-agent]'));
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-edit-assignee-choice]')?.value, 'owner');
    // The form the person fills in, from the contract: the choice says which value passes.
    const preview = inspector().querySelector('[data-human-preview]')!;
    assert.deepEqual(Array.from(preview.querySelectorAll('[data-human-choice]')).map((b) => [b.textContent, (b as HTMLButtonElement).disabled]),
      [['approvethe step passes', true], ['changes_requestedsends the work back', true]]);
    assert.ok(preview.querySelector('[data-human-field="comment"] textarea'));
    // A person's step proves one verdict, never an approval.
    assert.ok(!inspector().querySelector('[data-proof-add]'));
    assert.deepEqual(Array.from(inspector().querySelector<HTMLSelectElement>('[data-edit-fail]')!.options).map((o) => o.textContent),
      ['End verification', 'Back to Code', 'On to Review', 'On to Merge']);
    await type(m, inspector().querySelector('[data-edit-fail]'), 'code');

    // A deadline brings its timeout way out, on to the next step; the person is named.
    await type(m, inspector().querySelector('[data-edit-deadline-hours]'), '24');
    assert.equal(inspector().querySelector<HTMLSelectElement>('[data-edit-timeout]')?.value, 'review');
    // Clearing the deadline takes its timeout away; set again, it comes back.
    await type(m, inspector().querySelector('[data-edit-deadline-hours]'), '');
    assert.ok(!inspector().querySelector('[data-edit-timeout]'));
    await type(m, inspector().querySelector('[data-edit-deadline-hours]'), '24');
    await type(m, inspector().querySelector('[data-edit-assignee-choice]'), 'user');
    await m.until(() => !!inspector().querySelector('select[data-edit-assignee-user]'), 'the people of the directory');
    await type(m, inspector().querySelector('select[data-edit-assignee-user]'), 'u-2');
    assert.match(card('sign-off')!.textContent ?? '', /answered by Oscar/);
    // The canvas draws the timeout as a way out that runs, and the loop back.
    assert.ok(!document.querySelector('g[data-arrow="timeout"][data-arrow-from="sign-off"]')?.getAttribute('data-declared'));
    assert.ok(document.querySelector('g[data-arrow="loop"][data-arrow-from="sign-off"][data-arrow-to="code"]'));

    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => saved !== null, 'the save');
    const sent = saved!.find((s) => s.id === 'sign-off')!;
    assert.deepEqual(
      { kind: sent.kind, role: sent.role, assignee: sent.assignee, deadline: sent.deadlineHours, on: sent.on },
      { kind: 'human', role: undefined, assignee: { user: 'u-2' }, deadline: 24, on: { pass: 'review', fail: 'code', timeout: 'review' } },
    );
    assert.deepEqual(saved!.find((s) => s.id === 'code')!.on, { pass: 'sign-off' });
  } finally {
    await m.unmount();
  }
});

test('the "+" inserts a step from the account\'s library, linked to its template', async () => {
  let saved: KanbanPipelineView['steps'] | null = null;
  const security = {
    id: 'security', name: 'Security review', version: 2, builtin: false, description: 'An agent looks for unsafe code.',
    executor: 'agent', kind: 'review', runner: { role: 'review', agent: 'test-coder' }, instructions: 'Look for injections.',
    backend: 'claude', model: 'opus',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], capabilities: ['none'],
    owner_user_id: 'u1', created_at: 1, updated_at: 2,
  };
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/steps') return json(200, { templates: [{ ...security, id: 'code', name: 'Code', builtin: true, kind: 'code' }, security] });
      if (url === '/api/ui/kanban/steps/security?version=2') return json(200, { template: security });
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        saved = (body as { steps: KanbanPipelineView['steps'] }).steps;
        return json(200, { pipeline: { ...userPipeline(), version: 3, steps: saved } });
      }
    },
  });
  try {
    await openUserPipeline(m);
    await m.click(document.querySelector('[data-insert-after="review"]'));
    await m.until(() => !!document.querySelector('[data-insert-template]'), 'the library');
    // Only the account's own: the built-in ones are the kinds.
    assert.deepEqual(Array.from(document.querySelectorAll('[data-insert-template]')).map((b) => b.getAttribute('data-insert-template')), ['security@2']);
    assert.match(document.querySelector('[data-insert-template]')!.textContent ?? '', /Security review.*unsafe code/);
    await m.click(document.querySelector('[data-insert-template="security@2"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-inspector="security"]'), 'the step selected');
    assert.deepEqual(stackCards(), ['code', 'review', 'security', 'merge']);
    assert.match(card('security')!.textContent ?? '', /run by test-coder/);
    const inspector = document.querySelector('[data-pipeline-inspector="security"]')!;
    assert.equal(inspector.querySelector('[data-step-template]')?.getAttribute('data-step-template'), 'security@2');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => saved !== null, 'the save');
    const sent = saved!.find((s) => s.id === 'security')!;
    assert.deepEqual(
      { template: sent.template, kind: sent.kind, role: sent.role, agent: sent.agent, instructions: sent.instructions, on: sent.on, backend: sent.backend },
      { template: 'security@2', kind: 'review', role: 'review', agent: 'test-coder', instructions: '', on: { pass: 'merge', fail: 'code' }, backend: 'claude' },
    );
    assert.deepEqual(saved!.find((s) => s.id === 'review')!.on, { pass: 'security', fail: 'code' });
  } finally {
    await m.unmount();
  }
});

test('an agent\'s proposal opened in the editor: asks before replacing unsaved changes, saved from the version it was proposed against', async () => {
  const m = await mount([], { can: true });
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const { handOff } = await import('./proposal-handoff');
  const asked: string[] = [];
  let answer = false;
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  const name = () => (document.querySelector('[data-pipeline-name]') as HTMLInputElement | null)?.value;
  const propose = (proposed: string) => m.React.act(async () => {
    handOff({ target: 'pipeline', id: 'review-twice', version: 1, name: proposed, steps: userPipeline().steps });
  });
  try {
    await openUserPipeline(m);
    await type(m, document.querySelector('[data-pipeline-name]'), 'My own name');

    // Unsaved changes of that pipeline: asked; refused, they stay.
    await propose('The agent\'s name');
    await m.until(() => asked.length === 1, 'the question');
    assert.deepEqual(asked, ['Replace your unsaved changes with the proposal?']);
    await m.until(() => true, 'the answer applied');
    assert.equal(name(), 'My own name', 'the person\'s changes are kept');

    // Agreed: the proposal replaces them, and saves from its own version.
    answer = true;
    await propose('The agent\'s name');
    await m.until(() => name() === 'The agent\'s name', 'the proposal as the draft');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    assert.equal((patches(m)[0]!.body as { version: number }).version, 1, 'the version it was proposed against, not the listed 2');

    // A pipeline with no unsaved change takes it without asking.
    await m.click(document.querySelector('[data-pipeline-item="review-once"]'));
    await m.React.act(async () => {
      handOff({ target: 'pipeline', id: 'review-once', version: 1, name: 'Once, renamed', steps: noRepairPipeline().steps });
    });
    await m.until(() => name() === 'Once, renamed', 'the second proposal');
    assert.equal(asked.length, 2, 'nothing more asked');

    // Proposed against a pipeline since deleted and created again under the
    // same id (another creation date, the same version): not opened, said so.
    await m.click(document.querySelector('[data-pipeline-item="review-twice"]'));
    await m.React.act(async () => {
      handOff({ target: 'pipeline', id: 'review-twice', version: 2, baseCreatedAt: 99, name: 'Over a replacement', steps: userPipeline().steps });
    });
    await m.until(() => !!document.querySelector('[data-pipeline-write-error]'), 'the refusal');
    assert.match(document.querySelector('[data-pipeline-write-error]')?.textContent ?? '', /deleted and created again/);
    assert.notEqual(name(), 'Over a replacement', 'no draft from it');
    assert.equal(asked.length, 2, 'nothing asked');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('a proposal opened in the editor saves naming the pipeline it was proposed against; replaced since, the save is a conflict', async () => {
  const m = await mount([], {
    can: true,
    // The daemon's answer once the pipeline was deleted and created again under its id.
    respond: ({ url, method, body }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      && (body as { expectedCreatedAt?: number }).expectedCreatedAt !== undefined
      ? json(409, { error: 'pipeline "review-twice" was deleted and created again since: reload it', code: 'kanban_pipeline_conflict', params: { detail: 'x' } })
      : undefined),
  });
  const { handOff } = await import('./proposal-handoff');
  try {
    await openUserPipeline(m);
    await m.React.act(async () => {
      handOff({ target: 'pipeline', id: 'review-twice', version: 2, baseCreatedAt: 1, name: 'The agent\'s name', steps: userPipeline().steps });
    });
    await m.until(() => (document.querySelector('[data-pipeline-name]') as HTMLInputElement | null)?.value === 'The agent\'s name', 'the draft');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    assert.equal((patches(m)[0]!.body as { expectedCreatedAt?: number }).expectedCreatedAt, 1, 'the record it was proposed against');
    await m.until(() => !!document.querySelector('[data-pipeline-conflict]'), 'the conflict');
    // Reloaded, the draft is gone: a save of the person's own makes no claim.
    await m.click(document.querySelector('[data-pipeline-reload]'));
    await m.until(() => !document.querySelector('[data-pipeline-conflict]'), 'reloaded');
    await type(m, document.querySelector('[data-pipeline-name]'), 'My own name');
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 2, 'the second PATCH');
    assert.equal('expectedCreatedAt' in (patches(m)[1]!.body as object), false, 'a normal save sends no expectedCreatedAt');
  } finally {
    await m.unmount();
  }
});

test('"Replace with…", from the step\'s menu or the inspector: the step keeps its id, place and valid arrows, says what it lost, and a refusal lands on it', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      ? json(400, { error: 'invalid pipeline', issues: [{ path: ['steps', 2, 'repository'], message: 'a merge step needs a code step before it', step: 'merge' }] })
      : undefined),
  });
  try {
    await openUserPipeline(m);
    // From the canvas: the review's menu, "Replace with…", then a code step.
    await m.click(document.querySelector('[data-step-menu="review"]'));
    await m.until(() => !!document.querySelector('[data-step-menu-replace="review"]'), 'the step menu');
    await m.click(document.querySelector('[data-step-menu-replace="review"]'));
    await m.until(() => !!document.querySelector('[data-insert-kind="human"]'), 'the same list as "+"');
    assert.ok(document.querySelector('[data-insert-new-type]'));
    await m.click(document.querySelector('[data-insert-kind="code"]'));
    await m.until(() => card('review')?.getAttribute('data-step-kind') === 'code', 'the review replaced');
    assert.deepEqual(stackCards(), ['code', 'review', 'merge'], 'same id, same place');
    assert.ok(document.querySelector('[data-pipeline-inspector="review"]'), 'the replaced step selected');
    assert.ok(document.querySelector('svg[data-arrow="pass"][data-arrow-from="review"][data-arrow-to="merge"]'), 'its pass kept');
    assert.ok(!document.querySelector('[data-arrow-from="review"][data-arrow-to="code"]'), 'its way back gone: a code step cannot fail');
    // What it lost, under the step, until the next edit.
    const notice = document.querySelector('[data-replace-notice="review"]');
    assert.ok(notice, 'the notice under the step');
    assert.ok(notice!.querySelector('[data-replace-removed="review:fail"]'));
    assert.match(notice!.textContent ?? '', /the arrow to code when it fails/);
    await type(m, document.querySelector('[data-edit-instructions]'), 'Next edit.');
    await m.until(() => !document.querySelector('[data-replace-notice]'), 'the notice gone with the next edit');

    // From the inspector: the merge replaced by a person's step.
    await m.click(card('merge'));
    await m.until(() => !!document.querySelector('[data-step-actions="merge"]'), 'the inspector\'s "…" menu');
    assert.ok(!document.querySelector('[data-pipeline-inspector] [data-step-remove]:not([role="menuitem"])'), 'no bare delete icon in the header');
    await m.click(document.querySelector('[data-step-actions="merge"]'));
    await m.until(() => !!document.querySelector('[data-step-replace="merge"]'), 'Replace with… in the menu');
    assert.ok(document.querySelector('[data-step-remove="merge"]'), 'and Delete beside it');
    await m.click(document.querySelector('[data-step-replace="merge"]'));
    await m.until(() => !!document.querySelector('[data-insert-kind="human"]'), 'the list');
    await m.click(document.querySelector('[data-insert-kind="human"]'));
    await m.until(() => card('merge')?.getAttribute('data-step-kind') === 'human', 'the merge replaced');
    assert.deepEqual(stackCards(), ['code', 'review', 'merge']);
    assert.ok(!document.querySelector('[data-replace-notice]'), 'nothing lost, nothing said');

    // Saved: the step goes with its id and the template's fields; a refusal lands on it.
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => patches(m).length === 1, 'the PATCH');
    const sent = (patches(m)[0]!.body as { steps: KanbanPipelineView['steps'] }).steps;
    assert.deepEqual(sent.map((s) => [s.id, s.kind]), [['code', 'code'], ['review', 'code'], ['merge', 'human']]);
    assert.equal(sent[2]!.terminal, true, 'still where the chain ends');
    assert.equal(sent[2]!.role, undefined, 'a person\'s step names no post');
    assert.deepEqual(sent[1]!.on, { pass: 'merge' });
    await m.until(() => card('merge')?.getAttribute('data-step-issues') === '1', 'the refusal on the step');
    assert.ok((document.querySelector('[data-pipeline-save]') as HTMLButtonElement).disabled === false, 'fixed, it can be saved again');

    // A built-in is read-only: neither the menu nor the button.
    await m.click(document.querySelector('[data-pipeline-item="full"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'the built-in');
    assert.ok(!document.querySelector('[data-step-menu]'));
    assert.ok(!document.querySelector('[data-step-replace]'));
    assert.ok(!document.querySelector('[data-step-actions]'));
  } finally {
    await m.unmount();
  }
});

test('an empty pipeline\'s first step may come from "Create a new step type…": the saved template starts the chain', async () => {
  const handoff = await import('./new-step-type');
  const m = await mount([], { can: true });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-create]'), 'the New button');
    await m.click(document.querySelector('[data-pipeline-create]'));
    await m.until(() => !!document.querySelector('[data-add-first-step]'), 'the empty canvas');
    await m.click(document.querySelector('[data-add-first-step]'));
    await m.until(() => !!document.querySelector('[data-insert-new-type]'), 'the list');
    await m.click(document.querySelector('[data-insert-new-type]'));
    assert.deepEqual(handoff.newStepTypePending(), { pipelineId: ':new', afterId: '' });
    await m.React.act(async () => {
      handoff.finishNewStepType({
        id: 'triage', version: 1, executor: 'agent', agentType: 'research', output: {}, proof: [],
      });
    });
    await m.until(() => stackCards().length === 1, 'the step made from the template');
    assert.equal(stackCards()[0], 'triage');
    assert.ok(document.querySelector('[data-pipeline-inspector="triage"]'));
  } finally {
    await m.unmount();
  }
});

/* ── The landing: one marker on the canvas, one choice in the right column ── */

const marker = () => document.querySelector<HTMLElement>('[data-landing-marker]');
const landingPanel = () => document.querySelector<HTMLElement>('[data-landing-panel]');
const landingChoice = (value: string) =>
  document.querySelector<HTMLButtonElement>(`[data-landing-choice] button[data-value="${value}"]`);

test('the landing of an own pipeline: one marker opens its panel, each of the four choices saved in its shape', async () => {
  let stored: KanbanPipelineView = userPipeline();
  const m = await mount([], {
    can: true,
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH') {
        const { landing, ...rest } = body as { landing: KanbanPipelineView['landing'] | null; name: string; steps: KanbanPipelineView['steps'] };
        stored = { ...userPipeline(), ...rest, ...(landing ? { landing } : {}), version: stored.version + 1 };
        return Response.json({ pipeline: stored });
      }
      // The list read again after a save answers what was stored.
      if (url === '/api/ui/kanban/pipelines') return Response.json({ pipelines: [...m.builtins, stored] });
      return undefined;
    },
  });
  try {
    await openUserPipeline(m);
    // One pill below the last step, none above the first; not a step card.
    assert.equal(document.querySelectorAll('[data-landing-marker]').length, 1);
    assert.equal(marker()!.textContent, 'Same as the project');
    assert.equal(marker()!.getAttribute('aria-label'), 'Integration: Same as the project');
    assert.equal(marker()!.hasAttribute('data-step-card'), false);
    const canvas = document.querySelector('[data-pipeline-canvas="review-twice"]')!;
    const order = Array.from(canvas.querySelectorAll('[data-landing-marker], [data-step-card]'))
      .map((el) => el.getAttribute('data-step-card') ?? 'landing');
    assert.deepEqual(order, ['code', 'review', 'merge', 'landing']);

    await m.click(marker());
    assert.ok(landingPanel(), 'the Integration panel in place of the step inspector');
    assert.ok(!document.querySelector('[data-pipeline-inspector="code"]'));
    assert.equal(marker()!.getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelectorAll('[data-step-card][aria-pressed="true"]').length, 0, 'no step stays selected');
    assert.match(landingPanel()!.textContent!, /Integration.*Set for the whole pipeline, not for one step/);
    assert.ok(!/Landing/.test(landingPanel()!.textContent!), 'the word a person reads is Integration');
    // One list of four choices, each with its line of explanation; the project's by default.
    assert.equal(document.querySelectorAll('[data-landing-choice]').length, 1, 'one control, not two');
    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-landing-choice] button[role="radio"]'));
    assert.deepEqual(options.map((o) => o.dataset.value), ['project', 'target', 'job_merge', 'job_keep']);
    assert.match(options[0]!.textContent!, /^Same as the project.*integration setting chooses/);
    assert.deepEqual(options.map((o) => o.firstElementChild!.textContent),
      ['Same as the project', 'Directly in the target', 'On a branch, merged into the target at the end', 'On a branch, left unmerged']);
    assert.match(options[2]!.textContent!, /^On a branch, merged into the target at the end.*merged into the target when the series is done/);
    assert.equal(landingChoice('project')!.getAttribute('aria-checked'), 'true');

    // Each choice: the sentence on the marker, and the shape it saves.
    const cases: Array<[string, string, unknown]> = [
      ['job_keep', 'On a branch, left unmerged', { branch: 'job', finish: 'keep' }],
      ['job_merge', 'On a branch, merged into the target at the end', { branch: 'job', finish: 'merge' }],
      ['target', 'Directly in the target', { branch: 'target' }],
      ['project', 'Same as the project', null],
    ];
    for (const [i, [choice, sentence, landing]] of cases.entries()) {
      await m.click(landingChoice(choice));
      assert.equal(landingPanel()!.getAttribute('data-landing-panel'), choice);
      assert.equal(landingChoice(choice)!.getAttribute('aria-checked'), 'true');
      assert.equal(marker()!.textContent, sentence);
      assert.ok(document.querySelector('[data-pipeline-item="review-twice"] [data-unsaved-dot]'), `${choice}: a change to save`);
      await m.click(document.querySelector('[data-pipeline-save]'));
      await m.until(() => patches(m).length === i + 1, `the PATCH of ${choice}`);
      assert.deepEqual((patches(m)[i]!.body as { landing: unknown }).landing, landing, choice);
      await m.until(() => !document.querySelector('[data-unsaved-dot]'), `${choice} saved`);
      // Read back from what was stored, it is still the same choice.
      assert.equal(landingChoice(choice)!.getAttribute('aria-checked'), 'true');
    }

    // A step gives the column back to its inspector.
    await m.click(card('review'));
    assert.ok(!landingPanel());
    assert.ok(document.querySelector('[data-pipeline-inspector="review"]'));
  } finally {
    await m.unmount();
  }
});

test('the landing reads only on a built-in and when open_pr decides; a pipeline with no repository step has none', async () => {
  const bare: KanbanPipelineView = { ...userPipeline(), id: 'bare', name: 'Bare job', landing: { branch: 'job' } };
  const writing: KanbanPipelineView = {
    id: 'write', name: 'Writing', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2,
    steps: [step('draft', 'doc', { on: { pass: 'read' } }), { ...step('read', 'human', { terminal: true }), role: undefined }],
  };
  const m = await mount([], {
    can: true,
    respond: ({ url }) => (url === '/api/ui/kanban/pipelines' ? Response.json({ pipelines: [...m.builtins, forgePipeline(), bare, writing] }) : undefined),
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="full"]'), 'full');
    await m.click(marker());
    assert.ok(!document.querySelector('[data-landing-choice]'), 'a built-in is read-only');
    assert.match(landingPanel()!.textContent!, /read-only.*Same as the project.*integration setting chooses.*Duplicate one to choose another integration/);

    await m.click(document.querySelector('[data-pipeline-item="to-forge"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="to-forge"]'), 'the forge pipeline');
    assert.ok(!landingPanel(), 'another pipeline opens on its step inspector');
    assert.equal(marker()!.textContent, 'On a branch; the step above opens the pull request');
    await m.click(marker());
    assert.equal(landingPanel()!.getAttribute('data-landing-panel'), 'pull_request');
    assert.ok(!document.querySelector('[data-landing-choice]'), 'the open_pr step decides');
    assert.match(landingPanel()!.textContent!, /On a branch, then a pull request\..*Remove that step to choose another option/);

    // A job branch stored with no finish reads as merged at the end, as the daemon reads it.
    await m.click(document.querySelector('[data-pipeline-item="bare"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="bare"]'), 'the bare job pipeline');
    assert.equal(marker()!.textContent, 'On a branch, merged into the target at the end');
    await m.click(marker());
    assert.equal(landingChoice('job_merge')!.getAttribute('aria-checked'), 'true');

    await m.click(document.querySelector('[data-pipeline-item="write"]'));
    await m.until(() => !!document.querySelector('[data-pipeline-canvas="write"]'), 'the writing pipeline');
    assert.ok(!marker(), 'nothing to land');
  } finally {
    await m.unmount();
  }
});

test('a refused landing is said in its panel and marked on its marker', async () => {
  const m = await mount([], {
    can: true,
    respond: ({ url, method }) => (url === '/api/ui/kanban/pipelines/review-twice' && method === 'PATCH'
      ? json(400, {
        error: 'invalid pipeline', code: 'kanban_pipeline_invalid', params: { detail: 'x' },
        issues: [{ path: ['landing', 'branch'], message: 'a pipeline with an open_pr step works on a job branch' }],
      })
      : undefined),
  });
  try {
    await openUserPipeline(m);
    await m.click(marker());
    await m.click(landingChoice('target'));
    await m.click(document.querySelector('[data-pipeline-save]'));
    await m.until(() => !!document.querySelector('[data-pipeline-refused]'), 'the refusal');
    assert.match(landingPanel()!.querySelector('[data-step-issues]')!.textContent!, /works on a job branch/);
    await m.click(card('code'));
    assert.match(marker()!.className, /ring-destructive/);
  } finally {
    await m.unmount();
  }
});
