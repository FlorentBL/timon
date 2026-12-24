/**
 * A person's step in the task editor (`human-step-section.tsx`) and the form
 * its output contract makes (`human-step-form-model.ts`): an enum is a choice
 * (the verdict's values say which passes), text a line or a text area, a list
 * one item per line; what the person hands over is sent through the
 * session-only proxy, the daemon's refusals land on their field, and whoever
 * may not answer reads that it waits for a person, with no form.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlOf, formOutput, verdictPasses } from './human-step-form-model';
import type { HumanStepView } from './human-step-api';

const STEP: HumanStepView = {
  id: 'h-1', task_id: 'task-1', root_task_id: 'root-1', step_id: 'sign-off', iteration: 1, status: 'pending', open: true,
  opened_at: 1, deadline_at: null, closed_at: null, task_title: 'sign-off — Add the inbox', root_title: 'Add the inbox',
  assignee_user_id: 'u-1', assignee_name: 'Olivia', instructions: 'Read the change and decide.',
  fields: {
    decision: { type: 'enum', values: ['ok', 'redo'], required: true },
    notes: { type: 'markdown', required: false },
    files: { type: 'file_list', required: false },
    sha: { type: 'git_sha', required: false },
  },
  verdict: { field: 'decision', passes: 'ok' },
};

test('each field type gets its control, and the form hands over typed values', () => {
  assert.deepEqual(
    (['enum', 'markdown', 'text', 'number', 'boolean', 'list', 'file_list', 'link_list', 'url', 'git_sha'] as const)
      .map((type) => controlOf(type === 'enum' ? { type, values: ['a'], required: true } : { type, required: true })),
    ['choice', 'text', 'line', 'number', 'check', 'lines', 'lines', 'lines', 'line', 'line'],
  );
  const fields = {
    ...STEP.fields,
    count: { type: 'number' as const, required: false },
    done: { type: 'boolean' as const, required: false },
  };
  assert.deepEqual(formOutput(fields, {}), { output: { done: false }, missing: ['decision'], invalid: [] });
  assert.deepEqual(
    formOutput(fields, { decision: 'redo', notes: 'Rename it.\n', files: ' a.ts \n\n b.ts', sha: '  ', count: 'x', done: true }),
    { output: { decision: 'redo', notes: 'Rename it.\n', files: ['a.ts', 'b.ts'], done: true }, missing: [], invalid: ['count'] },
  );
  assert.deepEqual([verdictPasses(STEP.verdict, 'decision', 'ok'), verdictPasses(STEP.verdict, 'decision', 'redo'), verdictPasses(STEP.verdict, 'notes', 'ok')],
    [true, false, null]);
});

type Sent = { url: string; method: string; body: unknown };

async function mount(respond: (sent: Sent) => Response) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/kanban', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'DocumentFragment',
    'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'InputEvent', 'getComputedStyle']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const sent: Sent[] = [];
  install('fetch', async (input: string, init?: RequestInit) => {
    const one = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(one);
    return respond(one);
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const { HumanStepSection } = await import('./human-step-section');
  const { HumanStepInbox } = await import('./human-step-inbox');
  const root = createRoot(document.getElementById('root')!);
  let closed = 0;
  let linkClosed = 0;
  const render = async (awaiting: { id: string; step_id: string; deadline_at: number | null; can_answer: boolean }) => {
    await React.act(async () => {
      root.render(React.createElement(HumanStepSection, { awaiting, onClosed: () => { closed += 1; } }));
    });
  };
  /** The board's inbox for `userId`, the address naming `linkedId`. */
  const renderInbox = async (userId: string | null, linkedId: string | null) => {
    await React.act(async () => {
      root.render(React.createElement(HumanStepInbox, {
        userId, linkedId, onLinkClosed: () => { linkClosed += 1; }, onAnswered: () => { closed += 1; },
      }));
    });
  };
  const until = async (check: () => boolean, what: string) => {
    for (let i = 0; i < 100 && !check(); i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    assert.ok(check(), what);
  };
  const click = async (el: Element | null | undefined) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { (el as HTMLElement).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  };
  /** Types into a text control the way React hears it. */
  const type = async (el: Element | null | undefined, value: string) => {
    assert.ok(el, 'the control to type in');
    const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    await new Promise((r) => setTimeout(r, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { render, renderInbox, until, click, type, unmount, sent, closed: () => closed, linkClosed: () => linkClosed, dom };
}

test('the assignee answers through the form: required fields first, the daemon\'s refusal on its field, then the answer is sent', async () => {
  let refuse = true;
  const m = await mount(({ url, method }) => {
    if (url === '/api/ui/kanban/human-steps/h-1' && method === 'GET') return Response.json({ step: STEP });
    if (url === '/api/ui/kanban/human-steps/h-1/close' && method === 'POST') {
      if (refuse) {
        refuse = false;
        return Response.json({ error: 'the form does not meet the step\'s contract', issues: [{ path: ['sha'], message: 'expected a commit sha' }] }, { status: 400 });
      }
      return Response.json({ step: { ...STEP, status: 'done', open: false } });
    }
    return Response.json({}, { status: 404 });
  });
  try {
    await m.render({ id: 'h-1', step_id: 'sign-off', deadline_at: null, can_answer: true });
    await m.until(() => !!document.querySelector('[data-human-form="answer"]'), 'the form');
    assert.equal(document.querySelector('[data-human-instructions]')?.textContent, 'Read the change and decide.');
    const choices = Array.from(document.querySelectorAll('[data-human-choice]')).map((b) => [b.getAttribute('data-human-choice'), b.getAttribute('data-human-passes')]);
    assert.deepEqual(choices, [['ok', 'true'], ['redo', 'false']], 'the verdict says which value passes');
    assert.deepEqual(Array.from(document.querySelectorAll('[data-human-field]')).map((f) => f.getAttribute('data-human-control')),
      ['choice', 'text', 'lines', 'line']);

    // Nothing is sent while a required field is empty.
    await m.click(document.querySelector('[data-human-submit]'));
    assert.equal(m.sent.filter((s) => s.method === 'POST').length, 0);
    assert.match(document.querySelector('[data-human-field="decision"]')?.textContent ?? '', /Required\./);

    await m.click(document.querySelector('[data-human-choice="redo"]'));
    await m.type(document.querySelector('[data-human-field="notes"] textarea'), 'Rename the inbox.');
    await m.type(document.querySelector('[data-human-field="files"] textarea'), 'src/inbox.ts\nsrc/inbox.test.ts');
    await m.type(document.querySelector('[data-human-field="sha"] input'), 'nope');
    await m.click(document.querySelector('[data-human-submit]'));
    await m.until(() => /expected a commit sha/.test(document.querySelector('[data-human-field="sha"]')?.textContent ?? ''), 'the refusal on its field');
    assert.equal(m.closed(), 0);

    await m.type(document.querySelector('[data-human-field="sha"] input'), '');
    await m.click(document.querySelector('[data-human-submit]'));
    await m.until(() => m.closed() === 1, 'the dialog closes once answered');
    const posts = m.sent.filter((s) => s.method === 'POST');
    assert.deepEqual(posts.at(-1)?.body, { output: { decision: 'redo', notes: 'Rename the inbox.', files: ['src/inbox.ts', 'src/inbox.test.ts'] } });
  } finally {
    await m.unmount();
  }
});

test('whoever may not answer reads that it waits for a person, and nothing is fetched', async () => {
  const m = await mount(() => Response.json({}, { status: 404 }));
  try {
    await m.render({ id: 'h-1', step_id: 'sign-off', deadline_at: Date.UTC(2026, 10, 5, 9, 30), can_answer: false });
    const text = document.querySelector('[data-human-step="h-1"]')?.textContent ?? '';
    assert.match(text, /The step sign-off waits for a person/);
    assert.match(text, /If there's no answer by /);
    assert.ok(!document.querySelector('[data-human-form]'));
    assert.deepEqual(m.sent, []);
  } finally {
    await m.unmount();
  }
});

test('a step that no longer waits closes the dialog with the reason', async () => {
  const m = await mount(({ method }) => (method === 'GET'
    ? Response.json({ step: { ...STEP, fields: {}, verdict: null, instructions: '' } })
    : Response.json({ error: 'this step no longer waits' }, { status: 409 })));
  try {
    await m.render({ id: 'h-1', step_id: 'sign-off', deadline_at: null, can_answer: true });
    await m.until(() => !!document.querySelector('[data-human-form="answer"]'), 'the form');
    assert.match(document.querySelector('[data-human-form]')?.textContent ?? '', /There's nothing to fill in\. Closing the step is your answer\./);
    await m.click(document.querySelector('[data-human-submit]'));
    await m.until(() => m.closed() === 1, 'closed once the daemon says it no longer waits');
    assert.deepEqual(m.sent.find((s) => s.method === 'POST')?.body, { output: {} });
  } finally {
    await m.unmount();
  }
});

// A named assignee: the step's task is the chain owner's, so the board's
// task routes answer 404 to them. Everything goes through the step routes.
const NAMED_STEP: HumanStepView = { ...STEP, id: 'h-7', task_id: 'task-7', step_id: 'check', root_title: 'Add the agenda', assignee_user_id: 'u-oscar', assignee_name: 'Oscar' };
const SOMEONE_ELSES: HumanStepView = { ...STEP, id: 'h-8', task_id: 'task-8', assignee_user_id: 'u-olivia', assignee_name: 'Olivia' };

test('a named assignee who cannot read the chain finds the step above the board, opens it and answers it', async () => {
  let answered = false;
  const m = await mount(({ url, method }) => {
    if (url === '/api/ui/kanban/human-steps' && method === 'GET') {
      // A superadmin's list holds others' steps too: only the viewer's are shown.
      return Response.json({ steps: answered ? [SOMEONE_ELSES] : [NAMED_STEP, SOMEONE_ELSES] });
    }
    if (url === '/api/ui/kanban/human-steps/h-7' && method === 'GET') return Response.json({ step: NAMED_STEP });
    if (url === '/api/ui/kanban/human-steps/h-7/close' && method === 'POST') {
      answered = true;
      return Response.json({ step: { ...NAMED_STEP, status: 'done', open: false } });
    }
    return Response.json({ error: 'not found' }, { status: 404 });
  });
  try {
    await m.renderInbox('u-oscar', null);
    await m.until(() => !!document.querySelector('[data-human-inbox-step]'), 'the inbox');
    assert.deepEqual(Array.from(document.querySelectorAll('[data-human-inbox-step]')).map((b) => b.getAttribute('data-human-inbox-step')), ['h-7']);
    assert.match(document.querySelector('[data-human-inbox]')?.textContent ?? '', /A step waits for your answer.*Add the agenda · check/);

    await m.click(document.querySelector('[data-human-inbox-step="h-7"]'));
    await m.until(() => !!document.querySelector('[data-human-form="answer"]'), 'the form in its dialog');
    await m.click(document.querySelector('[data-human-choice="ok"]'));
    await m.click(document.querySelector('[data-human-submit]'));
    await m.until(() => m.closed() === 1, 'the board is told the chain moved on');
    await m.until(() => !document.querySelector('[data-human-inbox]'), 'the answered step leaves the inbox');
    assert.ok(!document.querySelector('[data-human-form]'), 'the dialog closed');
    assert.deepEqual(m.sent.filter((s) => s.method === 'POST').map((s) => [s.url, s.body]),
      [['/api/ui/kanban/human-steps/h-7/close', { output: { decision: 'ok' } }]]);
    assert.equal(m.sent.some((s) => s.url.startsWith('/api/ui/tasks')), false, 'no task route is needed');
    assert.equal(m.linkClosed(), 0);
  } finally {
    await m.unmount();
  }
});

test('the notification\'s link opens the step at once; an account it does not wait for gets no form', async () => {
  const m = await mount(({ url }) => {
    if (url === '/api/ui/kanban/human-steps') return Response.json({ steps: [] });
    return Response.json({ error: 'no such step' }, { status: 404 });
  });
  try {
    // An unrelated account following the link: nothing listed, the daemon's 404, no form.
    await m.renderInbox('u-sam', 'h-7');
    await m.until(() => /no such step/.test(document.querySelector('[data-human-step="h-7"]')?.textContent ?? ''), 'the refusal');
    assert.ok(!document.querySelector('[data-human-inbox]'));
    assert.ok(!document.querySelector('[data-human-form]'));
    assert.ok(m.sent.some((s) => s.url === '/api/ui/kanban/human-steps/h-7'));
    // Closing the dialog takes the step out of the address.
    await m.click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Close'));
    await m.until(() => m.linkClosed() === 1, 'the link is cleared');
  } finally {
    await m.unmount();
  }
});
