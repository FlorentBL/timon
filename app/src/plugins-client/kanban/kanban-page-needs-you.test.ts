/**
 * The board's "Needs you" column: what waits for a person leaves its status
 * column for it, named after the job, with no agent; only whoever may answer
 * gets the button, which opens the step's form; a step of a chain the viewer
 * cannot read is there too; a drop never lands on it; and it is gone when
 * nothing waits. The notification's link opens the form at once.
 * Same harness as `kanban-page-todo-tags.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from '../../lib/test-wait';

const NOW = Date.UTC(2026, 10, 4, 12, 0);
const ME = 'user-olivia';
const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';
const UNREAD = '33333333-3333-4333-8333-333333333333';

const base = { agent_name: 'demo.coder', priority: 3, deps: '[]', created_at: NOW, updated_at: NOW };
const person = (id: string, canAnswer: boolean, job: string) =>
  ({ id, step_id: 'ux', deadline_at: null, can_answer: canAnswer, root_title: job });

const TASKS = [
  { ...base, id: 'task-mine', title: 'ux — Add the inbox', status: 'PENDING', type: 'chore', awaiting_person: person(MINE, true, 'Add the inbox') },
  { ...base, id: 'task-theirs', title: 'ux — Add the agenda', status: 'PENDING', type: 'chore', awaiting_person: person(THEIRS, false, 'Add the agenda') },
  {
    ...base, id: 'task-approve', title: 'Add the filters', status: 'DONE', type: 'code',
    awaiting_approval: {
      id: 'a-1', step_id: 'review', iteration: 1, status: 'pending', requested_at: NOW, owner_user_id: ME, owner_name: 'Olivia',
      can_resolve: true, root_title: 'Add the filters',
    },
  },
  { ...base, id: 'task-queued', title: 'Just queued', status: 'PENDING', type: 'code' },
];

/** A step of a chain whose tasks the viewer cannot read: only the step list names it. */
const UNREAD_STEP = {
  id: UNREAD, task_id: 'task-unread', root_task_id: 'root-unread', step_id: 'check', iteration: 1, status: 'pending', open: true,
  opened_at: NOW, deadline_at: NOW + 3_600_000, closed_at: null, task_title: 'check — Add the export', root_title: 'Add the export',
  assignee_user_id: ME, assignee_name: 'Olivia', instructions: 'Look at the export.', fields: {}, verdict: null,
};

async function mount(tasks: unknown[], steps: unknown[], search = '') {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/kanban', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver',
    'NodeFilter', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent',
    'PointerEvent', 'KeyboardEvent', 'getComputedStyle']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) { super(); }
    close() { this.readyState = Source.CLOSED; }
  }
  install('EventSource', Source);
  const urls: string[] = [];
  install('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith('/api/ui/tasks?')) return Response.json({ tasks, view: 'board', done_total: 1 });
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: ME, name: 'Olivia', email: 'o@example.test', isSuperadmin: false } });
    if (url === '/api/ui/kanban/human-steps') return Response.json({ steps });
    if (url.startsWith('/api/ui/kanban/human-steps/')) return Response.json({ step: UNREAD_STEP });
    return Response.json({ agents: [], projects: [], items: [] });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { resetSlotsForTests } = await import('../../lib/plugin-host/slots');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  resetSlotsForTests();
  const { KanbanClient } = await import('./kanban-page');

  const replaced: string[] = [];
  const router = { bfcacheId: 'test', back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace(url: string) { replaced.push(url); } };
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(React.createElement(AppRouterContext.Provider, { value: router },
      React.createElement(PathnameContext.Provider, { value: '/kanban' },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) },
          React.createElement(KanbanClient)))));
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const click = async (el: Element | null | undefined) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { (el as HTMLElement).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    resetSlotsForTests();
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
  return { until, click, unmount, urls, replaced };
}

const section = (label: string) => document.querySelector(`section[aria-label="${label}"]`);
const titles = (label: string) => Array.from(section(label)?.querySelectorAll('[data-card-title]') ?? []).map((n) => n.textContent);

test('what waits for a person leaves its column for "Needs you", named after the job, with a button only for whoever may answer', async () => {
  const m = await mount(TASKS, [UNREAD_STEP]);
  try {
    await m.until(() => titles('Needs you').length === 4, 'the four waiting cards');
    // The nearest deadline first.
    assert.deepEqual(titles('Needs you'), ['Add the export', 'Add the inbox', 'Add the agenda', 'Add the filters']);
    assert.deepEqual(titles('Pending'), ['Just queued'], 'never twice on screen');
    assert.deepEqual(titles('Done'), []);
    assert.equal(section('Done')?.querySelector('header span:last-child')?.textContent, '0', 'counted once, in the column that shows it');
    const sections = Array.from(document.querySelectorAll('section[aria-label]')).map((s) => s.getAttribute('aria-label'));
    assert.deepEqual(sections, ['Needs you', 'Pending', 'In progress', 'Done', 'Blocked']);

    const column = section('Needs you')!;
    const card = (id: string) => column.querySelector(`[data-task-card="${id}"]`);
    assert.match(card('task-mine')?.textContent ?? '', /Step ux.*Waiting for your answer/);
    assert.match(card('task-theirs')?.textContent ?? '', /Waiting for a person/);
    assert.ok(card('task-mine')?.querySelector('[data-needs-you-answer]'));
    assert.ok(!card('task-theirs')?.querySelector('[data-needs-you-answer]'), 'no button on someone else\'s step');
    assert.ok(card('task-approve')?.querySelector('[data-needs-you-answer]'));
    assert.ok(!column.querySelector('[data-board-card-identity]'), 'no agent: only a person moves it');
    assert.ok(!column.querySelector('[draggable="true"]'), 'nothing is dragged out of it');
    assert.match(column.querySelector('[data-needs-you-step]')?.textContent ?? '', /Step check.*until /);

    assert.ok(!document.querySelector('[data-human-form]'));
    await m.click(card('task-mine')?.querySelector('[data-needs-you-answer]'));
    await m.until(() => !!document.querySelector(`[data-human-step="${MINE}"]`), 'the step form');
    assert.equal(m.urls.some((u) => u === '/api/ui/tasks/task-mine'), false, 'the form opens on its own, not the task');
  } finally {
    await m.unmount();
  }
});

test('the column is there only when something waits', async () => {
  const m = await mount([TASKS[3]], []);
  try {
    await m.until(() => titles('Pending').length === 1, 'the queued task');
    assert.ok(!section('Needs you'));
  } finally {
    await m.unmount();
  }
});

test('the notification\'s link opens the step form at once and leaves the address clean', async () => {
  const m = await mount([], [UNREAD_STEP], `human-step=${UNREAD}&keep=1`);
  try {
    await m.until(() => !!document.querySelector('[data-human-form="answer"]'), 'the form');
    assert.match(document.querySelector('[data-human-instructions]')?.textContent ?? '', /Look at the export\./);
    assert.deepEqual(m.replaced, ['/kanban?keep=1']);
  } finally {
    await m.unmount();
  }
});
