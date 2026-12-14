/**
 * The Agents page on a phone, as a user drives it: one bar at the foot of the
 * screen with the options button, the workspace chip and "+", the magnifier
 * floating over the "+"; the options menu holding the help, the canvas's
 * arrangements and its fit, never the views (chosen at the top); the chip
 * raising the workspace wheel in a drawer that a choice, Escape, a tap
 * outside, its close button or a swipe down closes, the focus back on the
 * chip each time; the magnifier raising the agent search in the same drawer.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ComponentType } from 'react';
import type { AgentsViewEntry } from '@/lib/agents-views';
import type { AgentsWorkspaceChoice } from '@/lib/agents-workspace-selector';

const entry = (key: string, label: string, extra: Partial<AgentsViewEntry> = {}): AgentsViewEntry => ({
  key, pluginId: 'product', label, icon: null, Icon: null, isDefault: false, Component: (() => null) as ComponentType, ...extra,
});

const STYLES = [entry('constellation', 'Constellation', { isDefault: true }), entry('circle', 'Circle'), entry('line', 'Line'), entry('orgchart', 'Org chart')];

const choice = (key: string, name: string, extra: Partial<AgentsWorkspaceChoice> = {}): AgentsWorkspaceChoice => ({
  key, kind: 'workspace', name, color: '#3366ff', projects: 2, agents: 3, members: [], ...extra,
});
const CHOICES = [choice('*', 'All workspaces', { kind: 'all', color: null }), choice('sales', 'Sales'), choice('studio', 'Studio')];

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><div id="outside"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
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
  // The agent search reads the daemon's lists; nothing else here does.
  const SERVED: Record<string, unknown> = {
    '/api/ui/agents': { agents: [
      { name: 'main', main: true },
      { name: 'elodie-coder', display_name: 'Élodie', project: 'shop' }, // french-ok: an accented name, what the folding is tested on
      { name: 'sales-lead' },
      { name: 'bob', project: 'site' },
    ] },
    '/api/ui/projects': { projects: [{ slug: 'shop', name: 'Shop', color: '#ff0000' }, { slug: 'site', name: 'Site' }] },
    '/api/ui/workspaces': { workspaces: [{ slug: 'sales', name: 'Sales', color: '#3366ff', lead_agent: 'sales-lead', projects: ['shop'] }] },
    '/api/ui/agents/active': { agents: [{ name: 'bob', state: 'thinking' }] },
  };
  install('fetch', async (url: string) => (url in SERVED
    ? { ok: true, json: async () => SERVED[url] }
    : { ok: false, json: async () => ({}) }));
  // jsdom has no layout: the drawer is a phone's width, and what is not hidden has a box.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 390 });
  dom.window.HTMLElement.prototype.getClientRects = function getRects() {
    return (this.closest('[hidden]') ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
  };
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { createPortal } = await import('react-dom');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { register } = await import('@/lib/plugin-host/slots');
  const { AGENTS_WORKSPACE_SELECTOR_SLOT } = await import('@/lib/agents-workspace-selector');
  const { AGENTS_ACTION_MENU_SLOT, AGENTS_ACTION_SLOT } = await import('@/lib/agents-actions');
  const { ProductWorkspaceWheel } = await import('@/plugins-client/agents-workspace-wheel');
  const { ProductAgentsActionMenu } = await import('@/plugins-client/agents-action-menu');
  const { MenuActionItem } = await import('@/components/ui/menu-action-item');
  const { AgentsMobileBarContext, AgentsMobileBarView, useAgentsMobileBar } = await import('./agents-mobile-bar');
  const { AgentsActionMenuHost } = await import('./agents-action-menu');
  const { AGENTS_HELP_ITEM_SLOT } = await import('./agents-help');
  const { WorkspaceSheetChip } = await import('./workspace-sheet');
  const { CanvasArrangementMenuItems } = await import('./canvas-arrangement-bar');
  const { AgentsSearch } = await import('./agents-search');

  const h = React.createElement;
  const seen: string[] = [];
  const layout = register({ slot: 'root', pluginId: 'layout', children: {
    [AGENTS_WORKSPACE_SELECTOR_SLOT]: 'single', [AGENTS_ACTION_MENU_SLOT]: 'single', [AGENTS_ACTION_SLOT]: 'list',
    'agents.toolbar': 'list', [AGENTS_HELP_ITEM_SLOT]: 'list',
  } }, () => null);
  const wheel = register({ slot: AGENTS_WORKSPACE_SELECTOR_SLOT, pluginId: 'product', fallback: true }, ProductWorkspaceWheel);
  const actions = register({ slot: AGENTS_ACTION_MENU_SLOT, pluginId: 'product', fallback: true }, ProductAgentsActionMenu);

  /** What the canvas puts in the bar: its workspace chip, its arrangements and its fit. */
  function Canvas() {
    const bar = useAgentsMobileBar();
    const [active, setActive] = React.useState('sales');
    const [style, setStyle] = React.useState('constellation');
    const selector = React.useMemo(() => ({
      workspaces: CHOICES, active,
      select: (key: string) => { seen.push(`select ${key}`); setActive(key); },
      canManage: false, create: () => {}, edit: () => {},
    }), [active]);
    if (!bar) return null;
    return h(React.Fragment, null,
      bar.center && createPortal(h(WorkspaceSheetChip, { selector }), bar.center),
      bar.menu && createPortal(h(React.Fragment, null,
        h(CanvasArrangementMenuItems, { styles: STYLES, active: style, select: (key: string) => { seen.push(`style ${key}`); setStyle(key); } }),
        h(MenuActionItem, { ...{ 'data-agents-fit': '' }, onClick: () => seen.push('fit') }, 'Auto-fit view'),
      ), bar.menu),
    );
  }
  function Page() {
    const [center, holdCenter] = React.useState<HTMLElement | null>(null);
    const [menu, holdMenu] = React.useState<HTMLElement | null>(null);
    const [plus, holdActions] = React.useState<HTMLElement | null>(null);
    const [search, holdSearch] = React.useState<HTMLElement | null>(null);
    const bar = React.useMemo(() => ({ center, menu }), [center, menu]);
    return h(AgentsMobileBarContext.Provider, { value: bar },
      h(AgentsActionMenuHost, {
        run: (action: string) => { seen.push(action); }, canOpenOrganization: false, triggerHost: plus,
        children: [
          h(Canvas, { key: 'canvas' }),
          h(AgentsMobileBarView, {
            key: 'bar', active: 'canvas',
            holdCenter, holdMenu, holdSearch, holdActions,
          }),
          h(AgentsSearch, { key: 'search', host: search, onChoose: (name: string) => { seen.push(`find ${name}`); } }),
        ],
      }),
    );
  }

  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    actions(); wheel(); layout();
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await act(() => root.render(h(Page)));
  // The chip's portal lands once the bar's boxes are held: one more pass.
  await act(() => {});

  const doc = dom.window.document;
  const $ = <E extends Element = HTMLElement>(selector: string) => doc.querySelector<E & HTMLElement>(selector);
  const click = (el: Element | null) => act(() => {
    assert.ok(el, 'the element is painted');
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
  const key = (el: Element | null, name: string) => act(() => {
    el!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  const Pointer = (Reflect.get(dom.window, 'PointerEvent') as typeof MouseEvent | undefined) ?? dom.window.MouseEvent;
  const pointer = (el: Element, type: string, x: number, y: number) => act(() => {
    el.dispatchEvent(new Pointer(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
  });
  /** Lets the wheel turn, the drawer's focus land and come to rest. */
  const rest = (ms = 700) => act(() => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  /** Types into a field the way React hears it. */
  const type = (el: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  return { doc, $, click, key, pointer, rest, seen, type };
}

test('one bar at the foot: the options button, the workspace chip, then "+" with the magnifier floating over it', async (t) => {
  const { $, doc } = await mount(t);
  const bar = $('[data-agents-mobile-bar]')!;
  assert.ok(bar, 'the bar is painted');
  assert.equal(doc.querySelectorAll('[data-agents-view]').length, 0, 'the views are chosen at the top of the page, not here');
  const options = bar.querySelector<HTMLButtonElement>('[data-agents-options-trigger]')!;
  assert.ok(options, 'one button for the options');
  assert.equal(options.getAttribute('aria-label'), 'Options');
  assert.equal(options.getAttribute('aria-label'), options.title);
  assert.equal(options.getAttribute('aria-haspopup'), 'menu');

  const chip = bar.querySelector<HTMLButtonElement>('[data-agents-workspace-chip]')!;
  assert.ok(chip, 'the canvas put its chip in the middle');
  assert.match(chip.textContent ?? '', /Sales/);
  assert.equal(chip.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(chip.getAttribute('aria-expanded'), 'false');

  const order = Array.from(bar.querySelectorAll('[data-agents-options-trigger], [data-agents-workspace-chip], [data-agents-search-trigger], [data-agents-actions-trigger]'))
    .map((el) => (el.hasAttribute('data-agents-options-trigger') ? 'options' : el.hasAttribute('data-agents-workspace-chip') ? 'chip' : el.hasAttribute('data-agents-search-trigger') ? 'search' : 'plus'));
  assert.deepEqual(order, ['options', 'chip', 'search', 'plus']);
  assert.ok(!bar.querySelector('[data-agents-more-trigger]'), 'no "⋯" button: its entries live in the options menu');
  const floating = bar.querySelector<HTMLElement>('[data-agents-mobile-bar-search]')!;
  assert.match(floating.className, /\babsolute\b/, 'the magnifier floats, out of the bar\'s row');
  assert.ok(floating.parentElement?.contains(bar.querySelector('[data-agents-actions-trigger]')), 'over the "+", on its axis');
  assert.equal(doc.querySelectorAll('[data-agents-search-trigger]').length, 1, 'no floating magnifier besides the bar\'s');
  assert.equal(doc.querySelectorAll('[data-agents-actions-trigger]').length, 1, 'no floating "+" besides the bar\'s');
  assert.ok(!doc.querySelector('[data-agents-help-trigger]'), 'no floating "?"');
  assert.ok(!doc.querySelector('[data-workspace-wheel]'), 'the wheel waits in its drawer');
});

test('the options button opens upward, the help focused; Escape closes it and gives the focus back', async (t) => {
  const { $, doc, click, key } = await mount(t);
  const trigger = $('[data-agents-options-trigger]')!;
  const menu = $('[data-agents-options-menu]')!;
  assert.equal(menu.hidden, true);
  await click(trigger);
  assert.equal(menu.hidden, false);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  const items = () => Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  assert.ok(!menu.querySelector('[data-agents-view]'), 'no view in the menu');
  assert.equal(doc.activeElement, items()[0], 'the first entry takes the focus');
  assert.ok(items()[0]!.hasAttribute('data-agents-help-item'));
  await key(doc.activeElement, 'ArrowDown');
  assert.equal(doc.activeElement, items()[1]);
  await key(doc.activeElement, 'ArrowUp');
  await key(doc.activeElement, 'ArrowUp');
  assert.equal(doc.activeElement, items()[items().length - 1], 'the arrows wrap around');
  await key(doc.activeElement, 'Escape');
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, trigger, 'Escape gives the focus back to the button');
});

test('the menu holds the help, the arrangements and the fit; a pick closes it and gives the focus back', async (t) => {
  const { $, doc, click, key, seen } = await mount(t);
  const more = $('[data-agents-options-trigger]')!;
  const menu = $('[data-agents-options-menu]')!;
  assert.equal(menu.hidden, true);
  await click(more);
  assert.equal(menu.hidden, false);
  assert.equal(more.getAttribute('aria-expanded'), 'true');

  const items = () => Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  assert.deepEqual(items().map((item) => item.textContent), ['Help', 'Free constellation', 'Circle', 'Line', 'Org chart', 'Auto-fit view']);
  assert.equal(doc.activeElement, items()[0], 'the help takes the focus');
  // The arrows run across the menu's own entries and the canvas's, portalled into it.
  await key(doc.activeElement, 'ArrowDown');
  assert.equal(doc.activeElement?.textContent, 'Free constellation');
  await key(doc.activeElement, 'End');
  assert.equal(doc.activeElement?.textContent, 'Auto-fit view');

  const line = menu.querySelector<HTMLElement>('[data-arrangement="line"]')!;
  assert.equal(line.getAttribute('role'), 'menuitemcheckbox');
  assert.equal(line.getAttribute('aria-checked'), 'false');
  await click(line);
  assert.deepEqual(seen, ['style line']);
  assert.equal(menu.hidden, true, 'a pick closes the menu');
  assert.equal(doc.activeElement, more, 'and gives the focus back to the options button');

  // The arrangement on screen is checked; picked again, it goes back to the reporting graph.
  await click(more);
  const checked = menu.querySelector<HTMLElement>('[data-arrangement="line"]')!;
  assert.equal(checked.getAttribute('aria-checked'), 'true');
  assert.match(checked.title, /Free constellation/);
  await click(checked);
  assert.deepEqual(seen.slice(-1), ['style constellation']);
  // Free constellation is the way out of any arrangement, and is checked on the reporting graph.
  await click(more);
  await click(menu.querySelector('[data-arrangement="circle"]'));
  await click(more);
  await click(menu.querySelector('[data-arrangement="constellation"]'));
  assert.deepEqual(seen.slice(-2), ['style circle', 'style constellation']);

  await click(more);
  await click(menu.querySelector('[data-agents-fit]'));
  assert.deepEqual(seen.slice(-1), ['fit']);

  // Escape closes the menu too.
  await click(more);
  await key(doc.activeElement, 'Escape');
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, more);
});

test('the help opens from the options menu as a card above the bar, and gives the focus back to the button', async (t) => {
  const { $, doc, click, key } = await mount(t);
  const more = $('[data-agents-options-trigger]')!;
  await click(more);
  await click($('[data-agents-help-item]'));
  const card = $('[data-agents-help-card]')!;
  assert.ok(card, 'the help card opens');
  assert.equal(card.getAttribute('role'), 'dialog');
  assert.ok(card.style.width && card.style.bottom && card.style.maxHeight, 'placed from the page\'s frame');
  assert.equal(doc.activeElement, card);
  assert.equal($('[data-agents-options-menu]')!.hidden, true, 'the menu closed behind it');
  await key(card, 'Escape');
  assert.ok(!$('[data-agents-help-card]'), 'Escape closes it');
  assert.equal(doc.activeElement, more);
});

test('the chip raises the wheel in a drawer; Escape, a tap outside, the close button and a swipe down close it', async (t) => {
  const { $, doc, click, key, pointer, rest } = await mount(t);
  const chip = $('[data-agents-workspace-chip]')!;
  const open = async () => {
    await click(chip);
    await rest(50);
    const sheet = $('[data-agents-workspace-sheet]')!;
    assert.ok(sheet, 'the drawer opens');
    assert.equal(chip.getAttribute('aria-expanded'), 'true');
    return sheet;
  };
  const closed = (how: string) => {
    assert.ok(!$('[data-agents-workspace-sheet]'), `${how} closes the drawer`);
    assert.equal(doc.activeElement, chip, `${how} gives the focus back to the chip`);
  };

  let sheet = await open();
  assert.equal(sheet.getAttribute('role'), 'dialog');
  assert.equal(sheet.getAttribute('aria-modal'), 'true');
  assert.ok(sheet.querySelector('[data-workspace-wheel]'), 'the slot\'s occupant is painted in it');
  assert.ok(!sheet.querySelector('[data-workspace-wheel-toggle]'), 'no chevron: the cards always stand');
  assert.equal(doc.activeElement?.getAttribute('data-wheel-card'), 'sales', 'the card in force takes the focus');
  await key(doc.activeElement, 'Escape');
  closed('Escape');

  await open();
  await click($('[data-agents-workspace-sheet-scrim]'));
  closed('A tap outside');

  await open();
  await click($('[data-agents-workspace-sheet-close]'));
  closed('The close button');

  // A short swipe springs back; a long one closes.
  sheet = await open();
  const settled = sheet.style.transform;
  await pointer(sheet, 'pointerdown', 100, 400);
  await pointer(sheet, 'pointermove', 102, 430);
  await pointer(sheet, 'pointerup', 102, 430);
  assert.ok($('[data-agents-workspace-sheet]'), 'a short swipe leaves it open');
  assert.equal(sheet.style.transform, settled, 'and springs back to its step');
  await pointer(sheet, 'pointerdown', 100, 400);
  await pointer(sheet, 'pointermove', 101, 450);
  assert.match(sheet.style.transform, /\b50(?:\.0)?px/, 'the drawer follows the finger');
  await pointer(sheet, 'pointermove', 101, 520);
  await pointer(sheet, 'pointerup', 101, 520);
  closed('A swipe down');
});

test('a card chosen in the drawer filters the canvas and closes it; turning the wheel leaves it open', async (t) => {
  const { $, doc, click, key, rest, seen } = await mount(t);
  const chip = $('[data-agents-workspace-chip]')!;
  await click(chip);
  await rest(50);
  await key(doc.activeElement, 'ArrowRight');
  await rest();
  assert.deepEqual(seen, ['select studio'], 'the wheel came to rest on a card and chose it');
  assert.ok($('[data-agents-workspace-sheet]'), 'turning keeps the drawer open');
  assert.match(chip.textContent ?? '', /Studio/, 'the chip names the workspace in force');

  await click($('[data-agents-workspace-sheet] [data-wheel-card="*"]'));
  await rest();
  assert.equal(seen.at(-1), 'select *');
  assert.ok(!$('[data-agents-workspace-sheet]'), 'a card chosen closes the drawer');
  assert.equal(doc.activeElement, chip);
  // "All workspaces" is too long beside the bar's buttons: the chip says "All", its label the whole name.
  assert.equal(chip.textContent, 'All');
  assert.match(chip.getAttribute('aria-label') ?? '', /All workspaces/);
});

test('split, the help card, the bar\'s menu and the drawer keep to the island, smaller than the screen', async (t) => {
  const { $, doc, click, key, rest } = await mount(t);
  const win = doc.defaultView!;
  // A 1024 x 844 screen; the page's island is a 390 x 480 box in it, off every edge.
  const SCREEN = { width: 1024, height: 844 };
  const ISLAND = { left: 120, top: 200, width: 390, height: 480 };
  const BAR = { left: ISLAND.left + 8, top: ISLAND.top + ISLAND.height - 72, right: ISLAND.left + ISLAND.width - 8, bottom: ISLAND.top + ISLAND.height - 16 };
  const VIEW = { left: BAR.left + 6, top: BAR.top + 6, right: BAR.left + 50, bottom: BAR.top + 50 };
  Object.defineProperty(win, 'innerWidth', { configurable: true, value: SCREEN.width });
  Object.defineProperty(win, 'innerHeight', { configurable: true, value: SCREEN.height });
  const rect = ({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }) =>
    ({ left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) }) as DOMRect;
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function boundingRect(this: HTMLElement) {
    // Every probe of the page covers the island: the bar's, and the chip's.
    if (this.matches('[data-page-frame-probe]')) return rect({ left: ISLAND.left, top: ISLAND.top, right: ISLAND.left + ISLAND.width, bottom: ISLAND.top + ISLAND.height });
    if (this.matches('[data-agents-mobile-bar]')) return rect(BAR);
    if (this.matches('[data-agents-options-trigger]')) return rect(VIEW);
    return original.call(this);
  };
  t.after(() => { win.HTMLElement.prototype.getBoundingClientRect = original; });
  const px = (value: string) => {
    assert.match(value, /^-?[\d.]+px$/, `a length in pixels, not ${JSON.stringify(value)}`);
    return parseFloat(value);
  };
  /** The box a panel may take: its edges, its foot or head, and its height ceiling. */
  const reach = (el: HTMLElement) => {
    const left = px(el.style.left);
    const width = px(el.style.width);
    const ceiling = px(el.style.maxHeight);
    const top = el.style.top ? px(el.style.top) : SCREEN.height - px(el.style.bottom) - ceiling;
    const bottom = el.style.top ? top + ceiling : SCREEN.height - px(el.style.bottom);
    return { left, right: left + width, top, bottom };
  };
  const inIsland = (box: { left: number; right: number; top: number; bottom: number }, what: string) => {
    assert.ok(box.left >= ISLAND.left && box.right <= ISLAND.left + ISLAND.width, `${what} keeps to the island's width: ${JSON.stringify(box)}`);
    assert.ok(box.top >= ISLAND.top && box.bottom <= ISLAND.top + ISLAND.height, `${what} keeps to the island's height: ${JSON.stringify(box)}`);
  };

  await click($('[data-agents-options-trigger]'));
  inIsland(reach($('[data-agents-options-menu]')!), 'the bar\'s menu');

  await click($('[data-agents-help-item]'));
  const card = $('[data-agents-help-card]')!;
  const help = reach(card);
  inIsland(help, 'the help card');
  assert.ok(help.bottom <= BAR.top, 'the help card stands above the bar');
  // Centred in the island, at most `max-w-sm`, never the screen's width.
  assert.ok(help.right - help.left <= 384);
  assert.equal(Math.round(help.left - ISLAND.left), Math.round(ISLAND.left + ISLAND.width - help.right));
  await key(card, 'Escape');

  await click($('[data-agents-workspace-chip]'));
  await rest(50);
  const sheet = $('[data-agents-workspace-sheet]')!;
  // The drawer slides inside a box cut to the island; that box is what is placed.
  const area = sheet.parentElement!;
  assert.equal(px(area.style.left), ISLAND.left);
  assert.equal(px(area.style.width), ISLAND.width);
  assert.equal(px(area.style.top) + px(area.style.height), ISLAND.top + ISLAND.height, 'the drawer rises from the island\'s foot');
  const scrim = $('[data-agents-workspace-sheet-scrim]')!;
  assert.deepEqual(
    [scrim.style.left, scrim.style.top, scrim.style.width, scrim.style.height].map(px),
    [ISLAND.left, ISLAND.top, ISLAND.width, ISLAND.height],
    'the scrim shades the island alone',
  );
});

test('the magnifier raises the agent search in the drawer: it filters as one types, the arrows and Enter choose, Escape gives the focus back', async (t) => {
  const { $, doc, click, key, rest, seen, type } = await mount(t);
  const trigger = $('[data-agents-search-trigger]')!;
  assert.equal(trigger.getAttribute('aria-label'), 'Find an agent');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
  await click(trigger);
  await rest(50);
  const sheet = $('[data-agents-search-sheet]')!;
  assert.ok(sheet, 'the drawer rises');
  assert.equal(sheet.getAttribute('role'), 'dialog');
  assert.ok(sheet.style.width && sheet.style.height, 'across the page, nearly to its top');
  const input = $<HTMLInputElement>('[data-agents-search-input]')!;
  assert.equal(doc.activeElement, input, 'the field takes the focus');
  const listed = () => Array.from(doc.querySelectorAll<HTMLElement>('[data-agents-search-option]')).map((el) => el.dataset.agentsSearchOption);
  assert.deepEqual(listed(), ['main', 'bob', 'elodie-coder', 'sales-lead'], 'empty, everyone: the main agent, those at work, then by name');

  await type(input, 'elo');
  assert.deepEqual(listed(), ['elodie-coder'], 'accents do not count');
  const row = $('[data-agents-search-option="elodie-coder"]')!;
  assert.match(row.textContent ?? '', /Élodie/); // french-ok: an accented name, what the folding is tested on
  assert.match(row.textContent ?? '', /elodie-coder/, 'the identifier, as it differs');
  assert.match(row.textContent ?? '', /Shop/);
  assert.match(row.textContent ?? '', /Sales/, 'its project\'s workspace');

  await type(input, 'sales');
  assert.deepEqual(listed(), ['sales-lead', 'elodie-coder'], 'the identifier before the workspace');
  assert.equal(input.getAttribute('aria-activedescendant'), doc.querySelector('[data-agents-search-option="sales-lead"]')!.id);
  // The list reads from the field up: up runs to the next match.
  await key(input, 'ArrowUp');
  assert.equal(input.getAttribute('aria-activedescendant'), doc.querySelector('[data-agents-search-option="elodie-coder"]')!.id);
  await key(input, 'Enter');
  assert.deepEqual(seen.slice(-1), ['find elodie-coder']);
  assert.ok(!$('[data-agents-search-sheet]'), 'a choice closes the drawer');

  await click(trigger);
  await rest(50);
  await type($<HTMLInputElement>('[data-agents-search-input]')!, 'nobody');
  assert.match($('[data-agents-search-empty]')?.textContent ?? '', /No agent matches/);
  await key(doc.activeElement, 'Escape');
  assert.ok(!$('[data-agents-search-sheet]'), 'Escape closes it');
  assert.equal(doc.activeElement, trigger, 'and gives the focus back to the magnifier');

  await click(trigger);
  await rest(50);
  await click($('[data-agents-search-option="bob"]'));
  assert.deepEqual(seen.slice(-1), ['find bob'], 'a tap chooses too');
});
