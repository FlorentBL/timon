/**
 * The workflow's Pipeline block (`kanban.pipeline`, slice 11e): its place in
 * the palette, its inspector (the pipelines of the chosen project, the ones
 * that cannot run there disabled with their reason, the links to the
 * Pipelines page and the way back), and what a run's page says of it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getLocale, setLocale, t } from '@/lib/i18n';
import '@/lib/i18n-test-locales';
import type { KanbanPipelineView } from '@/plugins-client/kanban/pipeline-types';
import { nodeTypeDescription, nodeTypeLabel, presentationFor, defaultConfig } from './node-catalog';
import {
  nodeOfSearch, pipelineCreatedSince, pipelinesPageHref, rememberPipelineReturn, takePipelineReturn, workflowNodeHref, workflowReturnOf,
} from './pipeline-block-model';
import { pipelineRunViews } from './pipeline-run-card';
import type { RunNode, Workflow, WorkflowDefinition, WorkflowNode } from './types';

const view = (id: string, extra: Partial<KanbanPipelineView> = {}): KanbanPipelineView => ({
  id, name: id, version: 1, builtin: false, steps: [], owner_user_id: null, created_at: 1, updated_at: 1, ...extra,
});

test('the palette offers "Pipeline" in the agents section, next to Agent and Skill', () => {
  const previous = getLocale();
  try {
    assert.equal(presentationFor('kanban.pipeline').category, 'agent');
    assert.equal(presentationFor('agent').category, 'agent');
    setLocale('en');
    assert.equal(nodeTypeLabel('kanban.pipeline'), 'Pipeline');
    assert.equal(nodeTypeDescription('kanban.pipeline'), 'Runs a Kanban pipeline and waits for its result.');
    setLocale('fr');
    assert.equal(nodeTypeDescription('kanban.pipeline'), 'Lance un pipeline Kanban et attend son résultat.'); // french-ok: the French translation under test
    assert.deepEqual(defaultConfig('kanban.pipeline'), { pipeline: 'full', project: '', title: '{{input.text}}', description: '' });
  } finally {
    setLocale(previous);
  }
});

test('the links to the Pipelines page carry the way back, and only a workflow page is a way back', () => {
  const back = workflowNodeHref('daily build', 'pipe-1');
  assert.equal(back, '/workflows/daily%20build?node=pipe-1');
  assert.equal(nodeOfSearch('?node=pipe-1'), 'pipe-1');
  const open = pipelinesPageHref({ pipeline: 'note', project: 'shop', returnTo: back });
  assert.equal(new URL(open, 'http://x').pathname, '/kanban/pipelines');
  assert.equal(new URL(open, 'http://x').searchParams.get('pipeline'), 'note');
  assert.equal(workflowReturnOf(new URL(open, 'http://x').search), back);
  assert.equal(new URL(pipelinesPageHref({ project: 'shop', returnTo: back }), 'http://x').searchParams.get('pipeline'), null);
  for (const evil of ['https://evil.example/workflows/x', '//evil.example/workflows/x', '/workflows//evil.example', '/kanban', '/workflows\\x', '']) {
    assert.equal(workflowReturnOf(`?return=${encodeURIComponent(evil)}`), null, evil);
  }
});

test('back from "New pipeline…", the block takes the pipeline created meanwhile, once', () => {
  const store = new Map<string, string>();
  const session = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  rememberPipelineReturn({ workflowId: 'wf', nodeId: 'pipe', known: ['full', 'old'] }, session, 1_000);
  assert.equal(takePipelineReturn('wf', 'other', session, 2_000), null, 'another block takes nothing');
  const errand = takePipelineReturn('wf', 'pipe', session, 2_000);
  assert.deepEqual(errand?.known, ['full', 'old']);
  assert.equal(takePipelineReturn('wf', 'pipe', session, 2_000), null, 'taken once');
  const listed = [view('full', { builtin: true }), view('old'), view('fresh', { created_at: 5 }), view('fresher', { created_at: 9 })];
  assert.equal(pipelineCreatedSince(errand!.known, listed), 'fresher');
  assert.equal(pipelineCreatedSince(['full', 'old', 'fresh', 'fresher'], listed), null);
  rememberPipelineReturn({ workflowId: 'wf', nodeId: 'pipe', known: [] }, session, 0);
  assert.equal(takePipelineReturn('wf', 'pipe', session, 2 * 60 * 60 * 1000), null, 'an errand of hours ago is stale');
});

test('the run page shows the root task and the outcome; a cancelled run says the chain keeps running', () => {
  const definition = {
    schemaVersion: 1, variables: [], settings: { maxParallel: 3, onError: 'fail', overlap: 'skip' }, edges: [],
    nodes: [
      { id: 'a', type: 'kanban.pipeline', label: 'Ship it', config: { pipeline: 'full' } },
      { id: 'b', type: 'kanban.pipeline', config: { pipeline: 'note' } },
      { id: 'c', type: 'kanban.pipeline', config: { pipeline: 'note' } },
      { id: 'd', type: 'kanban.pipeline', config: { pipeline: 'note' } },
    ],
  } as unknown as WorkflowDefinition;
  const row = (node_id: string, status: string, output: unknown, attempt = 1) => ({ node_id, status, attempt, output: JSON.stringify(output) }) as unknown as RunNode;
  const views = pipelineRunViews(definition, [
    row('a', 'ok', { taskId: 't1', pipeline: 'full', project: 'shop', outcome: 'done', mergedSha: 'abcdef0123456789' }),
    row('b', 'ok', { taskId: 't2', pipeline: 'note', outcome: 'failed', reason: 'root_blocked' }),
    row('c', 'cancelled', { taskId: 't3', pipeline: 'note' }),
    row('d', 'pending', null),
  ]);
  assert.deepEqual(views.map((v) => [v.nodeId, v.label, v.state, v.taskId, v.reason, v.mergedSha]), [
    ['a', 'Ship it', 'done', 't1', null, 'abcdef0123456789'],
    ['b', 'b', 'failed', 't2', 'root_blocked', null],
    ['c', 'c', 'cancelled', 't3', null, null],
  ]);
  const previous = getLocale();
  try {
    setLocale('en');
    assert.match(t('workflows.pipelineRun.cancelledHint'), /keeps running on the board/);
    assert.notEqual(t('workflows.pipelineRun.reason.root_blocked'), 'workflows.pipelineRun.reason.root_blocked');
  } finally {
    setLocale(previous);
  }
});

test('the inspector lists the project\'s pipelines, the unavailable ones disabled with their reason, and links to the Pipelines page', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/workflows/daily?node=pipe', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLSelectElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'getComputedStyle', 'sessionStorage']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const asked: string[] = [];
  install('fetch', async (input: string) => {
    const url = String(input);
    asked.push(url);
    if (url === '/api/ui/projects') return Response.json({ projects: [{ slug: 'shop', name: 'Shop' }] });
    if (url.startsWith('/api/ui/kanban/pipelines')) {
      return Response.json({ pipelines: [
        view('full', { builtin: true, name: 'full' }),
        view('note', { name: 'Note', created_at: 2 }),
        view('designed', { name: 'Designed', unavailable: { step: 'design', kind: 'chore', reason: 'no_agent_type', agentType: 'ops' } }),
        view('fresh', { name: 'Fresh', created_at: 9 }),
      ] });
    }
    return Response.json({}, { status: 404 });
  });
  const previous = getLocale();
  setLocale('en');
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { PipelineBlockSettings } = await import('./pipeline-block-settings');
  // The person left to create a pipeline when the list held `full`, `note` and `designed`.
  rememberPipelineReturn({ workflowId: 'wf-1', nodeId: 'pipe', known: ['full', 'note', 'designed'] });
  const changes: Record<string, unknown>[] = [];
  const workflow = { id: 'wf-1', slug: 'daily' } as Workflow;
  const node = { id: 'pipe', type: 'kanban.pipeline', config: { pipeline: 'designed', project: 'shop', title: 'Build', description: '' } } as WorkflowNode;
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await React.act(async () => { root.render(React.createElement(PipelineBlockSettings, { workflow, node, onChange: (config) => changes.push(config) })); });
    for (let i = 0; i < 6; i += 1) await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.ok(asked.includes('/api/ui/kanban/pipelines?project=shop'), 'the list is judged for the project');
    const options = Array.from(dom.window.document.querySelectorAll('option'));
    const label = (id: string) => options.find((o) => o.value === id && o.closest('select')?.querySelectorAll('option[value="full"]').length);
    assert.equal(label('note')?.disabled, false);
    assert.equal(label('full')?.textContent, 'Code, review, merge, doc', 'a built-in reads its translated name');
    assert.match(label('designed')?.textContent ?? '', /^Designed — .+/, 'an unavailable pipeline says why');
    assert.ok(dom.window.document.querySelector('[data-pipeline-unavailable]'), 'the chosen one\'s reason is shown under the list');
    const openHref = dom.window.document.querySelector('[data-pipeline-open]')?.getAttribute('href') ?? '';
    assert.equal(new URL(openHref, 'http://x').searchParams.get('pipeline'), 'designed');
    assert.equal(workflowReturnOf(new URL(openHref, 'http://x').search), '/workflows/daily?node=pipe');
    assert.ok(dom.window.document.querySelector('[data-pipeline-new]'));
    assert.deepEqual(changes.at(-1), { pipeline: 'fresh', project: 'shop', title: 'Build', description: '' }, 'back from creating one, the new pipeline is selected');
    for (const field of Array.from(dom.window.document.querySelectorAll('select, input, textarea'))) {
      assert.match(field.className, /\[@media_\(pointer:coarse\)\]:text-\[16px\]/, 'a small field keeps 16px on touch');
    }
  } finally {
    await React.act(async () => root.unmount());
    setLocale(previous);
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
