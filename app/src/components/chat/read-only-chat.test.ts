/**
 * Sharing a conversation read-only, on screen: the reader's chat says whose it
 * is and lets them stop following; the owner's dialog lists who reads it and
 * who could, and each gesture goes to the daemon's route. Sharing is offered
 * only with a plan that carries several accounts.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { waitUntil } from '../../lib/test-wait';
import { isOwnerOnlyCard, missionAccessOf, parseSharedMissions, parseShareGrants, sharingAvailable } from '@/lib/mission-sharing';
import type { PublicLicense } from '@/lib/license';

const licence = (over: Partial<PublicLicense> = {}): PublicLicense => ({
  status: 'valid', reason: null, edition: 'expert', plan: 'Pro', lifetime: false, expiresAt: null,
  subscriptionExpiresAt: null, paymentStatus: 'active', offlineSince: null, users: 5, ...over,
});

test('a conversation is read-only only when the daemon says so', () => {
  assert.equal(missionAccessOf({ access: 'read' }), 'read');
  assert.equal(missionAccessOf({ access: 'control' }), 'control');
  assert.equal(missionAccessOf({}), 'control', 'a daemon older than the field: every conversation is the person\'s own');
  assert.equal(missionAccessOf(null), 'control');
});

test('sharing is offered with several accounts, never on Free or an unknown licence', () => {
  assert.equal(sharingAvailable(licence()), true);
  assert.equal(sharingAvailable(licence({ users: null })), true, 'no limit on accounts');
  assert.equal(sharingAvailable(licence({ users: 1 })), false);
  assert.equal(sharingAvailable(licence({ localFree: true })), false);
  assert.equal(sharingAvailable(licence({ capabilities: { version: 1, plugins: 'extensible', accounts: 'single-superadmin' } })), false);
  assert.equal(sharingAvailable(licence({ status: 'unlicensed' })), false);
  assert.equal(sharingAvailable(null), false);
});

test('a reader never sees the cards only the owner answers', () => {
  assert.equal(isOwnerOnlyCard({ role: 'permission' }), true);
  assert.equal(isOwnerOnlyCard({ role: 'assistant', elicitation: {} }), true);
  assert.equal(isOwnerOnlyCard({ role: 'assistant', secretRequest: {} }), true);
  assert.equal(isOwnerOnlyCard({ role: 'assistant' }), false);
  assert.equal(isOwnerOnlyCard({ role: 'user' }), false);
});

test('the daemon\'s lists are read as far as they are well formed', () => {
  assert.deepEqual(parseShareGrants({ shares: [{ user_id: 'u2', name: 'Bea', granted_at: 7 }, { name: 'no id' }, null] }), [
    { user_id: 'u2', name: 'Bea', granted_at: 7 },
  ]);
  assert.deepEqual(parseShareGrants(null), []);
  const shared = parseSharedMissions({ missions: [
    { id: 'm1', agent_name: 'lib.coder', title: ' ', status: 'running', started_at: 1, ended_at: null, owner: { id: 'u1', name: 'Ana' }, shared_at: 9, access: 'read' },
    { id: 'm2' },
  ] });
  assert.equal(shared.length, 1);
  assert.equal(shared[0]!.title, null, 'a blank title is no title');
  assert.equal(shared[0]!.owner.name, 'Ana');
});

type Call = { method: string; url: string };

async function mount(ctx: TestContext, answers: Record<string, unknown>) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'ResizeObserver', 'DOMRect', 'NodeFilter', 'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'HTMLInputElement']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key) ?? class {});
  }
  const calls: Call[] = [];
  install('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url });
    const key = `${method} ${url}`;
    return new Response(JSON.stringify(key in answers ? answers[key] : {}), { status: 200 });
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const { ReadOnlyChatBar } = await import('@/plugins-client/missions/sharing/read-only-bar');
  const { MissionShareDialog } = await import('@/plugins-client/missions/sharing/share-dialog');
  const undo = [
    slots.register({ slot: slots.CHAT_READ_ONLY_SLOT, pluginId: '@timon/missions', fallback: true }, ReadOnlyChatBar),
    slots.register({ slot: slots.MISSION_SHARE_SLOT, pluginId: '@timon/missions', fallback: true }, MissionShareDialog),
  ];
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    // Requests and timers still in flight dispatch on the window: let them land
    // while jsdom's Event classes are still the globals, then close the window.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    for (const u of undo) u();
    slots.resetSlotsForTests();
    dom.window.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  return { root, act, until, calls, React };
}

const ME = { user: { id: 'u-me', name: 'Me', email: 'me@example.test', avatar_url: null }, needsSetup: false, prefs: {}, can: {} };

test('the reader\'s bar names the owner and leaving removes the conversation from their list', async (t) => {
  const w = await mount(t, { 'GET /api/ui/auth/me': ME, 'DELETE /api/ui/missions/m1/shares/u-me': { ok: true, mission_id: 'm1' } });
  const { ChatReadOnlySlot } = await import('./read-only-chat');
  let left = 0;
  await w.act(() => {
    w.root.render(w.React.createElement(ChatReadOnlySlot, { missionId: 'm1', owner: { id: 'u1', name: 'Ana', avatar_url: null }, onLeft: () => { left += 1; } }));
  });
  const text = () => document.body.textContent ?? '';
  assert.match(text(), /Read-only/);
  assert.match(text(), /shared by Ana/);
  assert.doesNotMatch(text(), /missionSharing\./, 'unresolved i18n key');
  assert.equal(document.querySelector('textarea'), null, 'no composer');
  await w.until(() => w.calls.some((c) => c.url === '/api/ui/auth/me'), 'the account to be read');
  const button = Array.from(document.querySelectorAll('button')).find((b) => /Stop following/.test(b.textContent ?? ''))!;
  await w.act(() => { button.click(); });
  await w.until(() => left === 1, 'the page to leave the conversation');
  assert.ok(w.calls.some((c) => c.method === 'DELETE' && c.url === '/api/ui/missions/m1/shares/u-me'));
});

test('the owner\'s dialog lists who reads and who could, and each gesture hits its route', async (t) => {
  const w = await mount(t, {
    'GET /api/ui/missions/m1/shares': { shares: [{ user_id: 'u2', name: 'Bea', granted_at: 1 }] },
    'GET /api/ui/missions/m1/share-candidates': { candidates: [{ id: 'u3', name: 'Cal' }] },
    'PUT /api/ui/missions/m1/shares/u3': { ok: true, shares: [{ user_id: 'u2', name: 'Bea', granted_at: 1 }, { user_id: 'u3', name: 'Cal', granted_at: 2 }] },
    'DELETE /api/ui/missions/m1/shares/u2': { ok: true, shares: [{ user_id: 'u3', name: 'Cal', granted_at: 2 }] },
  });
  const { MissionShareSlot } = await import('./mission-share');
  let closed = 0;
  await w.act(() => {
    w.root.render(w.React.createElement(MissionShareSlot, { missionId: 'm1', title: 'Quarterly report', onClose: () => { closed += 1; } }));
  });
  await w.until(() => (document.body.textContent ?? '').includes('Bea'), 'the shares to load');
  const text = () => document.body.textContent ?? '';
  assert.match(text(), /Share this conversation/);
  assert.match(text(), /Quarterly report/);
  assert.match(text(), /Cal/);
  assert.doesNotMatch(text(), /missionSharing\./, 'unresolved i18n key');

  const share = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Share')!;
  await w.act(() => { share.click(); });
  await w.until(() => w.calls.some((c) => c.method === 'PUT'), 'the share to go out');
  await w.until(() => !Array.from(document.querySelectorAll('button')).some((b) => b.textContent === 'Share'), 'Cal to move to the shared card');
  assert.match(text(), /No other account can read this conversation/);

  const withdraw = document.querySelector<HTMLButtonElement>('button[aria-label="Stop sharing with Bea"]')!;
  await w.act(() => { withdraw.click(); });
  await w.until(() => w.calls.some((c) => c.method === 'DELETE'), 'the withdrawal to go out');
  await w.until(() => !document.querySelector('button[aria-label="Stop sharing with Bea"]'), 'Bea to leave the shared card');

  await w.act(() => { document.querySelector<HTMLButtonElement>('[data-share-done]')!.click(); });
  assert.equal(closed, 1);
});
