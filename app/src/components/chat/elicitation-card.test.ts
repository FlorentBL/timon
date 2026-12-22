/**
 * The card of an MCP elicitation: the fields the daemon read from the server's
 * `requestedSchema` become the right controls, Accept waits for the required
 * fields to be valid, and each of the three answers posts once, from the
 * person's session, then shows the outcome. The `url` mode is a link and the
 * same three answers. A third-party plugin never takes the slot.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { waitUntil } from '../../lib/test-wait';
import {
  applyElicitationCompletion,
  applyElicitationResolution,
  controlOf,
  initialDraft,
  parseElicitationCompletion,
  parseElicitationRequest,
  parseElicitationResolution,
  readForm,
  toLocalDateTime,
  type ElicitationField,
  type ElicitationView,
} from '@/lib/elicitations';

/** A field as the daemon's `elicitationFields` emits it. */
const field = (over: Partial<ElicitationField> & Pick<ElicitationField, 'name' | 'type'>): ElicitationField => ({
  title: null, description: null, required: false, options: null, optionLabels: null, default: null,
  format: null, minLength: null, maxLength: null, minimum: null, maximum: null, ...over,
});

const FIELDS: ElicitationField[] = [
  field({ name: 'to', type: 'string', title: 'Recipient', format: 'email', required: true }),
  field({ name: 'subject', type: 'string', title: 'Subject', minLength: 3, maxLength: 20, default: 'Hello' }),
  field({ name: 'link', type: 'string', format: 'uri' }),
  field({ name: 'day', type: 'string', format: 'date' }),
  field({ name: 'at', type: 'string', format: 'date-time' }),
  field({ name: 'copies', type: 'integer', title: 'Copies', minimum: 1, maximum: 5, default: 1 }),
  field({ name: 'ratio', type: 'number', minimum: 0, maximum: 1 }),
  field({ name: 'notify', type: 'boolean', title: 'Notify the attendees', default: true }),
  field({ name: 'priority', type: 'string', title: 'Priority', required: true, options: ['low', 'high'], optionLabels: ['Low', 'High'] }),
  field({ name: 'calendar', type: 'string', options: ['a', 'b', 'c', 'd', 'e', 'f'] }),
  field({ name: 'labels', type: 'array', options: ['work', 'home'], optionLabels: ['Work', 'Home'] }),
];

const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'el-1', missionId: 'm1', agent: 'mail.coder', serverName: 'gmailmcp', message: 'Send this email to bob?',
  mode: 'form', url: null, fields: FIELDS, acceptable: true, createdAt: 1, expiresAt: Date.now() + 600_000, ...over,
});
const view = (over: Record<string, unknown> = {}): ElicitationView => parseElicitationRequest(payload(over))!;

test('a request is read defensively: a forged or incomplete one is no card', () => {
  assert.equal(view().fields.length, FIELDS.length);
  assert.equal(parseElicitationRequest(payload({ id: undefined })), null);
  assert.equal(parseElicitationRequest(payload({ mode: 'popup' })), null);
  assert.equal(parseElicitationRequest(payload({ serverName: 'gmail\u0007mcp' })), null, 'a control character is a forged card');
  assert.equal(view({ fields: [{ name: 'x', type: 'object' }, { type: 'string' }] }).fields.length, 0, 'unknown types and nameless fields are dropped');
  const url = view({ mode: 'url', url: 'https://accounts.google.com/consent', fields: FIELDS });
  assert.equal(url.url, 'https://accounts.google.com/consent');
  assert.equal(url.fields.length, 0, 'a url request has no fields');
  const script = view({ mode: 'url', url: 'javascript:alert(1)' });
  assert.equal(script.url, null);
  assert.equal(script.acceptable, false, 'no usable address: only decline or cancel');
});

