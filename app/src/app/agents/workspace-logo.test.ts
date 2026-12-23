/**
 * A workspace's logo on the screens: drawn where it is set, and nothing
 * changes where it is not.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceChoices } from '@/lib/agents-workspace-selector';
import { resolveHierarchy } from '@/lib/hierarchy';
import type { PoleRecord } from './agents-client';
import { agentSearchEntries } from './agents-search-match';

const LOGO = '/api/uploads/projects/00000000-aaaa.png';
const pole = (slug: string, logo?: string): PoleRecord => ({
  slug, name: slug, color: null, lead_agent: null, projects: ['site'], ...(logo ? { logo } : {}),
});

async function setup() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><svg id="stage"><g id="links"></g><g id="flows"></g><g id="nodes"></g></svg>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'SVGElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const done = async () => {
    // Radix restores focus on the next task, with jsdom's globals.
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  };
  return { dom, install, done };
}

test('the selector and the search carry a logo only for a workspace that has one', () => {
  const workspaces = [pole('plain'), pole('marked', LOGO)];
  const choices = workspaceChoices({
    agents: [], workspaces, projects: [], hierarchy: resolveHierarchy([], workspaces, null), labels: { all: 'All', unassigned: 'None' },
  });
  assert.equal(choices.find((c) => c.key === 'marked')?.logo, LOGO);
  assert.equal('logo' in choices.find((c) => c.key === 'plain')!, false);

  const [plain] = agentSearchEntries({
    agents: [{ name: 'a', project: 'site' }], projects: [{ slug: 'site' }], workspaces: [pole('plain')], states: new Map(),
  });
  assert.deepEqual(plain!.workspace, { key: 'plain', label: 'plain', color: null });
  const [marked] = agentSearchEntries({
    agents: [{ name: 'a', project: 'site' }], projects: [{ slug: 'site' }], workspaces: [pole('marked', LOGO)], states: new Map(),
  });
  assert.equal(marked!.workspace?.logo, LOGO);
});

test('the canvas draws a logo on its grouping node and as a badge on the lead, nothing without one', async () => {
  const env = await setup();
  const d3 = await import('d3');
  const { constellationRenderer } = await import('./canvas-constellation');
  type Node = import('./canvas-constellation').Node;
  const doc = env.dom.window.document;
  const layer = (id: string) => d3.select(doc.getElementById(id) as unknown as SVGGElement);
  const renderer = constellationRenderer({
    gLinks: layer('links'), gFlows: layer('flows'), gNodes: layer('nodes'),
    bindNodes: () => {}, updateMascots: () => {}, toggleNodeFold: () => {},
  });
  const node = (id: string, extra: Partial<Node>): Node => ({
    id, kind: 'agent', status: 'idle', lastAction: '', isMain: false, spawnedBy: null, model: '', tokIn: 0, tokOut: 0, cost: 0,
    spawnedAt: 0, events: 0, tools: [], log: [], active: false, x: 0, y: 0, ...extra,
  });
  const group = node('workspace:ops', { kind: 'workspace', pole: { slug: 'ops', name: 'Ops' } });
  const lead = node('lead', { x: 100 });
  const element = (id: string) => doc.querySelector(`g.node[data-id="${id}"]`)!;
  const logoOf = (id: string) => element(id).querySelector('image.workspace-logo');
  const initials = () => element('workspace:ops').querySelector('text.node-label')!.textContent;
  const draw = () => renderer.drawGraph([group, lead], [], new Set(), 12, new Set(['ops']));

  draw();
  assert.equal(doc.querySelectorAll('image.workspace-logo').length, 0);
  assert.notEqual(initials(), '');
  assert.ok(element('workspace:ops').querySelector('.empty-sphere'), 'an empty workspace keeps its globe');

  group.workspaceLogo = LOGO;
  lead.workspaceLogo = LOGO;
  draw();
  assert.equal(logoOf('workspace:ops')?.getAttribute('href'), LOGO);
  assert.equal(logoOf('workspace:ops')?.getAttribute('width'), '40', 'the whole disc');
  assert.equal(initials(), '');
  assert.ok(!element('workspace:ops').querySelector('.empty-sphere'));
  assert.equal(logoOf('lead')?.getAttribute('width'), '16', 'a badge, the agent keeps its face');
  assert.notEqual(element('lead').querySelector('text.node-label')!.textContent, '');

  group.workspaceLogo = null;
  lead.workspaceLogo = null;
  draw();
  assert.equal(doc.querySelectorAll('image.workspace-logo').length, 0);
  assert.notEqual(initials(), '');
  renderer.dispose();
  await env.done();
});

test('the workspace dialog sends the logo only when it changed', async () => {
  const env = await setup();
  const bodies: unknown[] = [];
  env.install('fetch', async (_input: unknown, init?: RequestInit) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return Response.json({});
  });
  const React = await import('react');
  env.install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { PoleDialog } = await import('./pole-dialog');
  const doc = env.dom.window.document;
  const press = async (label: string) => {
    const button = Array.from(doc.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === label);
    assert.ok(button, `no button "${label}"`);
    await React.act(async () => { button.click(); });
  };
  const open = async (record: PoleRecord, mode?: 'logo-workspace') => {
    const root = createRoot(doc.getElementById('root')!);
    await React.act(async () => {
      root.render(React.createElement(PoleDialog, { pole: record, mode, agents: [], onClose: () => {}, onSaved: () => {} }));
    });
    return async () => { await React.act(async () => { root.unmount(); }); };
  };

  let close = await open(pole('plain'));
  assert.ok(!doc.querySelector('[role="dialog"] [data-workspace-logo]'));
  await press('Save');
  assert.deepEqual(bodies.pop(), { name: 'plain', color: null, lead_agent: null });
  await close();

  close = await open(pole('marked', LOGO), 'logo-workspace');
  assert.equal(doc.querySelector('[role="dialog"] [data-workspace-logo]')?.getAttribute('src'), LOGO);
  assert.equal(doc.querySelector('[role="dialog"] input[type="file"]')?.getAttribute('accept'), 'image/png,image/webp');
  await press('Clear the logo');
  await press('Save');
  assert.deepEqual(bodies.pop(), { logo: null });
  await close();
  await env.done();
});
