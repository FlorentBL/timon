/**
 * The product's task form (`task-form.tsx`) in its host, mounted in jsdom
 * against a stubbed daemon: the tabs and the keyboard, the focus held and
 * given back, the Markdown preview through the sanitiser, the files dropped
 * before the task exists and those of an edited task, and clearing a date.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { waitUntil } from '../../lib/test-wait';
import type { BackendCatalog } from '@/lib/backends';
import type { Dictionary } from '@/lib/i18n';
import type { TaskFormSource } from './task-form-model';
import type { TaskAttachment } from '@/lib/task-attachments';

// Compiled components resolve `sonner`'s CommonJS build under `tsx`; patching
// that instance lets us observe the toasts `BlockedReasonField` fires.
const { toast } = createRequire(import.meta.url)('sonner') as typeof import('sonner');

const CATALOG: BackendCatalog = {
  defaultBackend: 'claude',
  backends: [{
    id: 'claude', label: 'Claude', vendor: 'Anthropic', brand: 'anthropic', defaultModel: 'opus',
    models: [{ slug: 'opus', label: 'Opus', presetRank: 1 }, { slug: 'haiku', label: 'Haiku', presetRank: 2 }],
  }],
};

const AGENTS = [
  { name: 'timon.coder', project: 'timon', role: 'coder', backend: 'claude', model: 'opus' },
  { name: 'timon.reviewer', project: 'timon', role: 'reviewer', backend: 'claude', model: 'haiku' },
  // An agent of no project: a task on it runs in none.
  { name: 'solo.coder', project: null, role: 'coder', backend: 'claude', model: 'opus' },
];

const STORED: TaskAttachment = {
  id: '0b8c3d6e-1f2a-4b5c-8d9e-0f1a2b3c4d5e', task_id: 'root', name: 'mockup.png', size: 2048, mime: 'image/png', kind: 'image', created_at: 1,
};

type Call = { method: string; url: string; body: Record<string, unknown> | null };

/** The daemon's own English text, which must never reach the screen. */
const DAEMON_TEXT = 'EIO: write failed at /var/lib/store';

/** The app's global stream, held by `sse-stream.ts`: `emit` delivers a named frame. */
class FakeEventSource {
  static CLOSED = 2;
  static current: FakeEventSource | null = null;
  readyState = 1;
  private listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  constructor() { FakeEventSource.current = this; }
  addEventListener(type: string, fn: (event: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (event: MessageEvent) => void) { this.listeners.get(type)?.delete(fn); }
  close() { this.readyState = FakeEventSource.CLOSED; }
  emit(type: string, body: object) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(body) } as MessageEvent);
  }
}