test('the completion of a url card marks it done, and never reopens or touches an answered or form card', () => {
  const url = view({ mode: 'url', url: 'https://accounts.google.com/consent' });
  assert.equal(url.completedAt, null);
  const completion = parseElicitationCompletion({ id: 'el-1', missionId: 'm1', server: 'gmailmcp', completedAt: 42 });
  assert.deepEqual(completion, { id: 'el-1', completedAt: 42 });
  assert.equal(applyElicitationCompletion(url, completion!).completedAt, 42);
  assert.equal(applyElicitationCompletion(url, { id: 'other', completedAt: 42 }).completedAt, null);
  assert.equal(applyElicitationCompletion(view(), completion!).completedAt, null, 'a form has no external step');
  const accepted = applyElicitationResolution(url, { id: 'el-1', status: 'accepted' });
  assert.equal(applyElicitationCompletion(accepted, completion!).completedAt, null);
  assert.equal(parseElicitationCompletion({ id: 'el-1' }), null);
  assert.equal(parseElicitationCompletion(null), null);
  assert.equal(view({ mode: 'url', url: 'https://accounts.google.com/consent', completedAt: 7 }).completedAt, 7, 'a reload rebuilds it from the request');
});

test('an outcome settles the card once, and a card-less audit line settles nothing', () => {
  const outcome = (p: Record<string, unknown>) => parseElicitationResolution({ id: 'el-1', card: true, ...p })?.status;
  assert.equal(outcome({ action: 'accept', origin: 'user' }), 'accepted');
  assert.equal(outcome({ action: 'decline', origin: 'user' }), 'declined');
  assert.equal(outcome({ action: 'cancel', origin: 'user' }), 'cancelled');
  assert.equal(outcome({ action: 'cancel', origin: 'timeout' }), 'expired');
  assert.equal(outcome({ action: 'cancel', origin: 'interrupted' }), 'closed');
  assert.equal(outcome({ action: 'cancel', origin: 'withdrawn' }), 'withdrawn');
  assert.equal(parseElicitationResolution({ id: 'el-1', card: false, action: 'decline', origin: 'unattended' }), null);
  const accepted = applyElicitationResolution(view(), { id: 'el-1', status: 'accepted' });
  assert.equal(applyElicitationResolution(accepted, { id: 'el-1', status: 'expired' }).status, 'accepted');
  assert.equal(applyElicitationResolution(view(), { id: 'other', status: 'declined' }).status, 'pending');
});

test('each schema field maps to its control', () => {
  const controls = Object.fromEntries(view().fields.map((f) => [f.name, controlOf(f)]));
  assert.deepEqual(controls, {
    to: 'email', subject: 'text', link: 'url', day: 'date', at: 'datetime', copies: 'number', ratio: 'number',
    notify: 'checkbox', priority: 'radio', calendar: 'select', labels: 'multi',
  });
});

test('the form opens on the server defaults and reads the draft as the schema types it', () => {
  const draft = initialDraft(FIELDS);
  assert.equal(draft.subject, 'Hello');
  assert.equal(draft.copies, '1');
  assert.equal(draft.notify, true);
  assert.deepEqual(draft.labels, []);
  const empty = readForm(FIELDS, draft);
  assert.equal(empty.valid, false);
  assert.deepEqual(Object.keys(empty.errors).sort(), ['priority', 'to'], 'only the required fields are missing');

  const filled = readForm(FIELDS, {
    ...draft, to: ' bob@example.com ', priority: 'high', link: 'https://example.com/x', day: '2026-12-24',
    at: '2026-12-24T10:30', ratio: '0.5', labels: ['work'],
  });
  assert.equal(filled.valid, true);
  assert.deepEqual(filled.content, {
    to: 'bob@example.com', subject: 'Hello', link: 'https://example.com/x', day: '2026-12-24',
    at: new Date('2026-12-24T10:30').toISOString(), copies: 1, ratio: 0.5, notify: true, priority: 'high', labels: ['work'],
  });
  assert.equal(toLocalDateTime(new Date('2026-12-24T10:30').toISOString()), '2026-12-24T10:30');
});

