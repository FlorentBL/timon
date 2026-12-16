/**
 * A tool call whose result came from a Google account: its body draws the
 * Google block (service, account, date kept until), and the expiry marker in
 * place of the content once the date passed, the daemon erased it, or the
 * account left the connected list — the content the thread still holds is
 * never drawn then.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Mail } from 'lucide-react';
import { waitUntil } from '../../lib/test-wait';
import { readGoogleContentMark, type GoogleContentMark } from '@/lib/google-content';

const ACCOUNT = '0123456789abcdef';
const DAY = 86_400_000;
const SECRET = 'Invoice from ACME, 4 200 EUR';
const RESULT_HTML = `<div class="tool-result"><pre>${SECRET}</pre></div>`;
const mark = (over: Record<string, unknown> = {}): GoogleContentMark =>
  readGoogleContentMark({ source: 'google', account: ACCOUNT, service: 'gmail', expires_at: Date.now() + 30 * DAY, ...over })!;

async function mount(ctx: TestContext, accounts: { status: number; body?: unknown } = { status: 200, body: { accounts: [{ id: ACCOUNT, email: 'rom@example.com' }] } }) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  const calls: string[] = [];
  const answer = { ...accounts };
  install('fetch', async (url: string) => {
    calls.push(String(url));
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status });
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const block = await import('./google-content-block');
  block.resetGoogleAccountNamesForTests();
  const { ToolCall } = await import('./tool-call');
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const render = (google: GoogleContentMark, mode: 'full' | 'dropdown' = 'full') => act(() => {
    root.render(React.createElement(ToolCall, {
      name: 'mcp__google-gmail-01234567__get_thread', icon: Mail, headHtml: '<div>get_thread</div>',
      result: { html: RESULT_HTML, isError: false }, google, mode,
    }));
  });
  ctx.after(async () => {
    await act(() => root.unmount());
    block.resetGoogleAccountNamesForTests();
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const state = () => document.querySelector('[data-google-state]')?.getAttribute('data-google-state') ?? null;
  return { render, until, calls, answer, block, act, state };
}

const text = () => document.body.textContent ?? '';

test('a live result shows its service, its account and the date it is kept until', async (t) => {
  const w = await mount(t);
  await w.render(mark());
  await w.until(() => text().includes('rom@example.com'), 'the account email');
  assert.equal(w.state(), 'live');
  assert.match(text(), /Gmail/);
  assert.match(text(), /Kept until /);
  assert.ok(text().includes(SECRET), 'the content is drawn');
  assert.deepEqual(w.calls, ['/api/ui/google/accounts']);
  assert.doesNotMatch(text(), /chatGoogle\./, 'unresolved i18n key');
});

test('an erased result shows the marker, never content', async (t) => {
  const w = await mount(t);
  await w.render(mark({ erased_at: Date.now() - DAY, erased_reason: 'retention' }));
  assert.equal(w.state(), 'expired');
  assert.match(text(), /Google content expired \(30-day rule\)/);
  assert.match(text(), /Expired on /);
  assert.ok(!text().includes(SECRET), 'the thread\'s copy is not drawn');
});

test('a result past its date is expired even before the daemon erases it', async (t) => {
  const w = await mount(t);
  await w.render(mark({ expires_at: Date.now() - 1 }));
  assert.equal(w.state(), 'expired');
  assert.ok(!text().includes(SECRET));
});

test('the block turns expired by itself when its date comes', async (t) => {
  const w = await mount(t);
  await w.render(mark({ expires_at: Date.now() + 120 }));
  assert.equal(w.state(), 'live');
  assert.ok(text().includes(SECRET));
  await w.until(() => w.state() === 'expired', 'the block to expire');
  assert.ok(!text().includes(SECRET));
  assert.match(text(), /Google content expired/);
});

test('an account gone from the connected list is a disconnected one', async (t) => {
  const w = await mount(t, { status: 200, body: { accounts: [] } });
  await w.render(mark());
  await w.until(() => w.state() === 'expired', 'the disconnect to show');
  assert.match(text(), /Account disconnected/);
  assert.ok(!text().includes(SECRET));
});

test('an account list that cannot be read hides nothing and names no account', async (t) => {
  const w = await mount(t, { status: 403, body: { error: 'forbidden' } });
  await w.render(mark());
  await w.until(() => w.calls.length === 1, 'the accounts to be asked');
  await w.act(() => undefined);
  assert.equal(w.state(), 'live');
  assert.ok(text().includes(SECRET));
  assert.ok(!text().includes('@'));
});

test('folded, the summary line says the result is Google\'s, then that it expired', async (t) => {
  const w = await mount(t);
  await w.render(mark(), 'dropdown');
  assert.equal(document.querySelector('.google-content-badge')?.textContent, 'Google');
  await w.render(mark({ erased_at: Date.now(), erased_reason: 'disconnected' }), 'dropdown');
  assert.equal(document.querySelector('.google-content-badge')?.textContent, 'Expired');
});
