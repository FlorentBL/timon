/**
 * Slice 11 of the custom pipelines, the interface's part: a step is run by an
 * agent type (`agent-type-model.ts`), a project adjusts the steps of a
 * pipeline for itself (`pipeline-adjustment-model.ts`, and its screen in the
 * project's settings, `pipeline-adjustments-setting.tsx`), and the whole
 * pipeline editor speaks French without an English fallback.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitUntil } from '../../lib/test-wait';
import {
  agentTypeOfPost, decidesOutcome, setAgentType, setPassWhen, setRepository, shownAgentType, toAgentStep, toPersonStep,
} from './agent-type-model';
import {
  adjustedFields, adjustedPipeline, adjustedStep, patchOf, placeAdjustmentIssues, resetField, withStepPatch,
} from './pipeline-adjustment-model';
import type { KanbanPipelineView, PipelineStepView } from './pipeline-types';

const step = (id: string, kind: PipelineStepView['kind'], extra: Partial<PipelineStepView> = {}): PipelineStepView => ({
  id, kind, instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...extra,
});

const REVIEW = step('review', 'review', {
  role: 'review',
  output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
  proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  on: { fail: 'code' },
});

test('a step stored with a post converts to the agent type it stands for, its settings read from its kind', () => {
  assert.equal(agentTypeOfPost('review'), 'reviewer');
  assert.equal(agentTypeOfPost('doc'), 'librarian');
  assert.equal(agentTypeOfPost('constructor'), 'constructor', 'a post is a name, never Object.prototype');
  assert.deepEqual(shownAgentType(REVIEW, () => undefined), { agentType: 'reviewer', legacy: 'post' });
  assert.deepEqual(shownAgentType({ ...REVIEW, agent: 'acme.qa' }, (n) => (n === 'acme.qa' ? 'tester' : undefined)), { agentType: 'tester', legacy: 'agent' });

  const converted = setAgentType(REVIEW, 'reviewer');
  assert.deepEqual([converted.role, converted.agentType, converted.repository, converted.kind, converted.passWhen],
    [undefined, 'reviewer', 'reads_worktree', 'review', { rule: 'decision', field: 'verdict', passing: ['pass'] }]);
  assert.deepEqual(converted.on, { fail: 'code' }, 'its arrows stay');
  assert.equal(decidesOutcome(converted), true);
});

test('the repository setting gives the engine kind, and a merge proves its commit only while it lands the branch', () => {
  const merger = setAgentType(step('merge', 'merge', { role: 'merge' }), 'merger');
  assert.deepEqual([merger.repository, merger.kind, merger.proof], ['merges_branch', 'merge', [{ id: 'merged_sha', field: 'merged_sha' }]]);
  assert.deepEqual(merger.output.merged_sha, { type: 'git_sha', required: true });
  const writer = setRepository(merger, 'none');
  assert.deepEqual([writer.kind, writer.proof], ['chore', []]);
  // A decision with two passing values compiles to one verdict proof listing both.
  const decided = setPassWhen(setAgentType(REVIEW, 'reviewer'), { rule: 'decision', field: 'verdict', passing: ['pass', 'changes_requested'] });
  assert.deepEqual(decided.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass', passing: ['pass', 'changes_requested'] }]);
  // Approval instead: the decision's proof goes.
  assert.deepEqual(setPassWhen(decided, { rule: 'approved_by_human' }).proof, [{ id: 'approved_by_human' }]);
  assert.equal(decidesOutcome(setPassWhen(decided, { rule: 'contract' })), false, 'a reviewer that decides nothing cannot fail');
});

test('a step becomes a person\'s and back: its place and contract kept, no agent field on a person', () => {
  const person = toPersonStep({ ...setAgentType(REVIEW, 'reviewer'), backend: 'claude' });
  assert.equal(person.kind, 'human');
  for (const key of ['agentType', 'repository', 'passWhen', 'role', 'backend'] as const) assert.equal(person[key], undefined, key);
  assert.deepEqual(person.proof, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]);
  assert.deepEqual(person.on, { fail: 'code' }, 'its verdict still fails back');
  // Without a verdict a person cannot fail: the fail arrow goes.
  assert.deepEqual(toPersonStep(step('x', 'code', { on: { pass: 'y', fail: 'code' } })).on, { pass: 'y' });
  const agent = toAgentStep({ ...person, assignee: { user: 'u2' } }, 'writer');
  assert.deepEqual([agent.kind, agent.agentType, agent.repository, agent.assignee, agent.passWhen], ['chore', 'writer', 'none', undefined, { rule: 'contract' }]);
});

test('a project\'s adjustment stores only what differs, null for what it removes, and resets one field at a time', () => {
  const base = setAgentType(REVIEW, 'reviewer');
  const pipeline: KanbanPipelineView = {
    id: 'p', name: 'P', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 1,
    steps: [step('code', 'code', { agentType: 'coder', repository: 'writes_worktree', passWhen: { rule: 'contract' }, model: 'opus', backend: 'claude' }), base],
  };
  const edited = { ...pipeline.steps[0]!, instructions: 'Only for acme.', on: { pass: 'elsewhere' }, agentType: 'research' };
  delete edited.model;
  const patch = patchOf(pipeline.steps[0]!, edited);
  assert.deepEqual(patch, { instructions: 'Only for acme.', model: null }, 'arrows and the agent type are never adjusted');
  let steps = withStepPatch({}, 'code', patch);
  steps = withStepPatch(steps, 'review', patchOf(base, setRepository(base, 'none')));
  assert.deepEqual(adjustedFields(steps, 'code'), ['instructions', 'model']);
  const shown = adjustedPipeline(pipeline, steps);
  assert.equal(shown.steps[0]!.model, undefined);
  assert.equal(shown.steps[0]!.instructions, 'Only for acme.');
  assert.equal(shown.steps[1]!.kind, 'chore', 'a changed repository setting gives the step its kind');
  assert.equal(adjustedStep(base, undefined), base);
  steps = resetField(steps, 'code', 'model');
  assert.deepEqual(adjustedFields(steps, 'code'), ['instructions']);
  steps = resetField(steps, 'code', 'instructions');
  assert.equal('code' in steps, false, 'a step with nothing left goes');
  // The daemon names a step by id; the inspector reads it by place.
  assert.deepEqual(placeAdjustmentIssues([{ path: ['steps', 'review', 'repository'], message: 'm' }, { path: ['steps', 'gone'], message: 'n' }], shown.steps)
    .map((i) => i.path), [['steps', 1, 'repository'], ['steps', 'gone']]);
});

test('the French locale of the pipeline editor has every English key: no English fallback mixed with French', () => {
  const read = (tag: string) => JSON.parse(readFileSync(resolve(process.cwd(), 'src', 'locales', tag, 'kanbanPipelines.json'), 'utf8')) as Record<string, unknown>;
  const flat = (o: Record<string, unknown>, p = ''): string[] => Object.entries(o)
    .flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]));
  const en = flat(read('en'));
  const fr = new Set(flat(read('fr')));
  assert.deepEqual(en.filter((k) => !fr.has(k)), []);
});

test('the project settings row opens the adjustments screen: structure read-only, a field adjusted, marked, reset and saved', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/projects', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'SVGElement',
    'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'DocumentFragment',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLAnchorElement', 'InputEvent', 'NodeFilter'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const pipeline: KanbanPipelineView = {
    id: 'careful', name: 'Careful', version: 2, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 1,
    steps: [
      step('code', 'code', { agentType: 'coder', repository: 'writes_worktree', passWhen: { rule: 'contract' }, on: { pass: 'review' }, instructions: 'Run the checks.' }),
      { ...setAgentType(REVIEW, 'reviewer'), terminal: true },
    ],
  };
  const puts: unknown[] = [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    if (url === '/api/ui/auth/me') return Response.json({ user: null, needsSetup: false, can: { 'kanban-pipelines:manage': true, 'projects:manage': true } });
    if (url === '/api/ui/kanban/pipelines') return Response.json({ pipelines: [pipeline] });
    if (url === '/api/ui/kanban/pipelines?project=acme') return Response.json({ pipelines: [pipeline], project_default: { pipeline: 'careful', refusal: null } });
    if (url === '/api/ui/kanban/projects/acme/pipeline-adjustments') return Response.json({ adjustments: [] });
    if (url === '/api/ui/kanban/projects/acme/pipeline-adjustments/careful' && method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { steps: unknown };
      puts.push(body);
      return Response.json({ adjustment: { project: 'acme', pipeline_id: 'careful', steps: body.steps }, effective: {} });
    }
    return Response.json({}, { status: 404 });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  await (await import('@/hooks/use-me')).refreshMe();
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const { PipelineAdjustmentsSetting } = await import('./pipeline-adjustments-setting');
  const { ProjectSettingsSlot } = await import('@/components/project-settings-slot');
  slots.register({ slot: 'project.settings', pluginId: '@timon/kanban', key: 'pipeline-adjustments' }, PipelineAdjustmentsSetting);
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const click = async (el: Element | null) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const type = async (el: Element | null, value: string) => {
    assert.ok(el, 'the field to type in');
    const field = el as HTMLInputElement;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
      field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
  };
  try {
    await React.act(async () => { root.render(React.createElement(ProjectSettingsSlot, { project: 'acme' })); });
    await until(() => !!document.querySelector('[data-pipeline-adjustments="acme"]'), 'the row');
    assert.match(document.querySelector('[data-pipeline-adjustments="acme"]')!.textContent ?? '', /Adjustments for this project/);
    // The project has a default pipeline: the line says whether it runs adjusted here.
    await until(() => !!document.querySelector('[data-pipeline-adjustments-default]'), 'the default pipeline');
    assert.equal(document.querySelector('[data-pipeline-adjustments-status]')!.textContent, 'The default pipeline, Careful, runs as written here');
    // The pipelines themselves are written on their page, in this project.
    const page = document.querySelector('[data-pipeline-adjustments-page]');
    assert.equal(page?.getAttribute('href'), '/kanban/pipelines?project=acme');
    assert.match(page?.textContent ?? '', /Open the Pipelines page/);
    await click(document.querySelector('[data-pipeline-adjustments-open]'));
    await until(() => !!document.querySelector('[data-pipeline-canvas="careful"]'), 'the screen');
    // The structure is the pipeline's: no "+", no arrow or runner control, no replacement.
    assert.ok(!document.querySelector('[data-insert-after], [data-edit-agent-type], [data-edit-pass], [data-edit-fail], [data-step-menu], [data-step-replace]'));
    assert.match(document.querySelector('[data-adjust-runner]')!.textContent ?? '', /run by a Coder agent/);

    // A field changed for this project: marked on its card and in the inspector, with the pipeline's value.
    await type(document.querySelector('[data-adjustment-inspector="code"] [data-edit-instructions]'), 'Run the checks, and the e2e suite.');
    await until(() => !!document.querySelector('[data-adjusted-field="instructions"]'), 'the mark');
    assert.match(document.querySelector('[data-adjusted-field="instructions"]')!.textContent ?? '', /Pipeline: Run the checks\./);
    assert.ok(document.querySelector('[data-step-card="code"] [data-step-adjusted]'), 'its card says adjusted for this project');
    // Reset in one click, then changed again and saved: only what differs is sent.
    await click(document.querySelector('[data-adjusted-reset="instructions"]'));
    assert.ok(!document.querySelector('[data-adjusted-field]'));
    assert.equal((document.querySelector('[data-adjust-save]') as HTMLButtonElement).disabled, true, 'nothing to save');
    await click(document.querySelector('[data-step-card="review"]'));
    await until(() => !!document.querySelector('[data-adjustment-inspector="review"]'), 'the review step');
    await type(document.querySelector('[data-adjustment-inspector="review"] [data-edit-repository]'), 'none');
    await click(document.querySelector('[data-adjust-save]'));
    await until(() => puts.length === 1, 'the save');
    assert.deepEqual(puts[0], { steps: { review: { repository: 'none' } } });
    await until(() => document.querySelector('[data-pipeline-adjustments-default]')?.getAttribute('data-pipeline-adjustments-default') === 'true', 'adjusted');
    assert.equal(document.querySelector('[data-pipeline-adjustments-status]')!.textContent, 'The default pipeline, Careful, is adjusted here');
  } finally {
    await React.act(async () => { root.unmount(); });
    slots.resetSlotsForTests();
    await new Promise((r) => setTimeout(r, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});
