import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from './test-wait';

// Two reloads overlap (the opening, then a save right after): the newer read
// of the roles fails on the network while the older one is still on its way.
// The older answer must still fill the list instead of leaving it empty.
test('a newer catalog read that fails does not throw away the older answer', async () => {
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
  const posts: unknown[] = [];
  // The first read of the roles answers only when released; the second fails.
  let releaseRoles!: () => void;
  const rolesHeld = new Promise<void>((resolve) => { releaseRoles = resolve; });
  let roleReads = 0;
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/ui/agents' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'Sable', role: 'researcher', project: 'mousse' }] });
    if (url === '/api/ui/agents/Sable') return Response.json({ name: 'Sable', role: 'researcher', project: 'mousse' });
    if (url === '/api/ui/agent-roles') {
      roleReads += 1;
      if (roleReads > 1) throw new TypeError('network down');
      await rolesHeld;
      return Response.json({
        roles: [{ id: 'research', label: 'Research', color: '#06b6d4', iconName: 'Telescope', default_model: 'sonnet', default_permission_mode: 'auto' }],
      });
    }
    return Response.json({ agents: [], skills: [], servers: [], roles: [], projects: [], files: [], backends: [], workspaces: [], attachments: [] });
  });
  const root = createRoot(document.getElementById('root')!);
  const nameInput = () => document.querySelector<HTMLInputElement>('[role="tabpanel"] input');
  const rolesShown = () => Array.from(document.querySelectorAll('[role="combobox"]')).some((el) => el.textContent?.trim() === 'Research');
  try {
    await React.act(async () => {
      root.render(React.createElement(AgentEditorModal));
      openAgentEditor({ agent: 'Sable' });
    });
    await waitUntil(React.act, () => nameInput()?.value === 'Sable', 'the agent opens while the roles are on their way');
    assert.equal(rolesShown(), false, 'the roles have not landed yet');

    const save = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Save');
    assert.ok(save, 'Save is available');
    await React.act(async () => { save.click(); });
    await waitUntil(React.act, () => posts.length === 1 && roleReads === 2, 'the save reloads the catalogs, and the roles read fails');

    await React.act(async () => { releaseRoles(); });
    await waitUntil(React.act, rolesShown, 'the older answer of the roles fills the list');
  } finally {
    releaseRoles();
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
