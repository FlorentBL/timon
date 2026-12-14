/**
 * The rename dialog of an agent's right-click menu edits the name people read:
 * free text is accepted (capitals, spaces, punctuation, emoji), what a
 * one-line label cannot hold is refused before any request, the identifier
 * is shown and never changes, and a saved name tells the open views.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from './test-wait';
import { AGENTS_CHANGED_EVENT, type AgentRename } from './agents-changed';
import { resetAgentLabelsForTests } from './agent-label';

test('the rename dialog takes a free display name, refuses what a label cannot hold, and never renames the identifier', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'DocumentFragment'] as const) {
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
  const { RenameAgentDialog } = await import('../components/agent-editor/rename-agent-dialog');
  const { getLocale, setLocale } = await import('./i18n');
  const previousLocale = getLocale();
  setLocale('en');

  type Patch = { agent: string; body: { display_name: string | null } };
  const patches: Patch[] = [];
  const otherWrites: string[] = [];
  let stored: string | null = null;
  let refuse = false;
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const config = /^\/api\/ui\/agents\/([^/]+)\/config$/.exec(url);
    if (config && init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body)) as Patch['body'];
      patches.push({ agent: decodeURIComponent(config[1]!), body: patch });
      if (refuse) return Response.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
      stored = patch.display_name;
      return Response.json({ ok: true });
    }
    if (init?.method && init.method !== 'GET') otherWrites.push(`${init.method} ${url}`);
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'Zeus', display_name: stored }] });
    return Response.json({});
  });
  resetAgentLabelsForTests();
  let changes = 0;
  const renames: AgentRename[] = [];
  window.addEventListener(AGENTS_CHANGED_EVENT, (event) => {
    changes += 1;
    const rename = (event as CustomEvent<AgentRename | undefined>).detail;
    if (rename) renames.push(rename);
  });

  let closed = 0;
  let root = createRoot(document.getElementById('root')!);
  const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');
  const confirm = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Confirm');
  const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? '';
  const type = async (value: string) => {
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input()!, value);
      input()!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const submit = async () => { await React.act(async () => { confirm()!.click(); }); };
  const open = async () => {
    await React.act(async () => {
      root.render(React.createElement(RenameAgentDialog, { agent: 'Zeus', onClose: () => { closed += 1; } }));
    });
  };
  try {
    await open();
    await waitUntil(React.act, () => input()?.value === 'Zeus', 'an agent without a display name shows its identifier');
    assert.equal(confirm()?.disabled, true, 'nothing to confirm while the name is unchanged');
    assert.equal(document.querySelector('[data-rename-identifier]')?.textContent, 'Identifier: Zeus');

    await type('x'.repeat(65));
    await submit();
    await waitUntil(React.act, () => alertText() !== '', 'a name off the rule is said');
    assert.match(alertText(), /too long: 64 characters at most/);
    await type(`evil${String.fromCodePoint(0x202e)}name`);
    await submit();
    await waitUntil(React.act, () => /text direction/.test(alertText()), 'bidirectional formatting is refused');
    assert.equal(patches.length, 0, 'a refused name never reaches the daemon');

    // What the identifier refuses is what the display name is for.
    const free = 'Zeus, the Thunderer ⚡ (v2)';
    await type(free);
    assert.equal(alertText(), '', 'typing clears the refusal');
    refuse = true;
    await submit();
    await waitUntil(React.act, () => alertText() !== '', 'a refusal of the daemon is said');
    assert.equal(closed, 0, 'the dialog stays open on a refusal');
    refuse = false;
    await submit();
    await waitUntil(React.act, () => closed === 1, 'a saved name closes the dialog');
    assert.deepEqual(patches.at(-1), { agent: 'Zeus', body: { display_name: free } });
    assert.ok(changes >= 1, 'the open views are told');
    assert.deepEqual(renames, [], 'the identifier did not change: no rename is announced');
    assert.deepEqual(otherWrites, [], 'no rename request, only the config patch');
    assert.doesNotMatch(document.body.textContent ?? '', /Invalid name|slug/i);

    // Reopened: the dialog shows the name it saved; the identifier itself gives it back.
    await React.act(async () => { root.unmount(); });
    root = createRoot(document.getElementById('root')!);
    await open();
    await waitUntil(React.act, () => input()?.value === free, 'the saved display name is shown');
    await type('  Zeus  ');
    await submit();
    await waitUntil(React.act, () => closed === 2, 'clearing the name closes the dialog');
    assert.deepEqual(patches.at(-1), { agent: 'Zeus', body: { display_name: null } });
  } finally {
    await React.act(async () => { root.unmount(); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    resetAgentLabelsForTests();
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
