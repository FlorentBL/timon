import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from '@/lib/test-wait';

/**
 * The card of a canvas node, driven the way a mouse drives it: rest on the
 * node, leave it, cross the gap (slowly, and slanting under a card whose
 * bottom sits at the node's centre), work in the card, leave both. The page
 * geometry is stubbed: jsdom lays nothing out.
 */
test('a hovered card survives the way from the node to it and closes once the pointer left both', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><div id="outside"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('CSS', { escape: (value: string) => value });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async () => Response.json({}, { status: 404 }));

  // Layout: a 1200×800 canvas, discs of radius 20, a card of 288×300 placed where the host writes it.
  const CARD = { width: 288, height: 300 };
  const discs = new Map<string, { cx: number; cy: number }>([['left', { cx: 300, cy: 400 }], ['right', { cx: 1150, cy: 400 }]]);
  const proto = dom.window.Element.prototype;
  const htmlProto = dom.window.HTMLElement.prototype;
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() { return this; } }) as DOMRect;
  const originalRect = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: Element) {
    if (this.matches('[data-agents-node-card]')) {
      const style = (this as HTMLElement).style;
      return rect(parseFloat(style.left) || 0, parseFloat(style.top) || 0, CARD.width, CARD.height);
    }
    if (this.matches('circle.node-core')) {
      const at = discs.get(this.closest('g.node')?.getAttribute('data-id') ?? '');
      if (at) return rect(at.cx - 20, at.cy - 20, 40, 40);
    }
    if (this.id === 'area') return rect(0, 0, 1200, 800);
    return rect(0, 0, 0, 0);
  };
  const size = (key: 'offsetWidth' | 'offsetHeight', value: number) => {
    const before = Object.getOwnPropertyDescriptor(htmlProto, key);
    Object.defineProperty(htmlProto, key, {
      configurable: true,
      get(this: HTMLElement) { return this.matches('[data-agents-node-card]') ? value : 0; },
    });
    return () => { if (before) Object.defineProperty(htmlProto, key, before); };
  };
  const restoreWidth = size('offsetWidth', CARD.width);
  const restoreHeight = size('offsetHeight', CARD.height);

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { register, resetSlotsForTests } = await import('@/lib/plugin-host/slots');
  resetSlotsForTests();
  const { AGENTS_NODE_CARD_SLOT, useAgentNodeCard } = await import('@/lib/agents-node-card');
  const { NodeCardHost } = await import('./node-card-host');
  type Controller = import('./node-card-host').NodeCardController;
  type Subject = import('./node-card-host').NodeCardSubject;

  const h = React.createElement;
  let clicks = 0;
  /** What the occupant was last given: the picker's popup is a portal outside the card, so it lets go from here. */
  let given: import('@/lib/agents-node-card').AgentNodeCard | null = null;
  const layout = register({ slot: 'root', pluginId: 'layout', children: { [AGENTS_NODE_CARD_SLOT]: 'single' } }, () => null);
  const occupant = register({ slot: AGENTS_NODE_CARD_SLOT, pluginId: 'test-card' }, () => {
    const card = useAgentNodeCard();
    given = card;
    if (!card) return null;
    return h('div', null,
      h('button', { type: 'button', 'data-test': 'action', onClick: () => { clicks += 1; } }, card.agent.label),
      h('button', { type: 'button', 'data-test': 'picker', onClick: () => card.keepOpen(true) }, 'model'));
  });

  const subject = (id: string): Subject => ({
    reasoningEffort: null,
    agent: {
      name: id, label: id, role: null, backend: null, model: null, main: false, project: null, workspace: null,
      state: 'idle', mission: null, face: { emoji: null, color: null, iconUrl: null },
    },
  });
  const controller: { current: Controller | null } = { current: null };
  const stageRef: { current: SVGSVGElement | null } = { current: null };
  function Stage() {
    return h('div', { id: 'area' },
      h('svg', { ref: (el: SVGSVGElement | null) => { stageRef.current = el; } },
        ...[...discs.keys()].map((id) => h('g', { key: id, className: 'node', 'data-id': id, tabIndex: 0 }, h('circle', { className: 'node-core', r: 20 })))),
      h(NodeCardHost, { controller, stageRef, describe: (id: string) => (discs.has(id) ? subject(id) : null), reload: () => {} }));
  }
  const router = { back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace() {} };
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(h(AppRouterContext.Provider, { value: router as never }, h(Stage)));
  });

  t.after(async () => {
    await React.act(async () => root.unmount());
    occupant(); layout();
    proto.getBoundingClientRect = originalRect;
    restoreWidth(); restoreHeight();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const act = (fn: () => void) => React.act(async () => { fn(); });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const pause = (ms: number) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  const card = () => document.querySelector<HTMLElement>('[data-agents-node-card]');
  const open = () => !!card() && card()!.style.visibility === 'visible';
  const svg = () => stageRef.current!;
  const outside = document.getElementById('outside')!;
  const node = (id: string) => svg().querySelector<SVGGElement>(`g.node[data-id="${id}"]`)!;
  const pointer = (type: string, init: PointerEventInit = {}) => new dom.window.PointerEvent(type, { bubbles: true, pointerType: 'mouse', ...init });
  /** A mouse move to (x, y) over `over`, which is what the page would hit there. */
  const move = (x: number, y: number, over: Element) => act(() => { over.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y })); });
  /** The boundary events of a mouse going from `from` to `to`, as the browser sends them (jsdom reads `:hover` off the mouse ones). */
  const cross = (from: Element, to: Element) => act(() => {
    from.dispatchEvent(pointer('pointerout', { relatedTarget: to }));
    to.dispatchEvent(pointer('pointerover', { relatedTarget: from }));
    from.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: to }));
    to.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true, relatedTarget: from }));
  });
  const rest = async (id: string) => {
    await act(() => controller.current!.hover(id));
    await until(open, `the card of ${id} to open`);
  };
  const reset = async () => {
    await act(() => controller.current!.close());
    await until(() => !card(), 'the card to close');
  };

  // 1. Card on the right: its bottom sits at the node's centre. The hand
  //    leaves the node, crawls through the gap and slants under the card
  //    for longer than the close delay, then rises into it.
  await rest('left');
  assert.equal(card()!.dataset.side, 'top-right');
  const right = card()!.getBoundingClientRect();
  assert.equal(right.left, 330);
  assert.equal(right.bottom, 400);
  await act(() => controller.current!.leave('left'));
  for (const [x, y] of [[323, 405], [334, 410], [360, 412], [420, 410]] as const) {
    await move(x, y, svg());
    await pause(150);
    assert.ok(open(), `the card stays while the pointer is on its way (${x}, ${y})`);
  }
  const action = card()!.querySelector<HTMLButtonElement>('[data-test="action"]')!;
  await cross(svg(), action);
  await move(420, 380, action);
  await pause(400);
  assert.ok(open(), 'the card stays once the pointer is on it');
  // A click leaves the focus on the button it pressed (jsdom never calls it `:focus-visible`, like a mouse).
  await act(() => { action.focus(); action.click(); });
  assert.equal(clicks, 1, 'its actions answer');
  assert.ok(open());

  // Leaving the card for the open canvas closes it, the clicked button's focus notwithstanding.
  await cross(action, outside);
  await move(900, 700, outside);
  await until(() => !card(), 'the card to close once the pointer left the node and the card');

  // 2. Card on the left, near the right edge: same way, mirrored.
  await rest('right');
  assert.equal(card()!.dataset.side, 'top-left');
  assert.equal(card()!.getBoundingClientRect().right, 1120);
  await act(() => controller.current!.leave('right'));
  for (const [x, y] of [[1127, 405], [1110, 412], [1060, 410]] as const) {
    await move(x, y, svg());
    await pause(150);
    assert.ok(open(), `the left card stays on the way (${x}, ${y})`);
  }
  const leftAction = card()!.querySelector<HTMLButtonElement>('[data-test="action"]')!;
  await cross(svg(), leftAction);
  await move(1000, 300, leftAction);
  await pause(400);
  assert.ok(open(), 'the left card stays once the pointer is on it');
  // Back across the way to its node: still open.
  await cross(leftAction, svg());
  await move(1125, 402, svg());
  await act(() => controller.current!.hover('right'));
  await pause(400);
  assert.ok(open(), 'the way back to the node keeps the card');
  await act(() => controller.current!.leave('right'));
  await move(1190, 420, svg());
  await until(() => !card(), 'the card to close when the pointer leaves the node away from it');

  // 2b. Straight from one node to another: the browser sends the move after
  //     the second node's `hover` switched the card, before React rendered.
  await rest('left');
  await act(() => {
    controller.current!.leave('left');
    controller.current!.hover('right');
    node('right').querySelector('circle')!.dispatchEvent(pointer('pointermove', { clientX: 1150, clientY: 400 }));
  });
  await pause(450);
  assert.ok(open(), 'the card moved to the second node stays while the pointer rests on it');
  assert.equal(card()!.getAttribute('aria-label')?.includes('right'), true);
  await reset();

  // 2c. A jump straight onto the card, then a click on its model picker
  //     without another move. React reads the card's `pointerenter` off
  //     `pointerout`, so the node's native `pointerleave` (D3) comes after
  //     it and starts the close clock while the pointer already rests on
  //     the card; the picker it opens must not be closed by that clock.
  await rest('left');
  const jumpPicker = card()!.querySelector<HTMLButtonElement>('[data-test="picker"]')!;
  await act(() => {
    const circle = node('left').querySelector('circle')!;
    circle.dispatchEvent(pointer('pointerout', { relatedTarget: jumpPicker }));
    jumpPicker.dispatchEvent(pointer('pointerover', { relatedTarget: circle }));
    controller.current!.leave('left');
    circle.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true, relatedTarget: jumpPicker }));
    jumpPicker.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true, relatedTarget: circle }));
  });
  await pause(450);
  assert.ok(open(), 'a pointer resting on the card keeps it, with no move after the jump');
  await act(() => controller.current!.leave('left'));
  await act(() => jumpPicker.click());
  await pause(450);
  assert.ok(open(), 'a clock started before the picker opened does not close the card under it');
  await act(() => given!.keepOpen(false));
  await reset();

  // 3. Leaving the node away from its card closes it after the delay.
  await rest('left');
  await act(() => controller.current!.leave('left'));
  await move(250, 400, svg());
  await until(() => !card(), 'the card to close when the pointer heads away');

  // 4. The model picker holds the card wherever the pointer goes, until it closes.
  await rest('left');
  await act(() => controller.current!.leave('left'));
  await move(420, 380, card()!);
  const picker = card()!.querySelector<HTMLButtonElement>('[data-test="picker"]')!;
  await act(() => picker.click());
  await cross(picker, outside);
  await move(900, 700, outside);
  await pause(450);
  assert.ok(open(), 'the picker holds the card');
  // Picked: the pointer is elsewhere, so the card goes.
  await act(() => given!.keepOpen(false));
  await until(() => !card(), 'the card to close once the picker let go with the pointer away');

  // 5. A tapped card ignores the mouse's way and closes on a second tap.
  await act(() => controller.current!.tap('left'));
  await until(open, 'the tapped card to open');
  await move(900, 700, outside);
  await pause(450);
  assert.ok(open(), 'a tapped card is not closed by a mouse elsewhere');
  await act(() => controller.current!.tap('left'));
  await until(() => !card(), 'a second tap to close it');

  // 6. Keyboard: Escape closes and gives the focus back to the node, without reopening.
  node('left').focus();
  await act(() => controller.current!.focus('left'));
  await until(open, 'the card to open for the keyboard');
  assert.ok(controller.current!.enter('left'), 'Tab walks into the card');
  assert.ok(card()!.contains(document.activeElement));
  await act(() => { document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await until(() => !card(), 'Escape to close the card');
  assert.ok(document.activeElement === node('left'), 'the focus is back on the node');
  await act(() => controller.current!.focus('left'));
  await pause(400);
  assert.ok(!card(), 'the focus given back does not reopen the card');

  // 7. A drag holds every card shut until it ends.
  await act(() => controller.current!.suspend());
  await act(() => controller.current!.hover('left'));
  await pause(400);
  assert.ok(!card(), 'no card while a node is dragged');
  await act(() => controller.current!.resume());
  await rest('left');
  await reset();
});
