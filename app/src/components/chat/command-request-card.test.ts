/**
 * The card of a command an agent asks the user to decide: its buttons are the
 * daemon's choices (three on a backend that can run it mid-turn, two on a
 * sandboxed one), "Paste into a terminal" records the decision before it
 * opens the terminal, and a decided card shows its outcome, not its buttons.
 */
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';
import test, { type TestContext } from 'node:test';
import type { CommandRequestView } from '@/lib/command-requests';
import type { TerminalOpenRequest } from '@/lib/terminal-web';

const request = (over: Partial<CommandRequestView> = {}): CommandRequestView => ({
  id: 'r1', missionId: 'm1', agent: 'timon.coder', command: 'sudo systemctl restart nginx', note: null,
  sessionId: null, project: 'timon', missionTitle: 'Fix nginx', taskId: null,
  choices: ['allow', 'paste', 'deny'], agentForbidden: null, status: 'pending', createdAt: 1, resolvedAt: null, ...over,
});

type Call = { method: string; url: string; body?: unknown };

async function mount(ctx: TestContext, listed: CommandRequestView[] = []) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  const calls: Call[] = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (method === 'POST' && url.endsWith('/done')) {
      return new Response(JSON.stringify({ ok: true, request: request({ status: 'done', resolvedAt: 2 }) }), { status: 200 });
    }
    if (method === 'POST') {
      const { decision } = JSON.parse(String(init!.body)) as { decision: CommandRequestView['status'] };
      return new Response(JSON.stringify({ ok: true, request: request({ status: decision, resolvedAt: 2 }) }), { status: 200 });
    }
    return new Response(JSON.stringify({ requests: listed }), { status: 200 });
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { CommandRequestCard } = await import('./command-request-card');
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const opened: TerminalOpenRequest[] = [];
  let accept = true;
  const openTerminal = (r: TerminalOpenRequest) => { calls.push({ method: 'OPEN', url: '' }); opened.push(r); return accept; };
  const render = (view: CommandRequestView) => act(() => {
    root.render(React.createElement(CommandRequestCard, { request: view, time: '12:00', openTerminal }));
  });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-decision]')).map((b) => b.dataset.decision);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  // A decided card drops its buttons; a paste then hands the command over.
  const click = async (decision: string) => {
    await act(() => { document.querySelector<HTMLButtonElement>(`button[data-decision="${decision}"]`)!.click(); });
    await until(() => buttons().length === 0 && (decision !== 'paste' || opened.length > 0), `the "${decision}" decision to land`);
  };
  const ran = () => document.querySelector<HTMLButtonElement>('button[data-action="ran"]');
  const typeOutput = async (text: string) => {
    const box = document.querySelector<HTMLTextAreaElement>('[data-report-form] textarea')!;
    const setter = Object.getOwnPropertyDescriptor(Reflect.get(window, 'HTMLTextAreaElement').prototype, 'value')!.set!;
    await act(() => {
      setter.call(box, text);
      box.dispatchEvent(new (Reflect.get(window, 'Event'))('input', { bubbles: true }));
    });
  };
  return { ran, typeOutput, act, render, buttons, click, until, calls, opened, refuse: () => { accept = false; } };
}

test('three choices where the agent can run the command itself, two on a sandboxed backend', async (t) => {
  const w = await mount(t);
  await w.render(request());
  assert.deepEqual(w.buttons(), ['allow', 'paste', 'deny']);
  assert.match(document.body.textContent ?? '', /Paste into a terminal/);
  assert.match(document.querySelector('pre')!.textContent ?? '', /sudo systemctl restart nginx/);

  await w.render(request({ id: 'r2', choices: ['paste', 'deny'] }));
  assert.deepEqual(w.buttons(), ['paste', 'deny']);
});

test('a command no agent may run offers no allow and says why in one line', async (t) => {
  const w = await mount(t);
  await w.render(request());
  assert.ok(!document.querySelector('[data-agent-forbidden]'), 'an ordinary command has no such line');

  await w.render(request({
    id: 'r-restart', command: 'systemctl --user restart timon-orchestrator', choices: ['paste', 'deny'], agentForbidden: 'timon',
  }));
  assert.deepEqual(w.buttons(), ['paste', 'deny']);
  assert.ok(w.ran(), '"I ran it" stays offered');
  const line = document.querySelector('[data-agent-forbidden]');
  assert.equal(line?.textContent, 'The agent cannot run this command: it would restart Timon.');

  await w.render(request({ id: 'r-sudo', choices: ['paste', 'deny'], agentForbidden: 'machine' }));
  assert.match(document.querySelector('[data-agent-forbidden]')?.textContent ?? '', /acts on the whole machine/);

  await w.render(request({ id: 'r-done', choices: ['paste', 'deny'], agentForbidden: 'timon', status: 'paste', resolvedAt: 2 }));
  assert.ok(!document.querySelector('[data-agent-forbidden]'), 'a decided card drops it');
});

