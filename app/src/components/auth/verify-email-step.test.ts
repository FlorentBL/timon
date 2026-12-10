/**
 * The mailed code an invited person types before the app opens
 * (docs/EMAIL-CODES.md, "Accepting an invitation"): accepting sends the first
 * code at once, a later visit waits for the person's own gesture, and a relay
 * that cannot mail is said on the screen.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Reply = { status: number; body: unknown } | 'network';

async function mount(ctx: TestContext, replies: Record<string, Reply[]>, autoSend: boolean) {
  const url = 'http://localhost/verify-email';
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url, pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'DocumentFragment', 'CustomEvent', 'KeyboardEvent', 'FocusEvent', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  install('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} });
    const reply = replies[url]?.shift();
    if (!reply) return new Response('{}', { status: 500 });
    if (reply === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { resetSlotsForTests } = await import('@/lib/plugin-host/slots');
  resetSlotsForTests();
  const { VerifyEmailStep } = await import('./verify-email-step');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(() => { root.render(React.createElement(VerifyEmailStep, { email: 'guest@example.com', autoSend })); });
  await flush();
  const doc = dom.window.document;
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
  const fill = async (field: Element | null, value: string) => {
    await act(() => {
      setter?.call(field, value);
      field?.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await flush();
  };
  const press = async (el: Element | null | undefined) => { await act(() => { (el as HTMLElement | null)?.click(); }); await flush(); };
  const button = (text: string) => Array.from(doc.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
  return {
    doc, calls, fill, press, button,
    /** Lets the "confirmed" state settle (`EmailCodeHost`'s 900 ms) inside React's act. */
    wait: (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); })),
    screen: () => doc.querySelector('[data-verify-email]')?.getAttribute('data-verify-email') ?? null,
    status: () => doc.querySelector('[data-verify-email-status]')?.textContent ?? '',
    code: () => doc.querySelector('input[autocomplete="one-time-code"]'),
  };
}

const CHALLENGE = { status: 202, body: { challengeId: 'v1', email: 'guest@example.com', expiresAt: Date.now() + 600_000, resendAt: Date.now() + 60_000 } };
const VERIFY = '/api/ui/auth/email-verification';

test('accepting sends one code at once, and the code screen takes the digits', async (t) => {
  const w = await mount(t, {
    [VERIFY]: [CHALLENGE],
    [`${VERIFY}/confirm`]: [{ status: 400, body: { error: 'wrong', code: 'email_code_invalid', params: { attemptsLeft: 4 }, attemptsLeft: 4 } }],
  }, true);
  assert.equal(w.calls.filter((c) => c.url === VERIFY).length, 1, 'one code, even under a double effect');
  assert.equal(w.screen(), 'code');
  await w.fill(w.code(), '123456');
  const confirm = w.calls.find((c) => c.url === `${VERIFY}/confirm`);
  assert.deepEqual(confirm?.body, { challengeId: 'v1', code: '123456' });
  assert.equal(w.screen(), 'code', 'a wrong code keeps the screen');
});

test('a later visit sends nothing until asked', async (t) => {
  const w = await mount(t, { [VERIFY]: [CHALLENGE] }, false);
  assert.equal(w.screen(), 'ask');
  assert.equal(w.calls.length, 0, 'a reload does not mail again');
  await w.press(w.button('Send the code'));
  assert.equal(w.calls.filter((c) => c.url === VERIFY).length, 1);
  assert.equal(w.screen(), 'code');
});

test('a relay that cannot mail is said, and no code screen opens', async (t) => {
  const w = await mount(t, {
    [VERIFY]: [{ status: 503, body: { error: 'down', code: 'email_service_unavailable' } }],
  }, true);
  assert.equal(w.screen(), 'ask');
  assert.match(w.status(), /unavailable/);
  assert.ok(w.button('Sign out'), 'the way out stays');
});

test('the address is fixed by the invitation: the button says Back, and goes back', async (t) => {
  const w = await mount(t, { [VERIFY]: [CHALLENGE] }, true);
  assert.equal(w.screen(), 'code');
  assert.equal(w.button('Change email'), undefined, 'no promise of another address');
  await w.press(w.button('Back'));
  assert.equal(w.screen(), 'ask', 'back to "Send the code", the same address');
  assert.ok(w.button('Send the code'));
  assert.equal(w.calls.filter((c) => c.url === VERIFY).length, 1, 'going back mails nothing');
});