test('every constraint of the subset is checked before Accept', () => {
  const errorOf = (name: string, value: string | boolean | string[]) => readForm(FIELDS, { ...initialDraft(FIELDS), [name]: value }).errors[name];
  assert.deepEqual(errorOf('to', 'bob'), { key: 'email' });
  assert.deepEqual(errorOf('link', 'not a url'), { key: 'url' });
  assert.deepEqual(errorOf('day', '2026-02-30'), { key: 'date' });
  assert.deepEqual(errorOf('at', 'soon'), { key: 'dateTime' });
  assert.deepEqual(errorOf('subject', 'Hi'), { key: 'minLength', limit: 3 });
  assert.deepEqual(errorOf('subject', 'x'.repeat(21)), { key: 'maxLength', limit: 20 });
  assert.deepEqual(errorOf('copies', '1.5'), { key: 'integer' });
  assert.deepEqual(errorOf('copies', '9'), { key: 'maximum', limit: 5 });
  assert.deepEqual(errorOf('copies', '0'), { key: 'minimum', limit: 1 });
  assert.deepEqual(errorOf('ratio', 'abc'), { key: 'number' });
  assert.deepEqual(errorOf('priority', 'urgent'), { key: 'choice' });
  assert.deepEqual(errorOf('labels', ['work', 'other']), { key: 'choice' });
  assert.equal(errorOf('subject', ''), undefined, 'an optional field left empty is simply not sent');
  const required = [field({ name: 'tags', type: 'array', required: true, options: ['a'] })];
  assert.deepEqual(readForm(required, { tags: [] }).errors.tags, { key: 'required' });
});

type Call = { method: string; url: string; body?: unknown };

async function mount(ctx: TestContext, answer: { status?: number; body?: Record<string, unknown> } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'FocusEvent']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  const calls: Call[] = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as { action?: string } : undefined;
    calls.push({ method: init?.method ?? 'GET', url, ...(body ? { body } : {}) });
    return new Response(JSON.stringify(answer.body ?? { ok: true, action: body?.action }), { status: answer.status ?? 200 });
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const card = await import('./elicitation-card');
  const undo = [slots.register({ slot: slots.CHAT_ELICITATION_SLOT, pluginId: '@timon/missions', fallback: true }, card.ElicitationCard)];
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const render = (request: ElicitationView) => act(() => {
    root.render(React.createElement(card.ChatElicitationSlot, { request }));
  });
  ctx.after(async () => {
    await act(() => root.unmount());
    for (const u of undo) u();
    slots.resetSlotsForTests();
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const click = (selector: string) => act(() => { document.querySelector<HTMLElement>(selector)!.click(); });
  const type = (selector: string, value: string) => act(() => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }));
  });
  const accept = () => document.querySelector<HTMLButtonElement>('[data-decision="accept"]')!;
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  return { render, click, type, accept, until, calls, React, slots, card };
}

test('the card names the server and its message, draws each field, and shows the time left', async (t) => {
  const w = await mount(t);
  await w.render(view());
  const text = document.body.textContent ?? '';
  assert.match(text, /gmailmcp asks for your confirmation/);
  assert.match(text, /MCP server called by mail\.coder/);
  assert.match(text, /Send this email to bob\?/);
  const control = (name: string) => document.querySelector(`[data-elicitation-field="${name}"]`)?.getAttribute('data-control');
  assert.equal(control('to'), 'email');
  assert.equal(document.querySelector('[data-elicitation-field="to"] input')?.getAttribute('type'), 'email');
  assert.equal(document.querySelector('[data-elicitation-field="day"] input')?.getAttribute('type'), 'date');
  assert.equal(document.querySelector('[data-elicitation-field="at"] input')?.getAttribute('type'), 'datetime-local');
  assert.equal(document.querySelector('[data-elicitation-field="copies"] input')?.getAttribute('min'), '1');
  assert.equal(document.querySelectorAll('[data-elicitation-field="priority"] [role="radio"]').length, 2);
  assert.equal(document.querySelectorAll('[data-elicitation-field="calendar"] option').length, 7, 'six choices and the placeholder');
  assert.equal(document.querySelectorAll('[data-elicitation-field="labels"] [role="checkbox"]').length, 2);
  assert.match(document.querySelector('[data-testid="elicitation-countdown"]')?.textContent ?? '', /Expires in (9|10):\d\d/);
  assert.doesNotMatch(text, /elicitation\./, 'unresolved i18n key');
});

