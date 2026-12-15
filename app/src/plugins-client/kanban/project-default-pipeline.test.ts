/**
 * A project's default pipeline, the interface's part: its row in the
 * project's settings (`project-default-pipeline-setting.tsx`), what a new code
 * task's menu opens on (`projectDefaultChoice`), and the planner bloc that
 * opened on it (`planBlocs`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';
import { projectDefaultChoice } from '@/components/task-form/task-form-model';
import { planBlocs } from '@/lib/series-plan-blocs';
import type { KanbanPipelineView, PipelineStepView } from './pipeline-types';

const step = (id: string, kind: PipelineStepView['kind'], extra: Partial<PipelineStepView> = {}): PipelineStepView => ({
  id, kind, instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...extra,
});

test('a new code task opens on the project\'s default when a code task can start in it, else on full', () => {
  const listed = [
    { id: 'careful', name: 'Careful', builtin: false, steps: [{ kind: 'code' }] },
    { id: 'notes', name: 'Notes', builtin: false, steps: [{ kind: 'chore' }] },
    { id: 'far', name: 'Far', builtin: false, steps: [{ kind: 'code' }], unavailable: { step: 'code', kind: 'code', reason: 'no_agent' as const } },
  ];
  assert.equal(projectDefaultChoice(listed, { pipeline: 'careful' }), 'careful');
  assert.equal(projectDefaultChoice(listed, { pipeline: 'code-self' }), 'code-self');
  assert.equal(projectDefaultChoice(listed, { pipeline: 'notes' }), 'full', 'a chore at its root is not a code task\'s');
  assert.equal(projectDefaultChoice(listed, { pipeline: 'far' }), 'full');
  assert.equal(projectDefaultChoice(listed, { pipeline: 'gone' }), 'full');
  assert.equal(projectDefaultChoice(listed, { pipeline: null }), 'full');
  assert.equal(projectDefaultChoice(listed, undefined), 'full');
});

test('a planner bloc keeps the daemon\'s mark that it opened on the project\'s default', () => {
  const blocs = planBlocs({
    volets: [{ title: 'A' }, { title: 'B' }],
    blocs: { A: { destination: 'careful', project_default: true }, B: { destination: 'full' } },
  });
  assert.deepEqual(blocs.map((b) => [b.name, b.projectDefault ?? false]), [['A', true], ['B', false]]);
});

test('the project\'s row: the default with its steps and crew, a menu of the usable pipelines, None clears it', async () => {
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
  install('DOMRect', dom.window.DOMRect);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const careful: KanbanPipelineView = {
    id: 'careful', name: 'Careful', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 1,
    steps: [step('code', 'code', { agentType: 'coder', on: { pass: 'review' } }), step('review', 'review', { agentType: 'reviewer', terminal: true })],
    default_for: ['acme'],
    crew: [
      { step: 'code', kind: 'code', agents: ['acme.coder'], agentType: 'coder' },
      { step: 'review', kind: 'review', agents: ['acme.reviewer'], agentType: 'reviewer' },
    ],
  };
  const far: KanbanPipelineView = {
    ...careful, id: 'far', name: 'Far', default_for: [], crew: [],
    unavailable: { step: 'review', kind: 'review', reason: 'no_agent_type', agentType: 'tester' },
  };
  const plain: KanbanPipelineView = { ...careful, id: 'plain', name: 'Plain', default_for: [] };
  let stored: string | null = 'careful';
  const puts: unknown[] = [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    if (url === '/api/ui/auth/me') return Response.json({ user: null, needsSetup: false, can: { 'projects:manage': true } });
    if (url === '/api/ui/kanban/pipelines') return Response.json({ pipelines: [careful, far, plain] });
    if (url === '/api/ui/kanban/projects/acme/pipeline-adjustments') {
      return Response.json({ adjustments: [{ pipeline_id: 'careful', steps: { code: { instructions: 'Go slow' } } }] });
    }
    if (url === '/api/ui/kanban/pipelines?project=acme') {
      return Response.json({
        pipelines: [careful, far, plain].map((p) => ({ ...p, default_for: p.id === stored ? ['acme'] : [] })),
        ...(stored ? { project_default: { pipeline: stored, refusal: null } } : {}),
      });
    }
    if (url === '/api/ui/projects/acme/meta' && method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { default_pipeline: string | null };
      puts.push(body);
      stored = body.default_pipeline;
      return Response.json({ meta: { default_pipeline: stored } });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'acme.coder' }, { name: 'acme.reviewer' }] });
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
  const { ProjectDefaultPipelineSetting } = await import('./project-default-pipeline-setting');
  const { PipelineAdjustmentsSetting } = await import('./pipeline-adjustments-setting');
  const { ProjectSettingsSlot } = await import('@/components/project-settings-slot');
  slots.register({ slot: 'project.settings', pluginId: '@timon/kanban', key: 'default-pipeline' }, ProjectDefaultPipelineSetting);
  slots.register({ slot: 'project.settings', pluginId: '@timon/kanban', key: 'pipeline-adjustments' }, PipelineAdjustmentsSetting);
  const adjustLine = () => document.querySelector('[data-pipeline-adjustments-status]')?.textContent ?? '';
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const openMenu = async () => {
    const trigger = document.querySelector('[data-project-default-open]') as HTMLElement;
    await React.act(async () => {
      trigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await until(() => !!document.querySelector('[data-project-default-choice="careful"]'), 'the menu');
  };
  try {
    await React.act(async () => { root.render(React.createElement(ProjectSettingsSlot, { project: 'acme' })); });
    await until(() => !!document.querySelector('[data-project-default-name="careful"]'), 'the row');
    const row = document.querySelector('[data-project-default-pipeline="acme"]')!;
    assert.match(row.textContent ?? '', /Default pipeline/);
    assert.equal(document.querySelector('[data-project-default-name]')!.textContent, 'Careful · Code → Review');
    assert.match(row.textContent ?? '', /New tasks and series of this project start in this pipeline, unless the pilot or you pick another\./);
    // Who runs it there, as the planner card shows a bloc's crew.
    assert.deepEqual(Array.from(row.querySelectorAll('[data-crew-member]')).map((m) => m.getAttribute('data-crew-member')),
      ['agent:acme.coder', 'agent:acme.reviewer']);

    await until(() => adjustLine() === 'The default pipeline, Careful, is adjusted here', 'the adjustments row on the default');

    await openMenu();
    const far = document.querySelector('[data-project-default-choice="far"]')!;
    assert.equal(far.getAttribute('aria-disabled'), 'true', 'one that cannot run here is listed disabled');
    assert.match(far.textContent ?? '', /tester/);
    assert.equal(document.querySelector('[data-project-default-page]')?.getAttribute('href'), '/kanban/pipelines?project=acme');
    // Another default: the adjustments row below follows without the panel being reopened.
    await React.act(async () => { (document.querySelector('[data-project-default-choice="plain"]') as HTMLElement).click(); });
    await until(() => puts.length === 1, 'the write');
    assert.deepEqual(puts[0], { default_pipeline: 'plain' });
    await until(() => adjustLine() === 'The default pipeline, Plain, runs as written here · 1 pipeline adjusted for this project',
      'the adjustments row on the new default');

    await openMenu();
    await React.act(async () => { (document.querySelector('[data-project-default-choice=""]') as HTMLElement).click(); });
    await until(() => puts.length === 2, 'the second write');
    assert.deepEqual(puts[1], { default_pipeline: null });
    await until(() => document.querySelector('[data-project-default-name]')?.textContent === 'None', 'cleared');
    assert.equal(row.querySelectorAll('[data-crew-member]').length, 0);
    await until(() => adjustLine() === '1 pipeline adjusted for this project', 'the adjustments row without a default');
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
