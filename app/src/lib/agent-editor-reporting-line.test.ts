/**
 * The agent editor shows where the agent hangs on the canvas (`reports_to`),
 * warns when that line leaves the agent's project, puts it back on its default
 * line, and drops a line out of the project when a save moves the agent to
 * another project.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { getLocale, setLocale } from './i18n';
import './i18n-test-locales';
import { waitUntil } from './test-wait';

type Row = { name: string; role?: string; project?: string; cwd?: string; reports_to?: string | null; main?: boolean };

test('the Orchestration tab names the line, warns outside the project, and a save that moves the agent drops it', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'DocumentFragment'] as const) {
    install(key, dom.window[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AgentEditorModal, openAgentEditor, closeAgentEditor } = await import('../components/agent-editor/agent-editor-modal');
  const previousLocale = getLocale();
  setLocale('en');

  const rows: Row[] = [
    { name: 'boss', role: 'orchestrator', main: true },
    { name: 'core.main', role: 'orchestrator', project: 'core', main: false },
    { name: 'stray', role: 'coder', project: 'lab', cwd: '/workspace/projects/lab', reports_to: 'core.main', main: false },
  ];
  const patches: unknown[] = [];
  const posts: Array<{ config: Record<string, unknown> }> = [];
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/ui/agents/stray/config' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { reports_to: string | null };
      patches.push(body);
      rows[2] = { ...rows[2]!, reports_to: body.reports_to };
      return Response.json({ name: 'stray' });
    }
    if (url === '/api/ui/agents' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as { config: Record<string, unknown> });
      return Response.json({ name: 'stray' });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: rows });
    if (url === '/api/ui/agents/stray') return Response.json(rows[2]);
    if (url === '/api/ui/workspaces') return Response.json({ workspaces: [] });
    return Response.json({ agents: [], skills: [], servers: [], roles: [], projects: [], files: [], backends: [], profiles: [] });
  });

  const root = createRoot(document.getElementById('root')!);
  const q = (selector: string) => document.querySelector<HTMLElement>(selector);
  try {
    await React.act(async () => {
      root.render(React.createElement(AgentEditorModal));
      openAgentEditor({ agent: 'stray', tab: 'orchestration' });
    });
    await waitUntil(React.act, () => q('[data-reporting-line-value]') !== null, 'the line is shown');
    assert.equal(q('[data-reporting-line-value]')!.textContent, 'core.main');
    assert.match(q('[data-reporting-line]')!.textContent ?? '', /Default: project lab/);
    assert.equal(q('[data-reporting-line-outside]')!.textContent?.includes("Attached outside its project: it shows in core.main's group"), true);

    await React.act(async () => { q('[data-reporting-line-reset]')!.click(); });
    await waitUntil(React.act, () => q('[data-reporting-line-outside]') === null, 'the warning goes with the line');
    assert.deepEqual(patches, [{ reports_to: null }]);
    assert.equal(q('[data-reporting-line-value]')!.textContent, 'Default: project lab');

    // Back out of the project on disk, then a save that moves the agent to another project.
    rows[2] = { ...rows[2]!, reports_to: 'core.main' };
    await React.act(async () => { closeAgentEditor(); });
    await React.act(async () => { openAgentEditor({ agent: 'stray', tab: 'workspace' }); });
    await waitUntil(React.act, () => q('[role="tabpanel"] input') !== null, 'the workspace tab is shown');
    const cwd = q('[role="tabpanel"] input') as HTMLInputElement;
    await waitUntil(React.act, () => cwd.value === '/workspace/projects/lab', 'the cwd is loaded');
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(cwd, '/workspace/projects/shop');
      cwd.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await React.act(async () => {
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Save')!.click();
    });
    await waitUntil(React.act, () => posts.length === 1, 'the save reached the daemon');
    assert.equal(posts[0]!.config.project, 'shop');
    assert.equal(posts[0]!.config.reports_to, null);

    // A save that leaves the project alone keeps the line drawn on the canvas.
    await waitUntil(React.act, () => Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Save' && !b.hasAttribute('disabled')), 'the editor is ready again');
    rows[2] = { ...rows[2]!, project: 'shop', cwd: '/workspace/projects/shop', reports_to: 'core.main' };
    await React.act(async () => { closeAgentEditor(); });
    await React.act(async () => { openAgentEditor({ agent: 'stray', tab: 'workspace' }); });
    await waitUntil(React.act, () => (q('[role="tabpanel"] input') as HTMLInputElement | null)?.value === '/workspace/projects/shop', 'the agent is reloaded');
    await React.act(async () => {
      Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Save')!.click();
    });
    await waitUntil(React.act, () => posts.length === 2, 'the second save reached the daemon');
    assert.equal('reports_to' in posts[1]!.config, false);
  } finally {
    await React.act(async () => { closeAgentEditor(); root.unmount(); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