test('Accept waits for the required fields, then posts the typed values', async (t) => {
  const w = await mount(t);
  await w.render(view());
  assert.equal(w.accept().disabled, true, 'required fields are empty');
  await w.type('[data-elicitation-field="to"] input', 'bob');
  assert.ok(document.querySelector('[data-field-error="email"]'), 'a left field shows its error');
  await w.type('[data-elicitation-field="to"] input', 'bob@example.com');
  assert.equal(w.accept().disabled, true, 'the priority is still missing');
  await w.click('[data-option="high"]');
  assert.equal(w.accept().disabled, false);
  await w.click('[data-decision="accept"]');
  await w.until(() => Boolean(document.querySelector('[data-elicitation-state="accepted"]')), 'the card to show the accept');
  assert.deepEqual(w.calls, [{
    method: 'POST', url: '/api/ui/elicitations/el-1/answer',
    body: { action: 'accept', content: { to: 'bob@example.com', subject: 'Hello', copies: 1, notify: true, priority: 'high' } },
  }]);
  assert.ok(!document.querySelector('[data-decision]'), 'an answered card offers no answer');
});

for (const action of ['decline', 'cancel'] as const) {
  test(`${action} posts the bare answer, whatever the form holds`, async (t) => {
    const w = await mount(t);
    await w.render(view());
    await w.type('[data-elicitation-field="to"] input', 'bob@example.com');
    await w.click(`[data-decision="${action}"]`);
    const state = action === 'decline' ? 'declined' : 'cancelled';
    await w.until(() => Boolean(document.querySelector(`[data-elicitation-state="${state}"]`)), `the card to show ${state}`);
    assert.deepEqual(w.calls, [{ method: 'POST', url: '/api/ui/elicitations/el-1/answer', body: { action } }]);
  });
}

test('a url request is a link and the same three answers, accepted without content', async (t) => {
  const w = await mount(t);
  await w.render(view({ mode: 'url', url: 'https://accounts.google.com/consent?x=1' }));
  const link = document.querySelector<HTMLAnchorElement>('[data-elicitation-link]')!;
  assert.equal(link.href, 'https://accounts.google.com/consent?x=1');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.match(link.textContent ?? '', /Open accounts\.google\.com/);
  assert.ok(!document.querySelector('[data-elicitation-field]'));
  assert.ok(document.querySelector('[data-decision="decline"]') && document.querySelector('[data-decision="cancel"]'));
  await w.click('[data-decision="accept"]');
  await w.until(() => w.calls.length === 1, 'the accept to be sent');
  assert.deepEqual(w.calls[0]!.body, { action: 'accept' });
});

test('a request Timon cannot fill in offers only Decline and Cancel', async (t) => {
  const w = await mount(t);
  await w.render(view({ acceptable: false }));
  assert.equal(w.accept().disabled, true);
  assert.ok(document.querySelector('[data-elicitation-unacceptable]'));
  assert.equal(document.querySelector<HTMLButtonElement>('[data-decision="decline"]')!.disabled, false);
});

test('past its deadline, or forgotten by the daemon, the card stops offering answers', async (t) => {
  const w = await mount(t, { status: 404, body: { error: 'elicitation not found (already answered or expired)', code: 'elicitation_gone' } });
  await w.render(view({ expiresAt: Date.now() - 1 }));
  assert.ok(document.querySelector('[data-elicitation-state="expired"]'));
  assert.ok(!document.querySelector('[data-decision]'));
  await w.render(view({ id: 'el-2' }));
  await w.click('[data-decision="decline"]');
  await w.until(() => Boolean(document.querySelector('[data-elicitation-state="gone"]')), 'the card to say it no longer waits');
});

test('TODO #1310: an answer to a request the agent gave up is refused, and the card says why', async (t) => {
  const w = await mount(t, { status: 409, body: { error: 'the agent stopped waiting for this answer: it was not sent', code: 'elicitation_withdrawn' } });
  await w.render(view({ id: 'el-3' }));
  await w.click('[data-decision="decline"]');
  await w.until(() => Boolean(document.querySelector('[data-elicitation-state="withdrawn"]')), 'the card to say the agent withdrew it');
  assert.ok(!document.querySelector('[data-decision]'), 'no answer is offered any more');
});

test('the slot is the product\'s: a third-party plugin cannot take it', async () => {
  const { clientContext } = await import('@/lib/plugin-host/loader');
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const context = clientContext('acme', [slots.CHAT_ELICITATION_SLOT]);
  assert.throws(() => context.slots.register({ slot: slots.CHAT_ELICITATION_SLOT }, () => null), /cannot occupy chat\.elicitation/);
  assert.equal(slots.slotEntries(slots.CHAT_ELICITATION_SLOT).length, 0);
  context.dispose();
  slots.resetSlotsForTests();
});
