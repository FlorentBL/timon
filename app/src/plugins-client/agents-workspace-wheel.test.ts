/**
 * The product's workspace wheel, as a user drives it: the arrows turn it and
 * the card it stops on is chosen, a click centres and chooses, the "+" card
 * creates, the pencil edits, the cards are lowered to their tops and raised
 * again, and a swipe up or down does it on a touch screen without turning.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AgentsWorkspaceChoice } from '@/lib/agents-workspace-selector';

const choice = (key: string, name: string, extra: Partial<AgentsWorkspaceChoice> = {}): AgentsWorkspaceChoice => ({
  key, kind: 'workspace', name, color: '#3366ff', projects: 2, agents: 3, members: [`${key}.lead`, `${key}.coder`], ...extra,
});

const CHOICES: AgentsWorkspaceChoice[] = [
  choice('*', 'All workspaces', { kind: 'all', color: null }),
  choice('sales', 'Sales'),
  choice('studio', 'Studio'),
  choice('lab', 'Lab', { members: [] }),
  choice('-', 'No workspace', { kind: 'unassigned', color: null }),
];

async function mount(ctx: TestContext, options: { choices?: AgentsWorkspaceChoice[]; canManage?: boolean; active?: string } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, Reflect.get(dom.window, key));
  }
  install('window', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // No daemon behind the test: the faces fall back on initials.
  install('fetch', async () => ({ ok: false, json: async () => ({}) }));
  // jsdom has no layout: the wheel is given the width of a wide dock.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 540 });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { AgentsWorkspaceSelectorContext } = await import('@/lib/agents-workspace-selector');
  const { ProductWorkspaceWheel } = await import('./agents-workspace-wheel');
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const seen: string[] = [];
  let setActive: (key: string) => void = () => {};
  function Page() {
    const [active, set] = React.useState(options.active ?? '*');
    setActive = set;
    return React.createElement(AgentsWorkspaceSelectorContext.Provider, {
      value: {
        workspaces: options.choices ?? CHOICES,
        active,
        select: (key: string) => { seen.push(`select ${key}`); set(key); },
        canManage: options.canManage ?? true,
        create: () => { seen.push('create'); },
        edit: (key: string) => { seen.push(`edit ${key}`); },
      },
    }, React.createElement(ProductWorkspaceWheel));
  }
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await act(() => root.render(React.createElement(Page)));
  /** Lets the wheel turn and come to rest. */
  const rest = (ms = 700) => act(() => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const card = (key: string) => host.querySelector<HTMLElement>(`[data-wheel-card="${key}"]`);
  const centred = () => host.querySelector<HTMLElement>('[data-wheel-card][data-centre]')?.dataset.wheelCard ?? null;
  const press = (key: string, target: Element | null = host.querySelector('[data-wheel-card][data-centre]')) => act(() => {
    target!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  const click = (el: Element | null) => act(() => {
    el!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
  /** A pointer's press, run and release, by steps of `[dx, dy]` from where it went down. */
  const swipe = (el: Element | null, steps: Array<[number, number]>, pointerType = 'touch') => act(() => {
    const fire = (type: string, x: number, y: number) => {
      el!.dispatchEvent(new dom.window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, pointerType, clientX: 200 + x, clientY: 300 + y }));
    };
    fire('pointerdown', 0, 0);
    for (const [x, y] of steps) fire('pointermove', x, y);
    const [x, y] = steps.at(-1) ?? [0, 0];
    fire('pointerup', x, y);
  });
  return { dom, host, act, rest, card, centred, press, click, swipe, seen, activate: (key: string) => act(() => setActive(key)) };
}

test('the wheel opens on the workspace in force, its neighbours fanned on both sides', async (t) => {
  const { host, card, centred } = await mount(t, { active: 'sales' });
  assert.equal(centred(), 'sales');
  assert.equal(card('sales')!.getAttribute('aria-pressed'), 'true');
  assert.equal(card('*')!.getAttribute('aria-pressed'), 'false');
  assert.equal(card('sales')!.tabIndex, 0);
  assert.equal(card('studio')!.tabIndex, -1, 'the arrows, not Tab, reach the other cards');
  assert.match(card('sales')!.getAttribute('aria-label') ?? '', /Sales: 2 projects, 3 agents/);
  // The ring closes: the last card stands left of the first.
  const shown = Array.from(host.querySelectorAll<HTMLElement>('[data-wheel-card]'), (el) => el.dataset.wheelCard);
  assert.deepEqual(shown.sort(), ['*', '+', '-', 'lab', 'sales', 'studio'].sort());
  const slot = card('sales')!.parentElement!;
  assert.match(slot.style.transform, /rotate\(0\.00deg\) scale\(1\.000\)/);
  assert.match(card('studio')!.parentElement!.style.transform, /rotate\(6\.00deg\)/);
  assert.match(card('*')!.parentElement!.style.transform, /rotate\(-6\.00deg\)/);
});

test('the arrows turn the wheel and the card it stops on is chosen, round the end and back', async (t) => {
  const { centred, press, rest, seen } = await mount(t);
  assert.equal(centred(), '*');
  await press('ArrowRight');
  await rest();
  assert.equal(centred(), 'sales');
  assert.deepEqual(seen, ['select sales']);
  // Three quick presses are one choice, not three.
  await press('ArrowRight');
  await press('ArrowRight');
  await press('ArrowRight');
  await rest();
  assert.equal(centred(), '-');
  assert.deepEqual(seen, ['select sales', 'select -']);
  // Past the last card comes the "+" card, which is not a workspace, then the first again.
  await press('ArrowRight');
  await rest();
  assert.equal(centred(), '+');
  assert.deepEqual(seen, ['select sales', 'select -']);
  await press('ArrowRight');
  await rest();
  assert.equal(centred(), '*');
  assert.deepEqual(seen, ['select sales', 'select -', 'select *']);
  await press('ArrowLeft');
  await press('ArrowLeft');
  await rest();
  assert.equal(centred(), '-');
  await press('Home');
  await rest();
  assert.equal(centred(), '*');
});

test('a click centres a card and chooses it at once; the "+" card creates, the pencil edits', async (t) => {
  const { host, card, centred, click, rest, seen } = await mount(t);
  await click(card('studio'));
  assert.deepEqual(seen, ['select studio']);
  await rest();
  assert.equal(centred(), 'studio');
  assert.equal(card('studio')!.getAttribute('aria-pressed'), 'true');
  await click(host.querySelector('[aria-label="Edit Studio"]'));
  assert.deepEqual(seen, ['select studio', 'edit studio']);
  // The pencil is a workspace's: neither "All workspaces" nor "No workspace" can be edited.
  assert.equal(host.querySelectorAll('[aria-label="Edit All workspaces"]').length, 0);
  await click(card('lab'));
  await rest();
  await click(card('-'));
  await rest();
  await click(card('+'));
  await rest();
  assert.equal(seen.at(-1), 'create');
  assert.equal(centred(), '+');
  assert.equal(card('-')!.getAttribute('aria-pressed'), 'true', 'the workspace in force stays the one chosen last');
});

test('the pencil of a side card edits it without turning the wheel or choosing it', async (t) => {
  const { dom, host, card, centred, click, rest, seen } = await mount(t, { active: 'sales' });
  const pencil = host.querySelector<HTMLElement>('[data-wheel-edit="studio"]')!;
  assert.equal(pencil.getAttribute('aria-label'), 'Edit Studio');
  assert.equal(pencil.getAttribute('title'), 'Edit Studio');
  assert.equal(pencil.tabIndex, -1, 'only the centred card\'s pencil is in the tab order');
  // It stands beside the card, not inside it: its click never reaches the card's button.
  assert.equal(card('studio')!.contains(pencil), false);
  assert.equal(pencil.parentElement, card('studio')!.parentElement);
  // A press that starts on the pencil and moves is not a drag of the wheel.
  const Pointer = dom.window.MouseEvent;
  for (const [type, x] of [['pointerdown', 100], ['pointermove', 20], ['pointerup', 20]] as const) {
    const event = new Pointer(type, { bubbles: true, cancelable: true, button: 0, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    pencil.dispatchEvent(event);
  }
  await click(pencil);
  await rest();
  assert.deepEqual(seen, ['edit studio']);
  assert.equal(centred(), 'sales');
  assert.equal(card('sales')!.getAttribute('aria-pressed'), 'true');
  assert.equal(host.querySelector<HTMLElement>('[data-wheel-edit="sales"]')!.tabIndex, 0);
});

test('a choice made elsewhere turns the wheel to it without choosing again', async (t) => {
  const { centred, activate, rest, seen } = await mount(t);
  await activate('lab');
  await rest();
  assert.equal(centred(), 'lab');
  assert.deepEqual(seen, []);
});

test('without the right to manage there is no "+" card and no pencil', async (t) => {
  const { host } = await mount(t, { canManage: false });
  assert.equal(host.querySelectorAll('[data-wheel-card="+"]').length, 0);
  assert.equal(host.querySelectorAll('[data-wheel-skip]').length, 0);
});

test('two cards still make a wheel, and one card stays put', async (t) => {
  const two = await mount(t, { choices: CHOICES.slice(0, 2), canManage: false });
  await two.press('ArrowRight');
  await two.rest();
  assert.equal(two.centred(), 'sales');
  await two.press('ArrowRight');
  await two.rest();
  assert.equal(two.centred(), '*');
  const centre = two.host.querySelector('[data-wheel-card][data-centre]')!;
  assert.equal(centre.parentElement!.getAttribute('aria-hidden'), null, 'the card at rest is never the second copy');
});

test('the chevron lowers the cards to their tops, keeps them working, and remembers it', async (t) => {
  const { dom, host, click, card, centred, press, rest, seen } = await mount(t, { active: 'studio' });
  const toggle = () => host.querySelector<HTMLElement>('[data-workspace-wheel-toggle]')!;
  const wheel = () => host.querySelector<HTMLElement>('[data-workspace-wheel]')!;
  const stage = () => host.querySelector<HTMLElement>('[role="group"]')!;
  assert.equal(toggle().getAttribute('aria-expanded'), 'true');
  assert.equal(stage().style.getPropertyValue('--wheel-sink'), '0px');
  await click(toggle());
  assert.equal(wheel().dataset.folded, '', 'lowered');
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');
  assert.match(toggle().getAttribute('aria-label') ?? '', /Studio/, 'the arrow names the workspace in force');
  assert.notEqual(stage().style.getPropertyValue('--wheel-sink'), '0px', 'the cards have sunk');
  assert.equal(centred(), 'studio', 'the cards are still there, the one in force in the middle');
  assert.equal(card('studio')!.getAttribute('aria-pressed'), 'true');
  assert.match(dom.window.localStorage.getItem('timon:agents-workspace-wheel') ?? JSON.stringify({ ...dom.window.localStorage }), /folded/);
  // Lowered, the tabs still choose and turn.
  await press('ArrowRight');
  await rest();
  assert.equal(centred(), 'lab');
  await click(card('studio'));
  await rest();
  assert.deepEqual(seen, ['select lab', 'select studio']);
  await click(toggle());
  assert.equal(wheel().dataset.folded, undefined, 'raised again');
  assert.equal(stage().style.getPropertyValue('--wheel-sink'), '0px');
});

test('a vertical swipe lowers and raises the cards without choosing; a sideways one still turns', async (t) => {
  const { host, card, centred, swipe, rest, seen } = await mount(t, { active: 'studio' });
  const folded = () => host.querySelector<HTMLElement>('[data-workspace-wheel]')!.dataset.folded !== undefined;
  // Down from a card, wavering a little sideways: the cards go down, the wheel does not turn.
  await swipe(card('studio'), [[2, 4], [5, 14], [7, 40]]);
  await rest();
  assert.equal(folded(), true);
  assert.equal(centred(), 'studio');
  assert.deepEqual(seen, [], 'no workspace is chosen by a vertical swipe');
  // Up from the visible top of a side card, then from the arrow: raised, still nothing chosen.
  await swipe(card('lab'), [[-1, -8], [-3, -45]]);
  await rest();
  assert.equal(folded(), false);
  assert.deepEqual(seen, []);
  await swipe(host.querySelector('[data-workspace-wheel-toggle]'), [[0, 10], [1, 36]]);
  assert.equal(folded(), true, 'a swipe that starts on the arrow counts too');
  // Too short a swipe puts the cards back where they were.
  await swipe(card('studio'), [[0, -8], [0, -12]]);
  assert.equal(folded(), true);
  // Sideways, the same finger turns the wheel and the card it stops on is chosen; the cards stay down.
  await swipe(card('studio'), [[-10, 2], [-40, 6], [-80, 8]]);
  await rest();
  assert.notEqual(centred(), 'studio');
  assert.equal(seen.length, 1);
  assert.equal(folded(), true);
  // A mouse never lowers the cards: up or down, it is a click or nothing.
  await swipe(card(centred()!), [[0, 20], [0, 60]], 'mouse');
  assert.equal(folded(), true);
  assert.equal(seen.length, 1);
});

test('lowered, the pencil cut off with the foot leaves the tab order and comes back once the foot shows', async (t) => {
  const { dom, host, click, card } = await mount(t, { active: 'studio' });
  const toggle = () => host.querySelector<HTMLElement>('[data-workspace-wheel-toggle]')!;
  const pencil = () => host.querySelector<HTMLElement>('[data-wheel-edit="studio"]');
  const reachable = (el: HTMLElement | null) => !!el && el.tabIndex >= 0 && !el.closest('[inert]') && !el.closest('[aria-hidden="true"]');
  assert.equal(reachable(pencil()), true, 'raised, the centred card\'s pencil is in the tab order');
  // The pencil has the focus when the cards go down: it hands it to its card instead of keeping it out of sight.
  pencil()!.focus();
  assert.equal(dom.window.document.activeElement, pencil());
  await click(toggle());
  assert.equal(reachable(pencil()), false, 'lowered, the pencil under the cut is out of the tab order and of the accessibility tree');
  assert.notEqual(dom.window.document.activeElement, pencil());
  assert.equal(dom.window.document.activeElement, card('studio'), 'the focus lands on the card, still visible');
  assert.equal(card('studio')!.tabIndex, 0, 'the card stays reachable');
  assert.equal(toggle().tabIndex, 0, 'and so does the chevron');
  await click(toggle());
  assert.equal(reachable(pencil()), true, 'raised again, the pencil is back');
});
