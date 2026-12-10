/**
 * The Orchestration tab's pick is part of the agent editor's draft: it
 * survives a tab switch, closing the editor asks before dropping it, and the
 * dialog's Save writes it (there is no Apply button of its own). A refused
 * write keeps it pending and says why on the tab.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { answerConfirmsForTests } from '@/components/confirm-dialog/confirm-dialog-context';
import { waitUntil } from './test-wait';

test('the orchestration pick is part of the draft: kept across tabs, guarded on close, written by Save', async () => {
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
  const asked: string[] = [];
  let answer = false;
  answerConfirmsForTests(({ title }) => { asked.push(title); return answer; });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AgentEditorModal, openAgentEditor, closeAgentEditor } = await import('../components/agent-editor/agent-editor-modal');
  const { getLocale, setLocale } = await import('./i18n');
  const previousLocale = getLocale();
  setLocale('en');

  let zeus: Record<string, unknown> = { name: 'Zeus', orchestrates: null, effective_orchestrates: ['Hera'], orchestrates_source: 'reports_to' };
  let refuse = false;
  const writes: { url: string; method: string; body: unknown }[] = [];
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method !== 'GET') writes.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/ui/agents/Zeus/orchestrates' && method === 'PUT') {
      if (refuse) return Response.json({ error: 'forbidden', reason: 'not allowed here' }, { status: 403 });
      const orchestrates = (JSON.parse(String(init!.body)) as { orchestrates: string[] | '*' | null }).orchestrates;
      zeus = { ...zeus, orchestrates, effective_orchestrates: orchestrates ?? ['Hera'], orchestrates_source: orchestrates === null ? 'reports_to' : 'explicit' };
      return Response.json(zeus);
    }
    if (url === '/api/ui/agents' && method === 'POST') return Response.json({ ok: true });
    if (url === '/api/ui/agents') return Response.json({ agents: [zeus, { name: 'Hera' }, { name: 'Apollo' }] });
    if (url === '/api/ui/agents/Zeus') return Response.json(zeus);
    return Response.json({ agents: [], skills: [], servers: [], roles: [], projects: [], files: [], backends: [], teams: [] });
  });

  const root = createRoot(document.getElementById('root')!);
  const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
  const click = (el: HTMLElement | null | undefined) => React.act(async () => { assert.ok(el); el.click(); });
  const closeButton = () => document.querySelector<HTMLElement>('button[aria-label="Close"]');
  const tabNamed = (name: RegExp) => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((b) => name.test(b.textContent ?? ''));
  const saveButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === 'Save');
  const state = () => $('[data-orchestration-state]')!.getAttribute('data-orchestration-state');
  const orchestrationWrites = () => writes.filter((w) => w.url === '/api/ui/agents/Zeus/orchestrates');
  const open = async () => {
    await React.act(async () => { openAgentEditor({ agent: 'Zeus' }); });
    // The form is fetched on first open (next/dynamic).
    await waitUntil(React.act, () => tabNamed(/orchestration/i) !== undefined, 'editor form loaded');
    await click(tabNamed(/orchestration/i));
    await waitUntil(React.act, () => $('[data-orchestration-state]') !== null, 'orchestration list shown');
  };
  try {
    await React.act(async () => { root.render(React.createElement(AgentEditorModal)); });
    await open();
    assert.ok($('[data-orchestration]'), 'the Orchestration tab shows the list');
    assert.equal($('[data-orchestration-apply]'), null, 'no Apply button: Save is the only way to validate');

    // Untouched: closing asks nothing.
    await click($('[data-orchestration-none]'));
    await click($('[data-orchestration-restore]'));
    assert.equal(state(), 'inherited');
    await click(closeButton());
    assert.deepEqual(asked, [], 'nothing pending, nothing asked');
    assert.equal($('[data-orchestration]'), null, 'the editor closed');

    // Picked, not saved: closing warns, and answering no keeps the editor.
    await open();
    await click($('[data-orchestration-all]'));
    await click(closeButton());
    assert.deepEqual(asked, ['Discard unsaved changes?']);
    assert.ok($('[data-orchestration]'), 'declining keeps the editor open and the selection');
    assert.equal(state(), 'unsaved');

    // The pick is part of the draft: leaving the tab and coming back keeps it.
    await click(tabNamed(/identity/i));
    assert.equal($('[data-orchestration]'), null, 'the Orchestration tab unmounted');
    await click(tabNamed(/orchestration/i));
    assert.equal(state(), 'unsaved', 'the pick came back with the tab');
    assert.ok($('[data-orchestration-everyone]'));

    // Save writes it with the rest of the agent, after the agent itself.
    await click(saveButton());
    await waitUntil(React.act, () => state() === 'explicit', 'list saved');
    assert.deepEqual(orchestrationWrites().map((w) => w.body), [{ orchestrates: '*' }]);
    const order = writes.map((w) => `${w.method} ${w.url}`);
    assert.ok(order.indexOf('POST /api/ui/agents') < order.indexOf('PUT /api/ui/agents/Zeus/orchestrates'), 'the agent is stored before its list');
    await click(closeButton());
    assert.equal(asked.length, 1, 'nothing pending after Save');
    assert.equal($('[data-orchestration]'), null, 'the editor closed');

    // A Save that leaves the list alone does not write it.
    await open();
    await click(saveButton());
    await waitUntil(React.act, () => writes.filter((w) => w.method === 'POST').length === 2, 'second save');
    assert.equal(orchestrationWrites().length, 1, 'an untouched list is not rewritten');

    // Refused: the pick stays pending, and the tab says why.
    refuse = true;
    await click($('[data-orchestration-none]'));
    await click(saveButton());
    await waitUntil(React.act, () => $('[data-orchestration-error]') !== null, 'refusal shown');
    assert.match($('[data-orchestration-error]')!.textContent!, /The daemon refused the change: not allowed here/);
    assert.equal(state(), 'unsaved');
    await click(closeButton());
    assert.equal(asked.length, 2, 'a refused list still warns on close');
  } finally {
    await React.act(async () => { closeAgentEditor(); root.unmount(); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    setLocale(previousLocale);
    answerConfirmsForTests(null);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
