/**
 * The stacked tool calls of a bubble (the default mode): one chip per call,
 * one body open at a time below the row. What this locks: the chips say what
 * each call is and how it ended (error, cut short) without their body, a
 * chip opens the call's arguments and result, and a second click folds it.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Terminal } from 'lucide-react';

type StackTool = {
  id: string; name: string; icon: typeof Terminal; intent?: string; interrupted?: boolean;
  result?: { isError: boolean };
  body: () => { headHtml: string; result?: { html: string; isError: boolean } };
};

/** A call whose body counts how often it is built. */
function call(id: string, over: { error?: boolean; interrupted?: boolean; noResult?: boolean } = {}): { tool: StackTool; built: () => number } {
  let built = 0;
  const result = over.noResult ? undefined : { isError: over.error === true };
  const tool: StackTool = {
    id, name: 'Bash', icon: Terminal, intent: `Step ${id}`, interrupted: over.interrupted, result,
    body: () => {
      built += 1;
      return { headHtml: `<pre class="head">args of ${id}</pre>`, result: result && { html: `<pre class="out">output of ${id}</pre>`, isError: result.isError } };
    },
  };
  return { tool, built: () => built };
}

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { ToolCallStack } = await import('./tool-call');
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const render = (tools: StackTool[]) => act(() => { root.render(React.createElement(ToolCallStack, { tools })); });
  const click = (index: number) => act(() => {
    document.querySelectorAll<HTMLButtonElement>('.tool-chip')[index]!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  return { render, click };
}

const chips = () => Array.from(document.querySelectorAll('.tool-chip')).map((chip) => ({
  label: chip.querySelector('.sr-only')?.textContent,
  error: chip.classList.contains('tool-chip-error'),
  cut: chip.classList.contains('tool-chip-interrupted'),
  open: chip.getAttribute('aria-expanded') === 'true',
}));

test('folded chips say what each call is and how it ended, without its body', async (t) => {
  const w = await mount(t);
  const calls = [call('1'), call('2', { error: true }), call('3', { interrupted: true, noResult: true })];
  await w.render(calls.map((c) => c.tool));
  assert.deepEqual(chips(), [
    { label: 'Step 1', error: false, cut: false, open: false },
    { label: 'Step 2', error: true, cut: false, open: false },
    { label: 'Step 3 (interrupted)', error: false, cut: true, open: false },
  ]);
  assert.equal(document.querySelector('.tool-stack-open'), null);
  assert.ok(!document.body.innerHTML.includes('args of'), 'no body is drawn while folded');
});

test('a chip opens its call, the next one replaces it, a second click folds it', async (t) => {
  const w = await mount(t);
  const calls = [call('1'), call('2', { error: true })];
  await w.render(calls.map((c) => c.tool));
  await w.click(1);
  const open = document.querySelector('.tool-stack-open')!;
  assert.match(open.querySelector('.tool-stack-open-name')!.textContent ?? '', /^Bash/);
  assert.ok(open.querySelector('.tool-result-badge'), 'the error badge');
  assert.equal(open.querySelector('.head')?.textContent, 'args of 2');
  assert.equal(open.querySelector('.out')?.textContent, 'output of 2');
  await w.click(0);
  assert.equal(document.querySelector('.tool-stack-open .head')?.textContent, 'args of 1');
  assert.equal(document.querySelector('.tool-stack-open .tool-result-badge'), null);
  await w.click(0);
  assert.equal(document.querySelector('.tool-stack-open'), null);
});

// A bubble of twenty folded calls built the arguments and the result of each one (JSON tables, highlighted
// code) before anyone opened a chip: only the open call's body is built now.
test('only the open call\'s body is ever built', async (t) => {
  const w = await mount(t);
  const calls = Array.from({ length: 20 }, (_, i) => call(String(i)));
  await w.render(calls.map((c) => c.tool));
  assert.equal(calls.reduce((n, c) => n + c.built(), 0), 0, 'nothing built while folded');
  await w.click(3);
  assert.ok(calls[3]!.built() > 0);
  assert.equal(calls.reduce((n, c) => n + c.built(), 0), calls[3]!.built(), 'only the open one');
});
