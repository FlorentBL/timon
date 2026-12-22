import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from './test-wait';

// Opening an agent waits for the agents list and its own record, not for the
// catalogs the other tabs pick from; one catalog that fails leaves the others.
test('agent editor opens an agent before the catalogs land, and a failed catalog spares the others', async () => {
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
  const { getLocale, setLocale } = await import('./i18n');
  await import('./i18n-test-locales');
  const previousLocale = getLocale();
  setLocale('en');
  const posts: Array<{ name: string; config: Record<string, unknown> }> = [];
  const asked: string[] = [];
  // The slow catalogs: teams and projects answer only when released.
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
  let slowServed = 0;
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    if (url === '/api/ui/agents' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'Sable', role: 'researcher', project: 'mousse' }] });
    if (url === '/api/ui/agents/Sable') return Response.json({ name: 'Sable', role: 'researcher', project: 'mousse' });
    if (url === '/api/ui/mcp') throw new TypeError('network down');
    if (url === '/api/ui/teams' || url === '/api/ui/projects') {
      await slow;
      slowServed += 1;
      return url === '/api/ui/projects'
        ? Response.json({ projects: [{ slug: 'mousse' }] })
        : Response.json({ teams: [] });
    }
    if (url === '/api/ui/agent-roles') return Response.json({
      roles: [{ id: 'research', label: 'Research', color: '#06b6d4', iconName: 'Telescope', default_model: 'sonnet', default_permission_mode: 'auto' }],
    });
    return Response.json({ agents: [], skills: [], servers: [], roles: [], projects: [], files: [], backends: [], workspaces: [], attachments: [] });
  });
  const root = createRoot(document.getElementById('root')!);
  const nameInput = () => document.querySelector<HTMLInputElement>('[role="tabpanel"] input');
  try {
    await React.act(async () => {
      root.render(React.createElement(AgentEditorModal));
      openAgentEditor({ agent: 'Sable' });
    });
    await waitUntil(React.act, () => nameInput()?.value === 'Sable', 'the agent opens while two catalogs are still on their way');
    assert.ok(
      Array.from(document.querySelectorAll('[role="combobox"]')).some((el) => el.textContent?.trim() === 'Research'),
      'the roles catalog fills its list although the MCP catalog failed',
    );
    // It used to be read three times: on mount, with the other catalogs, then for the draft's folder.
    assert.equal(asked.filter((u) => u.startsWith('/api/ui/skills?') || u === '/api/ui/skills').length, 1, 'the skills catalog is read once on open');

    await React.act(async () => { releaseSlow(); });
    await waitUntil(React.act, () => slowServed === 2, 'the late catalogs land');
    assert.equal(nameInput()?.value, 'Sable', 'a late catalog does not reset the form');

    const save = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Save');
    assert.ok(save, 'Save is available');
    await React.act(async () => { save.click(); });
    await waitUntil(React.act, () => posts.length === 1, 'the save is sent');
    assert.equal(posts[0]!.name, 'Sable');
    assert.equal(posts[0]!.config.role, 'researcher', 'the stored role is kept');
    assert.equal(posts[0]!.config.project, 'mousse', 'the stored project is kept');
    assert.equal(Object.hasOwn(posts[0]!.config, 'mcp_servers') ? posts[0]!.config.mcp_servers : undefined, undefined, 'no MCP server is invented');
  } finally {
    releaseSlow();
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
