import assert from 'node:assert/strict';
import test from 'node:test';

test('the page menu shares its actions across triggers and leaves local menus alone', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/agents' });
  const React = await import('react');
  const globals = { window: dom.window, document: dom.window.document, Node: dom.window.Node, Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement, navigator: dom.window.navigator, React, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { createPortal } = await import('react-dom');
  const { register } = await import('@/lib/plugin-host/slots');
  const { AGENTS_ACTION_MENU_SLOT, AGENTS_ACTION_SLOT, useAgentsActionMenu } = await import('@/lib/agents-actions');
  const { AgentsActionMenuHost } = await import('./agents-action-menu');
  const { ProductAgentsActionMenu } = await import('@/plugins-client/agents-action-menu');
  const { onNodeKey } = await import('./canvas-node-keys');
  const { AgentsRailFrame } = await import('./agents-widget-rails');
  const root = createRoot(document.getElementById('root')!);
  const h = React.createElement;
  const act = (fn: () => void) => React.act(async () => { fn(); });
  const seen: string[] = [];
  function PluginItem() {
    const context = useAgentsActionMenu();
    const [dialog, setDialog] = React.useState(false);
    return h(React.Fragment, null,
      h('button', { role: 'menuitem', tabIndex: -1, onClick: () => setDialog(true) }, 'Plugin action'),
      dialog && createPortal(h('div', { role: 'dialog', 'data-menu-open': context?.open }, 'Plugin dialog'), document.body),
    );
  }
  const layout = register({ slot: 'root', pluginId: 'layout', children: {
    [AGENTS_ACTION_MENU_SLOT]: 'single', [AGENTS_ACTION_SLOT]: 'list', 'agents.toolbar': 'list',
  } }, () => null);
  const fallback = register({ slot: AGENTS_ACTION_MENU_SLOT, pluginId: 'product', fallback: true }, ProductAgentsActionMenu);
  const plugin = register({ slot: AGENTS_ACTION_SLOT, pluginId: 'test-plugin' }, PluginItem);
  const legacy = register({ slot: 'agents.toolbar', pluginId: 'old-plugin' }, () => h('button', null, 'Legacy action'));
  t.after(async () => {
    await act(() => root.unmount());
    legacy(); plugin(); fallback(); layout();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  // jsdom has no layout. Only the visible menu choices get a rectangle.
  dom.window.HTMLElement.prototype.getClientRects = function getRects() {
    return (this.closest('[hidden]') ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
  };
  await act(() => root.render(h(AgentsActionMenuHost, {
    canOpenOrganization: true, run: (action: string) => { seen.push(action); },
    children: h('div', { id: 'background' }, h('input'),
      h('div', { id: 'node', onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); seen.push('node'); } }),
      h('article', { 'data-agents-context-local': true }),
      // A canvas node binds its keys natively, as the D3 join does.
      h('div', { id: 'canvas-node', tabIndex: 0, ref: (el: HTMLDivElement | null) => {
        el?.addEventListener('keydown', (event) => onNodeKey(event, el, {
          menu: (x, y) => { seen.push(`node-menu ${x},${y}`); }, open: () => { seen.push('chat'); },
        }));
      } }),
      h(AgentsRailFrame, { id: 'agents.right.widget', side: 'right', narrow: false, children: h('section', { className: 'nr-card' }, 'Card') })),
  })));
  const find = <E extends HTMLElement>(selector: string) => document.querySelector<E>(selector)!;
  const plus = find<HTMLButtonElement>('[data-agents-actions-trigger]');
  const menu = () => find<HTMLDivElement>('[role="menu"]');
  const context = async (selector: string) => {
    const event = new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 100 });
    await act(() => { find(selector).dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const key = (target: EventTarget, value: string, shiftKey = false) => act(() => {
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }));
  });

  await act(() => plus.click());
  const sharedMenu = menu();
  assert.equal(document.activeElement, sharedMenu.querySelector('[role="menuitem"]'));
  // The picto reads the entry's state: the entry is a group, the picto hands its colour over.
  const firstItem = sharedMenu.querySelector<HTMLElement>('[role="menuitem"]')!;
  assert.ok(firstItem.classList.contains('group'));
  const picto = firstItem.querySelector<HTMLElement>('span[aria-hidden="true"]')!;
  assert.ok(picto.querySelector('svg'));
  for (const variant of ['group-hover:text-current', 'group-focus:text-current']) assert.ok(picto.classList.contains(variant), variant);
  // The mouse moves the focus: the hovered entry is the only highlighted one.
  const entries = Array.from(sharedMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const pointerMove = (target: HTMLElement, pointerType: string) => act(() => {
    const event = new dom.window.MouseEvent('pointermove', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    target.dispatchEvent(event);
  });
  await pointerMove(entries[2]!.querySelector('svg')!.parentElement!, 'mouse');
  assert.equal(document.activeElement, entries[2]);
  await pointerMove(entries[3]!, 'touch');
  assert.equal(document.activeElement, entries[2]);
  await pointerMove(firstItem, 'mouse');
  assert.equal(document.activeElement, firstItem);
  await key(document.activeElement!, 'ArrowDown');
  await act(() => (document.activeElement as HTMLElement).click());
  assert.deepEqual(seen, ['agent']);
  assert.ok(sharedMenu.hidden);
  assert.equal(document.activeElement, plus);

  assert.equal(await context('input'), false);
  assert.equal(await context('article'), false);
  assert.equal(await context('#node'), true);
  assert.ok(sharedMenu.hidden);
  assert.deepEqual(seen, ['agent', 'node']);
  assert.equal(await context('#background'), true);
  assert.equal(menu(), sharedMenu);
  assert.equal(menu().style.left, '90px');
  await key(document.activeElement!, 'Escape');
  assert.ok(sharedMenu.hidden);

  await key(plus, 'F10', true);
  assert.ok(!sharedMenu.hidden);
  await key(document.activeElement!, 'End');
  assert.equal(document.activeElement?.textContent, 'Legacy action');
  await key(document.activeElement!, 'ArrowUp');
  assert.equal(document.activeElement?.textContent, 'Plugin action');
  await act(() => (document.activeElement as HTMLElement).click());
  assert.equal(find('[role="dialog"]').dataset.menuOpen, 'false');
  assert.ok(sharedMenu.hidden);

  // A focused canvas node opens its own menu, under it, not the page's.
  const canvasNode = find<HTMLDivElement>('#canvas-node');
  canvasNode.getBoundingClientRect = () => ({ left: 40, top: 60, right: 80, bottom: 100, width: 40, height: 40, x: 40, y: 60, toJSON: () => ({}) });
  canvasNode.focus();
  await key(canvasNode, 'F10', true);
  await key(canvasNode, 'ContextMenu');
  assert.ok(sharedMenu.hidden);
  await key(canvasNode, 'Enter');
  assert.deepEqual(seen.slice(-3), ['node-menu 60,100', 'node-menu 60,100', 'chat']);

  // A right click on a rail's widget card keeps the browser's menu.
  assert.equal(await context('.nr-card'), false);
  assert.ok(sharedMenu.hidden);
});
