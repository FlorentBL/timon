/**
 * The Messages screen shows the inbox it was asked for: an answer for an
 * inbox no longer chosen (it came back late) never replaces the one on screen.
 * Real `MessagesClient`, jsdom, a fetch the test answers when it wants.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

const message = (id: string, to: string, text: string) => ({
  id, from_agent: 'prune', to_agent: to, payload: text, status: 'pending', created_at: 1_700_000_000_000, in_reply_to: null, origin: 'agent',
});

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/messages', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement', 'HTMLInputElement', 'Element', 'Node',
    'DocumentFragment', 'MutationObserver', 'NodeFilter', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent',
    'PointerEvent', 'KeyboardEvent', 'getComputedStyle', 'localStorage']) {
    install(key, Reflect.get(dom.window, key));
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // What Radix Select asks of a browser and jsdom does not have.
  const proto = dom.window.Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.setPointerCapture = () => {};
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};

  // Alex's inbox answers only when the test releases it.
  const heldAlex: (() => void)[] = [];
  install('fetch', async (input: string | URL) => {
    const url = String(input);
    if (url.startsWith('/api/ui/messages?')) {
      const to = new URL(url, 'http://localhost').searchParams.get('to');
      const answer = () => Response.json({ messages: [message(`m-${to}`, String(to), `Note for ${to}`)] });
      if (to === 'alex') return new Promise<Response>((resolve) => { heldAlex.push(() => resolve(answer())); });
      return answer();
    }
    if (url.startsWith('/api/ui/agents')) return Response.json({ agents: [{ name: 'alex' }, { name: 'sable' }] });
    if (url.startsWith('/api/ui/projects')) return Response.json({ projects: [] });
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { MessagesClient } = await import('./messages-client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  ctx.after(async () => {
    await React.act(async () => { root.unmount(); });
    await new Promise((r) => setTimeout(r, 10));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await React.act(async () => { root.render(React.createElement(MessagesClient, { initialAgent: 'alex' })); });
  await settle();
  const doc = dom.window.document;
  return {
    heldAlex, settle,
    /** Opens the inbox menu (the first one) and picks the agent of `label`. */
    chooseInbox: async (label: string) => {
      const trigger = doc.querySelector('[role="combobox"]');
      assert.ok(trigger, 'the inbox menu is on screen');
      await React.act(async () => {
        trigger.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false, pointerType: 'mouse' }));
        trigger.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      });
      await settle();
      const option = Array.from(doc.querySelectorAll('[role="option"]')).find((o) => o.textContent?.trim() === label);
      assert.ok(option, `option ${label}`);
      await React.act(async () => { option.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      await settle();
    },
    listed: () => Array.from(doc.querySelectorAll('li button')).map((b) => b.textContent ?? ''),
  };
}

test('a late answer for the inbox left behind does not replace the inbox now shown', async (t) => {
  const w = await mount(t);
  assert.equal(w.heldAlex.length, 1, "Alex's inbox is being read");
  await w.chooseInbox('sable');
  assert.ok(w.listed().some((row) => row.includes('Note for sable')), `Sable's inbox shows: ${JSON.stringify(w.listed())}`);
  for (const release of w.heldAlex.splice(0)) release();
  await w.settle();
  const rows = w.listed();
  assert.ok(!rows.some((row) => row.includes('Note for alex')), `Alex's late answer took the screen: ${JSON.stringify(rows)}`);
  assert.ok(rows.some((row) => row.includes('Note for sable')), `Sable's inbox is still shown: ${JSON.stringify(rows)}`);
});