async function mount(opts: {
  task?: TaskFormSource | null;
  attachments?: TaskAttachment[];
  refuse?: boolean;
  /** What `GET /api/ui/tasks/:id` answers, read again on a permission event. */
  reread?: () => Partial<TaskFormSource>;
  catalog?: BackendCatalog;
  locale?: string;
} = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<button id="opener">open</button><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLFormElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLAnchorElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event',
    'SubmitEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'DocumentFragment'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  const resizeCallbacks = new Set<ResizeObserverCallback>();
  install('ResizeObserver', class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe() { resizeCallbacks.add(this.cb); }
    unobserve() {}
    disconnect() { resizeCallbacks.delete(this.cb); }
  });
  install('EventSource', FakeEventSource);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom lays nothing out: every element counts as visible to the focus trap.
  dom.window.HTMLElement.prototype.getClientRects = function () { return [{}] as unknown as DOMRectList; };
  const calls: Call[] = [];
  const gets: string[] = [];
  const stored = [...(opts.attachments ?? [])];
  install('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    if (method !== 'GET') calls.push({ method, url, body });
    else gets.push(url);
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    if (url.includes('/api/ui/backends/catalog')) return json(opts.catalog ?? CATALOG);
    if (url.endsWith('/api/ui/prefs/model-favorites')) return json({ favorites: [] });
    if (url === '/api/ui/agents') return json({ agents: AGENTS });
    if (url === '/api/ui/skills') return json({ skills: [{ id: 'tdd' }, { id: 'git-publish' }] });
    if (url === '/api/ui/mcp') return json({ servers: [{ id: 'ext-claude.ai-drive', name: 'claude.ai Drive' }] });
    // As the daemon judges a task on that agent (`taskPipelineAvailability`).
    if (url === '/api/ui/kanban/pipelines?agent=solo.coder') {
      return json({ pipelines: [
        { id: 'full', name: 'Code, review, merge, doc', builtin: true },
        // Its code step names an agent of acme: the task runs in acme, where it can.
        { id: 'acme-all', name: 'Acme all', builtin: false },
        // Only its review names one: with no project, it has none to run in.
        { id: 'acme-review', name: 'Acme review', builtin: false,
          unavailable: { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'acme.tester' } },
      ] });
    }
    if (url === '/api/ui/kanban/pipelines?agent=timon.coder') {
      return json({ pipelines: [
        { id: 'full', name: 'Code, review, merge, doc', builtin: true },
        { id: 'ui-flow', name: 'UI change', builtin: false },
        { id: 'globex-flow', name: 'Globex flow', builtin: false,
          unavailable: { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'globex.tester' } },
      ] });
    }
    if (url === '/api/ui/kanban/pipelines') {
      return json({ pipelines: [
        { id: 'full', name: 'Code, review, merge, doc', builtin: true },
        { id: 'ui-flow', name: 'UI change', builtin: false },
      ] });
    }
    if (/\/attachments$/.test(url) && method === 'GET') return json({ attachments: stored });
    if (opts.refuse && /\/attachments(\/[^/]+)?$/.test(url) && method !== 'GET') {
      return json({ error: DAEMON_TEXT, code: 'attachment_failed' }, 500);
    }
    if (/\/attachments$/.test(url) && method === 'POST') {
      const taskId = /\/api\/ui\/tasks\/([^/]+)\//.exec(url)![1]!;
      return json({ attachment: { ...STORED, id: `a-${calls.length}`, task_id: taskId, name: String(body?.name) } }, 201);
    }
    if (/\/attachments\/[^/]+$/.test(url) && method === 'DELETE') return json({ ok: true });
    if (url === '/api/ui/tasks' && method === 'POST') return json({ task: { id: 'new-task' } }, 201);
    if (url.startsWith('/api/ui/tasks/') && method === 'PUT') return json({ task: {} });
    if (opts.reread && opts.task && url === `/api/ui/tasks/${opts.task.id}`) return json({ task: { ...opts.task, ...opts.reread() } });
    if (url === '/api/ui/tasks' || url === '/api/ui/tasks?view=deps') {
      return json({ tasks: [{ id: 'dep-1', title: 'Write the routes', status: 'PENDING' }, { id: 'old', title: 'Old', status: 'DONE' }] });
    }
    return json({ error: 'not found' }, 404);
  });
  install('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: () => {} }));

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale, loadLocale, setLocaleLoader } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  if (opts.locale) {
    setLocaleLoader(async (info) => JSON.parse(await readFile(join(process.cwd(), 'public', 'locales', `${info.tag}.json`), 'utf8')) as Dictionary);
    await loadLocale(opts.locale);
  } else {
    setLocale('en');
  }
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const { invalidateBackendCatalog } = await import('@/lib/backends');
  invalidateBackendCatalog();
  const { TaskFormModal } = await import('../task-form-modal');

  const opener = document.getElementById('opener') as HTMLButtonElement;
  opener.focus();
  let closed = 0;
  let savedCount = 0;
  const root = createRoot(document.getElementById('root')!);
  const show = async (visible: boolean) => {
    await React.act(async () => {
      root.render(visible ? React.createElement(TaskFormModal, {
        task: opts.task ?? null,
        defaultAgent: opts.task ? undefined : 'timon.coder',
        agents: [{ name: 'timon.coder' }, { name: 'timon.reviewer' }, { name: 'solo.coder' }],
        onSaved: () => { savedCount++; },
        onClose: () => { closed++; },
      }) : null);
    });
  };
  await show(true);

  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  const tab = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent?.startsWith(name));
  const click = async (el: Element | null | undefined) => {
    assert.ok(el, 'element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const key = async (target: Element | null, init: KeyboardEventInit) => {
    assert.ok(target, 'key target');
    await React.act(async () => { target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
  };
  const setValue = async (el: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
    assert.ok(el, 'field');
    const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const addFiles = async (files: File[]) => {
    const input = $<HTMLInputElement>('[data-attachment-input]');
    assert.ok(input, 'the file input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    await React.act(async () => { input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
  };
  const title = () => document.getElementById(Array.from(document.querySelectorAll('label')).find((l) => l.textContent === 'Title')!.htmlFor) as HTMLInputElement;
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    await new Promise((r) => setTimeout(r, 0));
    slots.resetSlotsForTests();
    setLocaleLoader(null);
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  const notifyResize = async () => {
    await React.act(async () => {
      for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    });
  };
  return {
    React, dom, calls, gets, opener, $, button, tab, click, key, setValue, addFiles, title, until, show, unmount, notifyResize,
    closed: () => closed, saved: () => savedCount,
  };
}

const TASK: TaskFormSource = {
  id: 'edited-task', title: 'Fix it', agent_name: 'timon.coder', status: 'PENDING', priority: 3, deps: '[]', type: 'code',
  scheduled_at: Date.UTC(2026, 10, 2, 9, 0), effective_backend: 'claude', effective_model: 'opus',
};

test('three tabs, the arrows move between them and each shows its own panel', async () => {
  const m = await mount();
  try {
    const dialog = m.$('[role="dialog"]');
    assert.equal(dialog?.getAttribute('aria-modal'), 'true');
    assert.equal(document.getElementById(dialog!.getAttribute('aria-labelledby')!)?.textContent, 'New task');
    const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((b) => b.textContent);
    assert.deepEqual(tabs, ['General', 'Dependencies', 'Capabilities']);
    assert.equal(m.tab('General')?.getAttribute('aria-selected'), 'true');
    await m.key(m.tab('General')!, { key: 'ArrowRight' });
    assert.equal(m.tab('Dependencies')?.getAttribute('aria-selected'), 'true');
    assert.equal(document.activeElement, m.tab('Dependencies'), 'the focus follows');
    const panel = document.getElementById(m.tab('Dependencies')!.getAttribute('aria-controls')!);
    assert.equal(panel?.hidden, false);
    // The attribute alone loses to a `flex` utility: an inactive panel carries `hidden` as a class too.
    const general = document.getElementById(m.tab('General')!.getAttribute('aria-controls')!);
    assert.equal(general?.hidden, true);
    assert.equal(general?.className, 'hidden');
    await m.key(m.tab('Dependencies')!, { key: 'ArrowLeft' });
    await m.key(m.tab('General')!, { key: 'ArrowLeft' });
    assert.equal(m.tab('Capabilities')?.getAttribute('aria-selected'), 'true', 'the arrows wrap');
    await m.key(m.tab('Capabilities')!, { key: 'Home' });
    assert.equal(m.tab('General')?.getAttribute('aria-selected'), 'true');

    // Checking a dependency counts on its tab; a finished task is not offered.
    await m.click(m.tab('Dependencies'));
    await m.until(() => !!m.$('[data-dep="dep-1"]'), 'the candidates');
    assert.equal(m.$('[data-dep="old"]'), null);
    await m.click(m.$('[data-dep="dep-1"] input'));
    assert.equal(m.tab('Dependencies')?.textContent, 'Dependencies1');
  } finally {
    await m.unmount();
  }
});

test('the dependency list is read once, and a finished task already linked stays offered', async () => {
  const m = await mount({ task: { ...TASK, deps: JSON.stringify(['old']) } });
  const taskReads = () => m.gets.filter((url) => url.split('?')[0] === '/api/ui/tasks');
  try {
    await m.click(m.tab('Dependencies'));
    await m.until(() => !!m.$('[data-dep="dep-1"]') && !!m.$('[data-dep="old"]'), 'both candidates');
    assert.equal(m.$<HTMLInputElement>('[data-dep="old"] input')?.checked, true);
    assert.equal(taskReads().length, 1);
    // The board refreshes behind the form: same agents, a new array each time.
    for (let i = 0; i < 3; i++) await m.show(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(taskReads().length, 1, 'a re-render with the same agents reads nothing again');
    assert.equal(m.gets.filter((url) => url === '/api/ui/agents').length, 1);
  } finally {
    await m.unmount();
  }
});

test('choosing a named connector sends its server id to the dispatcher', async () => {
  const m = await mount();
  try {
    await m.setValue(m.title(), 'Check documents');
    await m.click(m.tab('Capabilities'));
    await m.click(m.button('claude.ai Drive'));
    await m.click(m.button('Create task'));
    await m.until(() => m.saved() === 1, 'the task to be created');
    assert.deepEqual(m.calls[0]?.body?.extra_mcp_servers, ['ext-claude.ai-drive']);
  } finally {
    await m.unmount();
  }
});

test('an existing connector is selected by id and can be removed by name', async () => {
  const m = await mount({ task: { ...TASK, extra_mcp_servers: '["ext-claude.ai-drive","unlisted"]' } });
  try {
    await m.click(m.tab('Capabilities'));
    const drive = m.button('claude.ai Drive');
    assert.equal(drive?.getAttribute('aria-pressed'), 'true');
    await m.click(drive);
    await m.click(m.button('Save'));
    await m.until(() => m.saved() === 1, 'the task to be saved');
    assert.deepEqual(m.calls[0]?.body?.extra_mcp_servers, ['unlisted']);
  } finally {
    await m.unmount();
  }
});

test('a saved display name is not silently converted into a connector grant', async () => {
  const m = await mount({ task: { ...TASK, extra_mcp_servers: '["claude.ai Drive"]' } });
  try {
    await m.click(m.tab('Capabilities'));
    assert.equal(m.button('claude.ai Drive')?.getAttribute('aria-pressed'), 'true');
    assert.equal(m.button('ext-claude.ai-drive')?.getAttribute('aria-pressed'), 'false');
    await m.click(m.button('Save'));
    await m.until(() => m.saved() === 1, 'the task to be saved');
    assert.deepEqual(m.calls[0]?.body?.extra_mcp_servers, ['claude.ai Drive']);
  } finally {
    await m.unmount();
  }
});

test('Escape closes the form and the focus goes back to what opened it', async () => {
  const m = await mount();
  try {
    await m.until(() => document.activeElement === m.title(), 'the title focused on open');
    await m.key(m.title(), { key: 'Escape' });
    assert.equal(m.closed(), 1);
    await m.show(false);
    assert.equal(document.activeElement, m.opener);
  } finally {
    await m.unmount();
  }
});

test('Tab stays inside the form', async () => {
  const m = await mount();
  try {
    const save = m.button('Create task')!;
    save.focus();
    await m.key(save, { key: 'Tab' });
    assert.equal(document.activeElement?.getAttribute('aria-label'), 'Close', 'from the last control to the first');
    await m.key(document.activeElement, { key: 'Tab', shiftKey: true });
    assert.equal(document.activeElement, save, 'and back');
  } finally {
    await m.unmount();
  }
});

test('no title, nothing is sent and the field says why', async () => {
  const m = await mount();
  try {
    await m.click(m.button('Create task'));
    assert.equal(m.calls.length, 0);
    assert.equal(m.title().getAttribute('aria-invalid'), 'true');
    assert.ok(document.body.textContent?.includes('Give the task a title.'));
  } finally {
    await m.unmount();
  }
});

test('the description previews its Markdown through the sanitiser', async () => {
  const m = await mount();
  try {
    const area = m.$<HTMLTextAreaElement>('textarea');
    await m.setValue(area, '**bold** <img src=x onerror="alert(1)"> <script>alert(2)</script>');
    const toggle = (label: string) => m.$(`button[aria-label="${label}"]`);
    assert.equal(toggle('Write')?.getAttribute('aria-pressed'), 'true', 'an empty description opens ready to write');
    await m.click(toggle('Preview'));
    const preview = m.$('[data-task-description-preview]');
    assert.ok(preview?.querySelector('strong'), 'Markdown is rendered');
    assert.ok(!preview?.querySelector('script'));
    assert.ok(!preview?.querySelector('[onerror]'), 'no handler survives');
    await m.click(toggle('Write'));
    assert.match(m.$<HTMLTextAreaElement>('textarea')?.value ?? '', /\*\*bold\*\*/, 'the source is kept');
  } finally {
    await m.unmount();
  }
});

test('a file dropped before the task exists is sent once it is created; a refused type never leaves', async () => {
  const m = await mount();
  try {
    await m.setValue(m.title(), 'New thing');
    await m.addFiles([new File([new Uint8Array([1, 2])], 'mockup.png', { type: 'image/png' }), new File(['<svg/>'], 'logo.svg')]);
    assert.ok(m.$('[data-attachment-drop] [data-attachment="mockup.png"]'), 'queued, inside the drop zone');
    assert.ok(document.body.textContent?.includes('Sent when the task is created'));
    assert.match(m.$('[role="alert"]')?.textContent ?? '', /logo\.svg: this type of file is not accepted/);
    assert.equal(m.tab('General')?.textContent, 'General1', 'the tab counts the file');
    await m.click(m.button('Create task'));
    await m.until(() => m.closed() === 1, 'the form to close');
    assert.deepEqual(m.calls.map((c) => `${c.method} ${c.url}`), ['POST /api/ui/tasks', 'POST /api/ui/tasks/new-task/attachments']);
    assert.equal(m.calls[0]?.body?.agent_name, 'timon.coder');
    assert.equal(m.calls[0]?.body?.pipeline, undefined, 'a chore has no pipeline');
    assert.equal(m.calls[1]?.body?.name, 'mockup.png');
    assert.equal(m.saved(), 1);
  } finally {
    await m.unmount();
  }
});

test('an edited task lists its files, sends a new one at once and removes one', async () => {
  const m = await mount({ task: TASK, attachments: [STORED] });
  try {
    await m.until(() => !!m.$('[data-attachment="mockup.png"]'), 'the stored file');
    assert.equal(m.$('[data-attachment="mockup.png"] img')?.getAttribute('src'), `/api/ui/tasks/root/attachments/${STORED.id}`);
    assert.ok(document.body.textContent?.includes('From an earlier iteration'), 'owned by the root of the chain');
    // A click on the thumbnail shows it large; Escape closes that, not the form.
    await m.click(m.$('[data-attachment="mockup.png"] button'));
    const enlarged = m.$('[aria-label="mockup.png, enlarged"]');
    assert.ok(enlarged);
    await m.key(document.activeElement, { key: 'Escape' });
    assert.equal(m.$('[aria-label="mockup.png, enlarged"]'), null);
    assert.equal(m.closed(), 0);

    await m.addFiles([new File(['# notes'], 'notes.md', { type: 'text/markdown' })]);
    await m.until(() => m.calls.some((c) => c.url === '/api/ui/tasks/edited-task/attachments'), 'the upload');
    await m.until(() => !document.body.textContent?.includes('Sending…'), 'the upload to end');
    await m.click(m.$('[aria-label="Remove mockup.png"]'));
    await m.until(() => !m.$('[data-attachment="mockup.png"]'), 'the removal');
    assert.ok(m.calls.some((c) => c.method === 'DELETE' && c.url === `/api/ui/tasks/root/attachments/${STORED.id}`));
  } finally {
    await m.unmount();
  }
});

test('a refused upload or removal is told in the interface\'s words, never the daemon\'s', async () => {
  const m = await mount({ task: TASK, attachments: [STORED], refuse: true });
  try {
    await m.until(() => !!m.$('[data-attachment="mockup.png"]'), 'the stored file');
    await m.addFiles([new File(['# notes'], 'notes.md', { type: 'text/markdown' })]);
    await m.until(() => /notes\.md: could not be sent\./.test(m.$('[role="alert"]')?.textContent ?? ''), 'the upload refusal');
    assert.equal(m.$('[data-attachment="notes.md"]'), null, 'the refused file left the list');
    await m.click(m.$('[aria-label="Remove mockup.png"]'));
    await m.until(() => /Could not remove mockup\.png\./.test(m.$('[role="alert"]')?.textContent ?? ''), 'the removal refusal');
    assert.ok(m.$('[data-attachment="mockup.png"]'), 'the refused removal keeps the file');
    assert.ok(!document.body.textContent?.includes(DAEMON_TEXT), 'the daemon text stays off screen');
  } finally {
    await m.unmount();
  }
});

test('clearing the date of an edited task asks the daemon to clear it', async () => {
  const m = await mount({ task: TASK });
  try {
    // The start date sits in the right column, beside every tab.
    const aside = m.$('aside');
    assert.ok(aside?.querySelector('[data-date-time-picker]'), 'the schedule block, drawn by the product');
    assert.ok(aside?.querySelector('[data-model-chip]'), 'the model picker');
    assert.equal(aside?.querySelectorAll('[data-model-chip]').length, 2, 'the fallback has its own unified picker');
    assert.ok(!aside?.querySelector('select'), 'no native select left on the right');
    const typeSelect = aside?.querySelector<HTMLButtonElement>('button[aria-label^="Type:"]');
    assert.ok(typeSelect?.querySelector('svg'), 'the type shows its icon');
    await m.click(typeSelect);
    await m.until(() => !!m.$('[data-choice="merge"]'), 'the type list');
    await m.click(m.$('[data-choice="merge"]'));
    assert.match(aside?.querySelector('button[aria-label^="Type:"]')?.getAttribute('aria-label') ?? '', /merge/, 'a pick changes the type');
    assert.ok(aside?.querySelector('button[aria-label^="Permission:"]'), 'the permission sits with the models');
    assert.equal(m.$('[role="tabpanel"] [aria-pressed][aria-label="Type"]'), null);
    await m.click(m.$('button[aria-label="Clear the date"]'));
    await m.click(m.button('Save'));
    await m.until(() => m.calls.some((c) => c.method === 'PUT'), 'the save');
    const put = m.calls.find((c) => c.method === 'PUT')!;
    assert.equal(put.url, '/api/ui/tasks/edited-task');
    assert.equal(put.body?.scheduled_at, null);
    assert.equal(put.body?.clear_scheduled_at, true);
    assert.equal('pipeline' in (put.body ?? {}), false, 'an edition never sends a pipeline');
  } finally {
    await m.unmount();
  }
});

test('the agent picker lists every agent with its role and searches them; the model chip names what "inherit" runs on', async () => {
  const m = await mount({ task: TASK });
  try {
    assert.equal(m.tab('Execution'), undefined, 'no Execution tab: its controls sit in the right column');
    await m.until(() => /timon\.coder/.test(m.$('[data-agent-picker]')?.textContent ?? ''), 'the picker to name the agent');
    await m.click(m.$('[data-agent-picker]'));
    await m.until(() => !!m.$('[data-agent-card="timon.reviewer"]'), 'the agent list');
    assert.equal(m.$('[data-agent-card="timon.coder"]')?.getAttribute('aria-selected'), 'true');
    assert.match(m.$('[data-agent-card="timon.reviewer"]')?.textContent ?? '', /reviewer/);
    await m.setValue(m.$<HTMLInputElement>('[data-agent-search]'), 'review');
    assert.ok(!m.$('[data-agent-card="timon.coder"]'), 'the search filters the list');
    await m.until(() => m.$('[data-model-chip]')?.textContent === 'Opus (inherited)', 'the inherited model');
    // Given to another agent, the task inherits that agent's model.
    await m.click(m.$('[data-agent-card="timon.reviewer"]'));
    assert.ok(!m.$('[data-agent-card]'), 'a pick closes the list');
    await m.until(() => m.$('[data-model-chip]')?.textContent === 'Haiku (inherited)', 'the new agent\'s model');
    await m.click(m.button('Save'));
    await m.until(() => m.calls.some((c) => c.method === 'PUT'), 'the save');
    assert.equal(m.calls.find((c) => c.method === 'PUT')?.body?.agent_name, 'timon.reviewer');
  } finally {
    await m.unmount();
  }
});

// #1109: the roles hand the task to another agent; the detail says who, and the
// model chip shows that agent's model (the daemon resolves it for the runner).
test('a rerouted task names the agent that will run it under the agent field', async () => {
  const m = await mount({ task: {
    ...TASK, agent_name: 'timon.reviewer', type: 'research', effective_backend: 'claude', effective_model: 'opus',
    run_by: { agent: 'timon.coder', source: 'role', reason: 'other_role', planned: true },
  } });
  try {
    await m.until(() => !!m.$('[data-task-runner="timon.coder"]'), 'the runner line');
    const line = m.$('[data-task-runner="timon.coder"]')!;
    assert.equal(line.textContent, 'Will be run by timon.coder');
    assert.match(line.getAttribute('title') ?? '', /Assigned to timon\.reviewer, will be run by timon\.coder/);
    await m.until(() => m.$('[data-model-chip]')?.textContent === 'Opus (inherited)', 'the runner\'s model');
    // Given to another agent by hand, the line no longer applies.
    await m.click(m.$('[data-agent-picker]'));
    await m.until(() => !!m.$('[data-agent-card="timon.coder"]'), 'the agent list');
    await m.click(m.$('[data-agent-card="timon.coder"]'));
    assert.equal(m.$('[data-task-runner]'), null);
  } finally {
    await m.unmount();
  }
});

test('a running task says what its mission waits on, and the line follows the card events', async () => {
  const since = Date.now() - 3 * 60_000;
  let pending: TaskFormSource['pending_permission'] = {
    kind: 'permission', tool_name: 'Bash', since, expires_at: Date.now() + 7.5 * 60_000, remaining_ms: 7 * 60_000, count: 1,
  };
  const m = await mount({
    task: { ...TASK, status: 'IN_PROGRESS', mission_id: 'mission-1', pending_permission: pending },
    reread: () => ({ pending_permission: pending }),
  });
  try {
    await m.until(() => !!m.$('[data-pending-permission="Bash"]'), 'the waiting line');
    const line = m.$('[data-pending-permission="Bash"]')!;
    assert.match(line.textContent ?? '', /^Waiting for a permission \(Bash\) for 3\u00a0min · auto-deny in 7\u00a0min$/);
    assert.equal(line.tagName, 'P', 'one status line, not a block');
    // Another mission's card changes nothing; this one's resolution clears the line.
    pending = null;
    await m.React.act(async () => { FakeEventSource.current?.emit('permission_resolved', { kind: 'permission_resolved', missionId: 'other' }); });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(m.$('[data-pending-permission]'), 'still waiting for its own card');
    await m.React.act(async () => { FakeEventSource.current?.emit('permission_resolved', { kind: 'permission_resolved', missionId: 'mission-1' }); });
    await m.until(() => m.$('[data-pending-permission]') === null, 'the line gone');
  } finally {
    await m.unmount();
  }
});

test('a task that does not run shows no waiting line, whatever it was read with', async () => {
  const m = await mount({ task: { ...TASK, status: 'DONE', mission_id: 'mission-1', pending_permission: {
    kind: 'question', tool_name: 'ask_user', since: Date.now(), expires_at: null, remaining_ms: null, count: 1,
  } } });
  try {
    await m.until(() => !!m.$('[data-task-status]') || !!m.title(), 'the form');
    assert.equal(m.$('[data-pending-permission]'), null);
  } finally {
    await m.unmount();
  }
});

test('an edited task shows when it was created and since when it has its status (#589)', async () => {
  const created = Date.UTC(2026, 11, 18, 7, 40);
  const since = Date.now() - 42 * 60_000;
  const m = await mount({ task: { ...TASK, status: 'IN_PROGRESS', created_at: created, updated_at: Date.now(), status_changed_at: since } });
  try {
    await m.until(() => !!m.$('[data-task-created]'), 'the created row');
    assert.match(m.$('[data-task-created]')?.textContent ?? '', /2026/, 'a date, never "x days ago"');
    const changed = m.$('[data-task-changed]')?.textContent ?? '';
    assert.match(changed, /20\d\d/, 'the date the status changed, never "x days ago"');
    assert.doesNotMatch(changed, /42m/, 'the duration is not on the date line');
    assert.match(m.$('[data-task-duration]')?.textContent ?? '', /^42m$/, 'the duration on its own row');
    const labels = Array.from(m.$('[data-task-duration]')?.closest('dl')?.querySelectorAll('dt') ?? []).map((dt) => dt.textContent ?? '');
    assert.deepEqual(labels.filter((l) => /^(Created|Status change|Time in status)$/.test(l)), ['Created', 'Status change', 'Time in status'], 'in this order, one under the other');
  } finally {
    await m.unmount();
  }
});

test('a task that carries no times shows no created or in-state row', async () => {
  const m = await mount({ task: { ...TASK } });
  try {
    await m.until(() => !!m.$('[data-task-status]') || !!m.title(), 'the form');
    assert.equal(m.$('[data-task-created]'), null);
    assert.equal(m.$('[data-task-changed]'), null);
    assert.equal(m.$('[data-task-duration]'), null);
  } finally {
    await m.unmount();
  }
});

test('an edited task can inherit its fallback and permission again from the popup', async () => {
  const m = await mount({ task: {
    ...TASK, fallback_backend_override: 'claude', fallback_model_override: 'haiku', permission_mode_override: 'plan',
  } });
  try {
    await m.until(() => document.querySelectorAll('[data-model-chip]')[1]?.textContent === 'Haiku', 'the stored fallback');
    assert.ok(!document.body.textContent?.includes('not removed'), 'no obsolete removal warning');
    await m.click(document.querySelectorAll('[data-model-chip]')[1]);
    const inherit = () => Array.from(document.querySelectorAll('[data-picker-row]'))
      .find((row) => row.textContent?.includes('Series or global setting'));
    await m.until(() => !!inherit(), 'the inherited fallback option even with a stored fallback');
    await m.click(inherit());
    assert.equal(document.querySelectorAll('[data-model-chip]')[1]?.textContent, 'Series or global setting');
    await m.click(m.$('button[aria-label^="Permission:"]'));
    await m.until(() => !!m.$('[data-choice="default"]'), 'the inherited permission option');
    assert.equal(m.$('[data-choice="default"]')?.textContent, 'Project role or agent');
    await m.click(m.$('[data-choice="default"]'));
    await m.click(m.button('Save'));
    await m.until(() => m.calls.some((c) => c.method === 'PUT'), 'the reset request');
    const body = m.calls.find((c) => c.method === 'PUT')!.body!;
    assert.equal(body.clear_fallback, true);
    assert.equal(body.fallback_backend_override, null);
    assert.equal(body.fallback_model_override, null);
    assert.equal(body.clear_permission_mode, true);
    assert.equal(body.permission_mode_override, null);
  } finally { await m.unmount(); }
});

test('the permission choices follow the task\'s backend: Auto only where its CLI has a judge', async () => {
  // A backend with no judge of its own does not list auto.
  const catalog: BackendCatalog = {
    ...CATALOG,
    backends: [...CATALOG.backends, {
      id: 'pi', label: 'Pi', defaultModel: 'pi-1', models: [{ slug: 'pi-1', label: 'Pi 1' }],
      supportedPermissionModes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'],
    }],
  };
  const choices = () => Array.from(document.querySelectorAll('[data-choice]')).map((c) => c.getAttribute('data-choice'));
  const permission = () => m.$('button[aria-label^="Permission:"]');
  let m = await mount({ task: { ...TASK, permission_mode_override: 'auto' }, catalog });
  try {
    await m.until(() => /\bAuto\b/.test(permission()?.getAttribute('aria-label') ?? ''), 'the stored auto on claude');
    await m.click(permission());
    await m.until(() => choices().length > 0, 'the permission list');
    assert.deepEqual(choices(), ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions']);
    assert.match(m.$('[data-choice="auto"] [data-choice-hint]')?.textContent ?? '', /judge decides each action/);
  } finally { await m.unmount(); }

  m = await mount({ task: { ...TASK, backend_override: 'pi', model_override: 'pi-1', permission_mode_override: 'auto' }, catalog });
  try {
    // The stored auto shows the mode it runs in there, not an unknown value.
    await m.until(() => /Accept edits/.test(permission()?.getAttribute('aria-label') ?? ''), 'auto shown as what it runs in');
    await m.click(permission());
    await m.until(() => choices().length > 0, 'the permission list');
    assert.deepEqual(choices(), ['default', 'acceptEdits', 'plan', 'bypassPermissions']);
  } finally { await m.unmount(); }
});

test('unchecking a stored never-fallback restores inheritance', async () => {
  const m = await mount({ task: { ...TASK, fallback_backend_override: 'none' } });
  try {
    const checkbox = m.$<HTMLInputElement>('aside input[type="checkbox"]');
    assert.equal(checkbox?.checked, true);
    await m.click(checkbox);
    await m.click(m.button('Save'));
    await m.until(() => m.calls.some((c) => c.method === 'PUT'), 'the reset request');
    assert.equal(m.calls.find((c) => c.method === 'PUT')!.body!.clear_fallback, true);
    assert.equal(m.calls.find((c) => c.method === 'PUT')!.body!.fallback_backend_override, null);
  } finally { await m.unmount(); }
});

test('saving stored overrides without changing them sends no reset sentinel', async () => {
  const m = await mount({ task: {
    ...TASK, fallback_backend_override: 'claude', fallback_model_override: 'haiku', permission_mode_override: 'plan',
  } });
  try {
    await m.click(m.button('Save'));
    await m.until(() => m.calls.some((c) => c.method === 'PUT'), 'the save');
    const body = m.calls.find((c) => c.method === 'PUT')!.body!;
    assert.equal(body.fallback_backend_override, 'claude');
    assert.equal(body.fallback_model_override, 'haiku');
    assert.equal(body.permission_mode_override, 'plan');
    assert.equal('clear_fallback' in body, false);
    assert.equal('clear_permission_mode' in body, false);
  } finally { await m.unmount(); }
});

test('the popup lays its zones out on DetailShell: header, body, attachments, rail and footer', async () => {
  const m = await mount({ task: TASK, attachments: [STORED] });
  try {
    const shell = m.$('form > [data-detail-shell]');
    assert.ok(shell, 'the shell sits inside the form, so the footer still submits it');
    assert.match(m.$('[data-detail-shell-header]')?.textContent ?? '', /edited-t/, 'the header names the task');
    assert.ok(m.$('[data-detail-shell-header] [aria-label="Close"]'), 'and closes it');
    assert.ok(m.$('[data-detail-shell-body] [role="tablist"]'), 'the tabs in the body');
    assert.ok(m.$('[data-detail-shell-body] [role="tabpanel"]'), 'their panels too');
    assert.equal(m.$('[role="tabpanel"] [data-attachment-drop]'), null, 'the files left the General tab');
    await m.until(() => !!m.$('[data-detail-shell-attachments] [data-attachment-drop] [data-attachment="mockup.png"]'), 'the stored file in its own zone');
    assert.equal(m.$('[data-detail-shell-attachments]')?.getAttribute('aria-label'), 'Attachments');
    // Another tab keeps the files in view.
    await m.click(m.tab('Dependencies'));
    assert.ok(m.$('[data-detail-shell-attachments] [data-attachment="mockup.png"]'));

    const rail = m.$('aside[data-detail-shell-rail]');
    assert.equal(rail?.getAttribute('aria-label'), 'Summary');
    assert.ok(rail?.className.includes('timon-island'), 'the rail is one island');
    assert.equal(rail?.querySelectorAll('.timon-island').length, 0, 'with no island nested in it');
    assert.ok(rail?.querySelector('[data-agent-picker]') && rail.querySelector('[data-date-time-picker]') && rail.querySelector('[data-model-chip]'));

    const footer = m.$('[data-detail-shell-footer]');
    const buttons = Array.from(footer?.querySelectorAll('button') ?? []).map((b) => b.textContent?.trim());
    assert.deepEqual(buttons, ['Cancel', 'Save']);
    assert.equal(footer?.querySelector('button[type="submit"]')?.closest('form'), m.$('form'));
  } finally {
    await m.unmount();
  }
});

test('a new code task offers the account\'s pipelines after the built-ins, full by default, and sends the one picked', async () => {
  const m = await mount();
  try {
    await m.setValue(m.title(), 'Restyle the filters');
    await m.click(m.$('button[aria-label^="Type:"]'));
    await m.until(() => !!m.$('[data-choice="code"]'), 'the type choices');
    await m.click(m.$('[data-choice="code"]'));
    const trigger = () => m.$('button[aria-label^="Pipeline:"]');
    await m.until(() => !!trigger(), 'the pipeline field of a code task');
    assert.match(trigger()?.textContent ?? '', /Full: code → review → merge/);
    await m.click(trigger());
    await m.until(() => !!m.$('[data-choice="ui-flow"]'), 'the account\'s pipeline in the list');
    const values = Array.from(document.querySelectorAll('[data-choice]')).map((el) => el.getAttribute('data-choice'));
    // Read again for the agent's project: one that cannot run there is listed too, disabled.
    assert.deepEqual(values, ['full', 'code-self', 'code-group', 'globex-flow', 'ui-flow']);
    assert.equal(m.$('[data-choice="ui-flow"]')?.textContent, 'UI change');
    await m.click(m.$('[data-choice="ui-flow"]'));
    await m.click(m.button('Create task'));
    await m.until(() => m.calls.some((c) => c.method === 'POST'), 'the creation request');
    assert.equal(m.calls.find((c) => c.method === 'POST')!.body!.pipeline, 'ui-flow');
  } finally { await m.unmount(); }
});

test('a pipeline that cannot run in the project of the agent is listed disabled, with why', async () => {
  const m = await mount();
  try {
    await m.click(m.$('button[aria-label^="Type:"]'));
    await m.until(() => !!m.$('[data-choice="code"]'), 'the type choices');
    await m.click(m.$('[data-choice="code"]'));
    const trigger = () => m.$('button[aria-label^="Pipeline:"]');
    await m.until(() => !!trigger(), 'the pipeline field of a code task');
    await m.click(trigger());
    await m.until(() => !!m.$('[data-choice="globex-flow"]'), 'the list read for the project');
    assert.ok(m.gets.includes('/api/ui/kanban/pipelines?agent=timon.coder'), 'asked for the agent of the project');
    const row = m.$('[data-choice="globex-flow"]') as HTMLButtonElement;
    assert.equal(row.disabled, true);
    assert.equal(row.querySelector('[data-choice-reason]')?.textContent,
      'Not available in this project: globex.tester, who runs the review step, is not in this project');
    assert.equal((m.$('[data-choice="ui-flow"]') as HTMLButtonElement).disabled, false);
  } finally { await m.unmount(); }
});

test('a task on an agent of no project is judged too: a named code agent\'s pipeline offered, a named reviewer\'s disabled', async () => {
  const m = await mount();
  try {
    await m.click(m.$('button[aria-label^="Type:"]'));
    await m.until(() => !!m.$('[data-choice="code"]'), 'the type choices');
    await m.click(m.$('[data-choice="code"]'));
    await m.until(() => /timon\.coder/.test(m.$('[data-agent-picker]')?.textContent ?? ''), 'the picker to name the agent');
    await m.click(m.$('[data-agent-picker]'));
    await m.until(() => !!m.$('[data-agent-card="solo.coder"]'), 'the agent list');
    await m.click(m.$('[data-agent-card="solo.coder"]'));
    const trigger = () => m.$('button[aria-label^="Pipeline:"]');
    await m.until(() => !!trigger(), 'the pipeline field of a code task');
    await m.click(trigger());
    await m.until(() => !!m.$('[data-choice="acme-review"]'), 'the list read for the agent');
    assert.ok(m.gets.includes('/api/ui/kanban/pipelines?agent=solo.coder'), 'asked for the agent, project or none');
    const refused = m.$('[data-choice="acme-review"]') as HTMLButtonElement;
    assert.equal(refused.disabled, true);
    assert.equal(refused.querySelector('[data-choice-reason]')?.textContent,
      'Not available in this project: acme.tester, who runs the review step, is not in this project');
    const inferred = m.$('[data-choice="acme-all"]') as HTMLButtonElement;
    assert.equal(inferred.disabled, false, 'its named code agent decides the project, as on creation');
    await m.click(inferred);
    await m.setValue(m.title(), 'Restyle the filters');
    await m.click(m.button('Create task'));
    await m.until(() => m.calls.some((c) => c.method === 'POST'), 'the creation request');
    const sent = m.calls.find((c) => c.method === 'POST')!.body!;
    assert.equal(sent.pipeline, 'acme-all');
    assert.equal(sent.agent_name, 'solo.coder');
  } finally { await m.unmount(); }
});

test('a non-blocked task renders no blocked-reason block, neither on creation nor on edition', async () => {
  let m = await mount({ task: TASK });
  try {
    assert.equal(m.$('[data-task-blocked-reason]'), null);
    assert.equal(m.$('[data-copy-blocked-reason]'), null);
    assert.equal(m.$('[data-blocked-reason-toggle]'), null);
    assert.equal(m.$('[data-task-interrupted]'), null);
  } finally { await m.unmount(); }

  m = await mount();
  try {
    assert.equal(m.$('[data-task-blocked-reason]'), null);
  } finally { await m.unmount(); }
});

test('a short blocked reason renders selectable text without a toggle and copies with toast feedback', async () => {
  const reason = 'Step 1 failed\nStep 2 refused by policy';
  const m = await mount({ task: { ...TASK, status: 'BLOCKED', blocked_reason: reason } });
  const origSuccess = toast.success;
  const origError = toast.error;
  const successes: string[] = [];
  const errors: string[] = [];
  const copied: string[] = [];
  toast.success = ((msg: unknown) => { successes.push(String(msg)); return ''; }) as typeof toast.success;
  toast.error = ((msg: unknown) => { errors.push(String(msg)); return ''; }) as typeof toast.error;
  try {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
    const para = m.$('[data-task-blocked-reason]');
    assert.ok(para, 'the blocked reason block is shown');
    assert.equal(para.textContent, reason);
    assert.ok(para.className.includes('whitespace-pre-wrap'), 'preserves line breaks');
    assert.ok(para.className.includes('select-text'), 'allows text selection inside the dialog');
    assert.ok(para.className.includes('line-clamp-5'), 'clamped by default');
    assert.equal(m.$('[data-blocked-reason-toggle]'), null, 'no Show more toggle on a 2-line reason');

    const copyBtn = m.$<HTMLButtonElement>('[data-copy-blocked-reason]');
    assert.ok(copyBtn);
    assert.equal(copyBtn.getAttribute('aria-label'), 'Copy blocked reason');
    await m.click(copyBtn);
    assert.deepEqual(copied, [reason]);
    assert.deepEqual(successes, ['Copied to clipboard']);
    assert.deepEqual(errors, []);
    assert.equal(m.calls.some((c) => c.method === 'PUT'), false, 'clicking Copy never submits the form');

    // A narrow viewport where layout metrics report scrollHeight > clientHeight reveals Show more even on short text.
    Object.defineProperty(para, 'clientHeight', { configurable: true, value: 96 });
    Object.defineProperty(para, 'scrollHeight', { configurable: true, value: 180 });
    await m.notifyResize();
    assert.ok(m.$('[data-blocked-reason-toggle]'), 'real layout overflow reveals Show more');

    // When both Clipboard API and execCommand refuse, an error toast informs the user.
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('NotAllowedError'); } },
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    await m.click(copyBtn);
    assert.deepEqual(errors, ['Could not copy (clipboard denied by the browser)']);
  } finally {
    toast.success = origSuccess;
    toast.error = origError;
    await m.unmount();
  }
});

test('a long multi-line blocked reason clamps to 5 lines, toggles Show more / Show less, and copies the full text while clamped', async () => {
  const fullReason = Array.from({ length: 8 }, (_, idx) => `Line ${idx + 1}: detailed CLI failure diagnostic`).join('\n');
  const m = await mount({ task: { ...TASK, status: 'BLOCKED', blocked_reason: fullReason } });
  const origSuccess = toast.success;
  const copied: string[] = [];
  toast.success = (() => '') as typeof toast.success;
  try {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
    const para = m.$('[data-task-blocked-reason]')!;
    assert.ok(para.className.includes('line-clamp-5'), 'starts clamped');
    assert.ok(para.className.includes('whitespace-pre-wrap'), 'keeps line breaks while clamped');

    const toggle = m.$<HTMLButtonElement>('[data-blocked-reason-toggle]');
    assert.ok(toggle, 'shows the expand toggle for an 8-line reason');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.textContent?.trim(), 'Show more');

    // Copying while clamped still writes the full untruncated text.
    await m.click(m.$('[data-copy-blocked-reason]'));
    assert.deepEqual(copied, [fullReason]);

    // Expanding lifts the 5-line clamp while keeping whitespace-pre-wrap; collapsing restores it.
    await m.click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(toggle.textContent?.trim(), 'Show less');
    assert.equal(para.className.includes('line-clamp-5'), false);
    assert.ok(para.className.includes('whitespace-pre-wrap'));

    await m.click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.textContent?.trim(), 'Show more');
    assert.ok(para.className.includes('line-clamp-5'));
  } finally {
    toast.success = origSuccess;
    await m.unmount();
  }
});

test('blocked_reason_code and interrupted_reason localize through daemonMessageText and interruptionLabel in English and French', async () => {
  const codedTask: TaskFormSource = {
    ...TASK,
    status: 'BLOCKED',
    blocked_reason: 'raw English fallback that must be replaced by the localized code',
    blocked_reason_code: JSON.stringify({ code: 'merge_sha_missing', params: { guard: 'merge' } }),
    interrupted_reason: 'timeout',
  };
  const origSuccess = toast.success;
  toast.success = (() => '') as typeof toast.success;

  let m = await mount({ task: codedTask, locale: 'en' });
  try {
    const para = m.$('[data-task-blocked-reason]')!;
    assert.match(para.textContent ?? '', /^Merge guard: DONE is rejected without merged_commit_sha/);
    const badge = m.$('[data-task-interrupted="timeout"]');
    assert.ok(badge, 'interrupted_reason badge is rendered alongside the blocked reason');
    assert.match(badge.textContent ?? '', /mission killed: turn silent too long/);
  } finally {
    await m.unmount();
  }

  const copiedFr: string[] = [];
  m = await mount({ task: codedTask, locale: 'fr' });
  try {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { copiedFr.push(text); } },
    });
    const para = m.$('[data-task-blocked-reason]')!;
    // french-ok: verifying French localization of daemonMessageText and taskForm labels
    assert.match(para.textContent ?? '', /^Garde de merge : DONE est refusé sans merged_commit_sha/);
    // french-ok: verifying French localization of taskForm.blockedReason
    assert.ok(document.body.textContent?.includes('Raison du blocage'));
    await m.click(m.$('[data-copy-blocked-reason]'));
    // french-ok: Copy button copies the full localized daemonMessageText output
    assert.match(copiedFr[0] ?? '', /^Garde de merge : DONE est refusé sans merged_commit_sha/);
  } finally {
    toast.success = origSuccess;
    await m.unmount();
  }
});