test('a replayed card takes the buttons the daemon offers now', async (t) => {
  const w = await mount(t, [request({ choices: ['paste', 'deny'] })]);
  await w.render(request());
  await w.until(() => w.buttons().length === 2, 'the daemon\'s current choices');
  assert.deepEqual(w.buttons(), ['paste', 'deny'], 'allow is gone: the agent can no longer run it');
  assert.equal(w.calls[0]?.url, '/api/ui/terminal/web/proposals?mission_id=m1&limit=500');
});

test('paste records the decision, then types the command in the terminal of the request\'s project', async (t) => {
  const w = await mount(t);
  await w.render(request());
  await w.click('paste');
  const post = w.calls.findIndex((c) => c.method === 'POST');
  const open = w.calls.findIndex((c) => c.method === 'OPEN');
  assert.ok(post >= 0 && open > post, 'resolved before the terminal opens');
  assert.equal(w.calls[post]!.url, '/api/ui/terminal/web/proposals/r1/resolve');
  assert.deepEqual(w.calls[post]!.body, { decision: 'paste', origin: 'ui_card_paste' });
  assert.deepEqual(w.opened, [{ scope: { kind: 'project', slug: 'timon' }, insert: 'sudo systemctl restart nginx' }]);
  assert.deepEqual(w.buttons(), [], 'decided: no button left');
  assert.match(document.body.textContent ?? '', /Pasted into a terminal/);
});

test('refuse and allow record their decision and open no terminal', async (t) => {
  const w = await mount(t);
  await w.render(request());
  await w.click('deny');
  assert.deepEqual(w.calls.find((c) => c.method === 'POST')!.body, { decision: 'deny', origin: 'ui_card_deny' });
  assert.equal(w.opened.length, 0);
  assert.match(document.body.textContent ?? '', /Dismissed/);
});

test('a window that refuses (another project on screen) leaves the decision recorded', async (t) => {
  const w = await mount(t);
  w.refuse();
  await w.render(request());
  await w.click('paste');
  assert.equal(w.opened.length, 1);
  assert.match(document.body.textContent ?? '', /Pasted into a terminal/);
  assert.ok(document.querySelector('pre'), 'the command stays on the card, to copy by hand');
});

test('reloaded, a decided card shows its outcome and asks nothing of the daemon', async (t) => {
  const w = await mount(t);
  await w.render(request({ status: 'paste', resolvedAt: 2 }));
  assert.deepEqual(w.buttons(), []);
  assert.match(document.body.textContent ?? '', /Pasted into a terminal/);
  assert.equal(w.calls.length, 0, 'no reconciliation for a decided card');
});

test('"I ran it" on a pending card reports the pasted output and settles the card as done', async (t) => {
  const w = await mount(t);
  await w.render(request());
  assert.ok(w.ran(), 'offered while the card is pending');
  await w.act(() => { w.ran()!.click(); });
  await w.typeOutput('built in 12s');
  await w.act(() => { document.querySelector<HTMLButtonElement>('button[data-action="send-ran"]')!.click(); });
  await w.until(() => /the agent was told/.test(document.body.textContent ?? ''), 'the done state');
  const post = w.calls.find((c) => c.method === 'POST')!;
  assert.equal(post.url, '/api/ui/terminal/web/proposals/r1/done');
  assert.deepEqual(post.body, { output: 'built in 12s', origin: 'ui_card_done' });
  assert.equal(w.ran(), null, 'reported once');
});

test('after paste the report is still offered, and an empty output sends none', async (t) => {
  const w = await mount(t);
  await w.render(request({ status: 'paste', resolvedAt: 2 }));
  await w.act(() => { w.ran()!.click(); });
  await w.act(() => { document.querySelector<HTMLButtonElement>('button[data-action="send-ran"]')!.click(); });
  await w.until(() => /the agent was told/.test(document.body.textContent ?? ''), 'the done state');
  assert.deepEqual(w.calls.find((c) => c.method === 'POST')!.body, { origin: 'ui_card_done' });
});

test('a dismissed, allowed or reported card has no "I ran it"', async (t) => {
  const w = await mount(t);
  for (const status of ['deny', 'allow', 'done'] as const) {
    await w.render(request({ id: `r-${status}`, status, resolvedAt: 2 }));
    assert.equal(w.ran(), null, status);
  }
});
