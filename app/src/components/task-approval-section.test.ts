/**
 * The approval section of a task's editor (`task-approval-section.tsx`): the
 * step's output shown as data, Approve and Request changes for whoever may
 * decide only, a request for changes that says what to change, and a decision
 * taken elsewhere first read as such.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskApproval } from '@/lib/task-approval';

const APPROVAL: TaskApproval = {
  id: '11111111-1111-4111-8111-111111111111', step_id: 'review', iteration: 1, status: 'pending', requested_at: 1,
  owner_user_id: 'u-1', owner_name: 'Olivia', can_resolve: true,
};

type Sent = { url: string; body: unknown };

async function mount(answer: (sent: Sent) => Response = () => Response.json({ approval: { ...APPROVAL, status: 'approved' } })) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/kanban', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'Element', 'Node',
    'DocumentFragment', 'MutationObserver', 'Event', 'InputEvent', 'MouseEvent', 'getComputedStyle']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const sent: Sent[] = [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const call = { url: String(input), body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    sent.push(call);
    return answer(call);
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const { TaskApprovalSection } = await import('./task-approval-section');
  const root = createRoot(document.getElementById('root')!);
  let decided = 0;
  const render = async (approval: TaskApproval, output?: Record<string, unknown>) => {
    await React.act(async () => {
      root.render(React.createElement(TaskApprovalSection, { approval, output, onDecided: () => { decided++; } }));
    });
  };
  const q = (selector: string) => document.querySelector<HTMLElement>(selector);
  const click = async (el: HTMLElement | null) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { el.click(); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const type = async (el: HTMLElement | null, value: string) => {
    assert.ok(el, 'the field');
    const area = el as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')?.set;
    await React.act(async () => {
      setter?.call(area, value);
      area.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { render, q, click, type, sent, decided: () => decided, unmount };
}

test('whoever may decide reads the output as data and gets both buttons', async () => {
  const m = await mount();
  try {
    await m.render(APPROVAL, { decision: 'approve', notes: '<b>not markup</b>', files: ['a.ts', 'b.ts'] });
    assert.match(m.q('[data-task-approval]')?.textContent ?? '', /^Waiting for your approval/);
    assert.equal(m.q('[data-approval-field="notes"] dd')?.textContent, '<b>not markup</b>', 'a value is text, never markup');
    assert.ok(!m.q('[data-approval-output] b'));
    assert.equal(m.q('[data-approval-field="files"] dd')?.textContent, '• a.ts\n• b.ts');
    await m.click(m.q('[data-approval-approve]'));
    assert.deepEqual(m.sent.map((s) => [s.url, s.body]), [[`/api/ui/kanban/approvals/${APPROVAL.id}/approve`, {}]]);
    assert.equal(m.decided(), 1);
  } finally {
    await m.unmount();
  }
});

test('anyone else reads whose approval it waits for, with no button', async () => {
  const m = await mount();
  try {
    await m.render({ ...APPROVAL, can_resolve: false });
    assert.match(m.q('[data-task-approval]')?.textContent ?? '', /Waiting for Olivia's approval of step review/);
    assert.ok(!m.q('[data-approval-approve]'));
    assert.ok(!m.q('[data-approval-request-changes]'));
    assert.match(m.q('[data-approval-output]')?.textContent ?? '', /handed over nothing but its report/);
  } finally {
    await m.unmount();
  }
});

test('a request for changes says what to change; a decision taken elsewhere first is read as such', async () => {
  const m = await mount(() => Response.json({ error: 'this approval was already decided', code: 'approval_resolved' }, { status: 409 }));
  try {
    await m.render(APPROVAL);
    await m.click(m.q('[data-approval-request-changes]'));
    assert.equal((m.q('[data-approval-send]') as HTMLButtonElement | null)?.disabled, true, 'nothing to send yet');
    await m.type(m.q('[data-approval-comment]'), 'Handle the empty inbox.');
    await m.click(m.q('[data-approval-send]'));
    assert.deepEqual(m.sent.map((s) => [s.url, s.body]),
      [[`/api/ui/kanban/approvals/${APPROVAL.id}/request-changes`, { comment: 'Handle the empty inbox.' }]]);
    assert.equal(m.decided(), 1, 'the editor closes on a decision taken elsewhere too');
  } finally {
    await m.unmount();
  }
});

test('a pull request waiting to be published says nothing is pushed before the decision, with no step output', async () => {
  const m = await mount();
  try {
    await m.render({ ...APPROVAL, step_id: 'pr', kind: 'publish' });
    const text = m.q('[data-task-approval]')?.textContent ?? '';
    assert.match(text, /Nothing of this job is pushed to GitHub until you approve its pull request/);
    assert.equal(m.q('[data-approval-output]'), null);
    assert.ok(m.q('[data-approval-approve]'));
  } finally {
    await m.unmount();
  }
});
