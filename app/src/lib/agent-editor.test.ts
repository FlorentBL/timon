import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from './test-wait';

test('agent editor derives identifiers, leaves cwd unset and saves tool denials', async () => {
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
  const zeus = { name: 'Zeus', role: 'researcher', memory_scope: 'AGENT', disallowed_tools: ['Write'] };
  let releaseCatalogs!: () => void;
  const catalogsReady = new Promise<void>((resolve) => { releaseCatalogs = resolve; });
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    await catalogsReady;
    if (url === '/api/ui/agents' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      const savedAgent = posts.at(-1)!;
      if (savedAgent.name === zeus.name) Object.assign(zeus, savedAgent.config);
      return Response.json({ ok: true });
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'Zeus' }] });
    if (url === '/api/ui/agents/Zeus') return Response.json(zeus);
    if (url === '/api/ui/agent-roles') return Response.json({
      roles: [{ id: 'research', label: 'Research', color: '#06b6d4', iconName: 'Telescope', default_model: 'sonnet', default_permission_mode: 'auto' }],
    });
    return Response.json({ agents: [], skills: [], servers: [], roles: [], projects: [], files: [], backends: [] });
  });
  const root = createRoot(document.getElementById('root')!);
  const nameInput = () => document.querySelector<HTMLInputElement>('[role="tabpanel"] input')!;
  // The button reads in the current language: French in the second half.
  const clickSave = (label = 'Save') => React.act(async () => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    assert.ok(button, `${label} is available`);
    button.click();
  });
  try {
    await React.act(async () => {
      root.render(React.createElement(AgentEditorModal));
      openAgentEditor({ isNew: true });
    });
    // The form is fetched on first open (next/dynamic), then paints at once.
    await waitUntil(React.act, () => document.querySelector('[role="tabpanel"] input') !== null, 'editor form loaded');
    const input = nameInput();
    assert.ok(input, 'creation initializes its draft before catalogs respond');
    assert.equal(input.getAttribute('aria-label'), 'Name');
    assert.match(document.querySelector('[role="tabpanel"]')!.textContent!, /shown in graph \+ console/);
    await React.act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'new.agent');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    assert.equal(document.activeElement, input, 'dialog permits focus on Name');
    assert.equal(nameInput().value, 'new.agent');
    await React.act(async () => { releaseCatalogs(); });
    assert.equal(nameInput(), input, 'catalog responses do not remount the input');
    assert.equal(nameInput().value, 'new.agent', 'late catalogs preserve the typed name');
    await clickSave();
    assert.equal(posts[0]?.name, 'new.agent', 'Save receives the typed name');
    assert.equal(Object.hasOwn(posts[0]!.config, 'cwd'), false, 'new agent has no invented cwd');
    assert.equal(posts[0]!.config.display_name, null, 'a name that is already a valid identifier is not stored twice');
    await React.act(async () => { closeAgentEditor(); });

    // The Name field is free text: the identifier is taken from it, and stays editable.
    const typeIn = (field: HTMLInputElement, value: string) => React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const identifierValue = () => document.querySelector('[data-agent-editor-identifier-value]')?.textContent;
    const identifierInput = () => document.querySelector<HTMLInputElement>('[data-agent-editor-identifier]');
    await React.act(async () => { openAgentEditor({ isNew: true }); });
    await waitUntil(React.act, () => nameInput()?.value === '', 'a blank creation form');
    await clickSave();
    assert.equal(posts.length, 1, 'an agent without a name is not saved');
    await typeIn(nameInput(), 'Zeus');
    assert.equal(identifierValue(), 'Zeus-2', 'a taken identifier gets a suffix');
    await typeIn(nameInput(), 'Ada Lovelace, the Builder 🚀');
    assert.equal(identifierValue(), 'Ada-Lovelace-the-Builder');
    assert.equal(identifierInput(), null, 'the identifier field is folded');
    await clickSave();
    assert.equal(posts[1]?.name, 'Ada-Lovelace-the-Builder');
    assert.equal(posts[1]!.config.display_name, 'Ada Lovelace, the Builder 🚀');
    await React.act(async () => { closeAgentEditor(); });

    // Typed by hand, the identifier no longer follows the name; a bad one is said in place.
    await React.act(async () => { openAgentEditor({ isNew: true }); });
    await waitUntil(React.act, () => nameInput()?.value === '', 'a blank creation form again');
    await typeIn(nameInput(), 'Grace Hopper');
    await React.act(async () => { document.querySelector<HTMLButtonElement>('[data-agent-editor-identifier-edit]')!.click(); });
    assert.equal(identifierInput()!.value, 'Grace-Hopper');
    await typeIn(identifierInput()!, 'not a name!');
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /Invalid name/);
    await clickSave();
    assert.equal(posts.length, 2, 'an invalid identifier is not saved');
    await typeIn(identifierInput()!, 'site.grace');
    await typeIn(nameInput(), 'Amazing Grace');
    assert.equal(identifierInput()!.value, 'site.grace', 'a hand-typed identifier is kept');
    await clickSave();
    assert.equal(posts[2]?.name, 'site.grace');
    assert.equal(posts[2]!.config.display_name, 'Amazing Grace');
    await React.act(async () => { closeAgentEditor(); });

    setLocale('fr');
    await React.act(async () => { openAgentEditor({ agent: 'Zeus' }); });
    await waitUntil(React.act, () => nameInput()?.value === 'Zeus', 'an agent without a display name shows its identifier');
    assert.equal(nameInput().getAttribute('aria-label'), 'Nom');
    assert.match(document.querySelector('[role="tabpanel"]')!.textContent!, /affiché dans le graphe et la console/); // french-ok: the French locale under test
    assert.ok(Array.from(document.querySelectorAll('[role="combobox"]')).some((el) => el.textContent?.trim() === 'Research'));
    assert.match(document.querySelector('[role="tabpanel"]')!.textContent!, /Identifiant technique/); // french-ok: the French locale under test
    await clickSave('Enregistrer');
    assert.equal(posts[3]?.name, 'Zeus');
    assert.equal(posts[3]?.config.role, 'researcher', 'editing other settings keeps the stored role ID');
    assert.equal(posts[3]!.config.display_name, null, 'the identifier shown in the Name field is not stored as a display name');
    assert.equal(Object.hasOwn(posts[3]!.config, 'cwd'), false, 'existing agent keeps cwd absent');
    assert.deepEqual(posts[3]!.config.disallowed_tools, ['Write'], 'an unrelated save keeps tool denials');
    assert.equal(Object.hasOwn(posts[3]!.config, 'memory_scope'), false, 'the daemon keeps the current scope');

    await React.act(async () => { document.querySelector<HTMLButtonElement>('[data-tab="permissions"]')!.click(); });
    const removeWrite = document.querySelector<HTMLButtonElement>('[role="tabpanel"] button[aria-label*="Write"]');
    assert.ok(removeWrite, 'the stored denial appears in Permissions');
    const deniedInput = removeWrite.closest('div')!.querySelector('input')!;
    await React.act(async () => { removeWrite.click(); });
    await clickSave('Enregistrer');
    assert.deepEqual(posts[4]!.config.disallowed_tools, [], 'removing the last denial sends an explicit empty list');
    assert.equal(document.querySelector('[role="tabpanel"] button[aria-label*="Write"]'), null);
    await typeIn(deniedInput, 'Bash');
    await React.act(async () => {
      deniedInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await clickSave('Enregistrer');
    assert.deepEqual(posts[5]!.config.disallowed_tools, ['Bash']);
    assert.equal(Object.hasOwn(posts[5]!.config, 'denied_tools'), false);
  } finally {
    releaseCatalogs();
    await React.act(async () => { closeAgentEditor(); root.unmount(); });
    // Radix restores focus on a timer; keep DOM globals alive until it finishes.
    await new Promise((resolve) => setTimeout(resolve, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
