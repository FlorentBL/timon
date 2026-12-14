/**
 * The arrangement buttons at the bottom left of the canvas: Free
 * constellation and the three arrangements, named, the one on screen
 * pressed, Free constellation and the pressed arrangement taking the canvas
 * back to the reporting graph.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AgentsViewEntry } from '@/lib/agents-views';

const entry = (key: string, label: string, isDefault = false): AgentsViewEntry => ({
  key, pluginId: '@timon/agents', label, icon: null, Icon: null, isDefault, Component: () => null,
});

const STYLES = [
  entry('constellation', 'Constellation', true),
  entry('circle', 'Circle'),
  entry('line', 'Line'),
  entry('orgchart', 'Org chart'),
  entry('rows', 'Rows'),
];

async function mount(ctx: TestContext, styles: readonly AgentsViewEntry[], first: string, cornered = false) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent']) install(key, Reflect.get(dom.window, key));
  install('window', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { CanvasArrangementBar, CanvasStyleCorner } = await import('./canvas-arrangement-bar');
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const picked: string[] = [];
  function Canvas() {
    const [active, setActive] = React.useState(first);
    const bar = React.createElement(CanvasArrangementBar, { styles, active, select: (key: string) => { picked.push(key); setActive(key); } });
    return cornered ? React.createElement(CanvasStyleCorner, null, bar) : bar;
  }
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await act(() => root.render(React.createElement(Canvas)));
  const button = (key: string) => host.querySelector<HTMLButtonElement>(`[data-arrangement="${key}"]`)!;
  return {
    host, picked, button,
    buttons: () => Array.from(host.querySelectorAll<HTMLButtonElement>('button'), (b) => b.getAttribute('aria-label')),
    pressed: () => Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]'), (b) => b.dataset.arrangement),
    click: (key: string) => act(() => { button(key).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); }),
  };
}

test('four named buttons in their group, Free constellation pressed on the reporting graph', async (t) => {
  const bar = await mount(t, STYLES, 'constellation');
  assert.equal(bar.host.querySelector('[role="group"]')?.getAttribute('aria-label'), 'Canvas layout');
  assert.deepEqual(bar.buttons(), ['Free constellation', 'Circle', 'Line', 'Org chart'], 'no plugin\'s style');
  assert.deepEqual(bar.pressed(), ['constellation']);
  for (const key of ['circle', 'line', 'orgchart']) assert.equal(bar.button(key).getAttribute('aria-pressed'), 'false');
});

test('a button shows its arrangement; pressed again, it goes back to the reporting graph', async (t) => {
  const bar = await mount(t, STYLES, 'constellation');
  await bar.click('line');
  assert.deepEqual(bar.pressed(), ['line']);
  assert.equal(bar.button('line').title, 'Line: select again to go back to Free constellation');
  assert.equal(bar.button('circle').title, 'Circle');
  await bar.click('orgchart');
  assert.deepEqual(bar.pressed(), ['orgchart']);
  await bar.click('orgchart');
  assert.deepEqual(bar.pressed(), ['constellation']);
  await bar.click('circle');
  await bar.click('constellation');
  assert.deepEqual(bar.pressed(), ['constellation'], 'Free constellation leaves any arrangement');
  assert.deepEqual(bar.picked, ['line', 'orgchart', 'constellation', 'circle', 'constellation']);
});

test('a plugin\'s style on screen presses no button, and a missing arrangement leaves no button', async (t) => {
  const bar = await mount(t, STYLES.filter((style) => style.key !== 'line'), 'rows');
  assert.deepEqual(bar.buttons(), ['Free constellation', 'Circle', 'Org chart']);
  assert.deepEqual(bar.pressed(), []);
  await bar.click('circle');
  assert.deepEqual(bar.picked, ['circle']);
});

test('without any arrangement nothing is painted', async (t) => {
  const bar = await mount(t, [STYLES[0]!], 'constellation');
  assert.equal(bar.host.innerHTML, '');
});

test('on a computer the buttons stand in the bottom left corner, which the wheel and the fit measure', async (t) => {
  const bar = await mount(t, STYLES, 'constellation', true);
  const corner = bar.host.querySelector<HTMLElement>('[data-agents-bottom-left]')!;
  assert.ok(corner, 'marked for the workspace dock, the fit and the corner fade');
  assert.match(corner.className, /\bfixed\b/);
  assert.match(corner.className, /\bbottom-4\b/);
  assert.match(corner.className, /\bleft-\[calc\(var\(--timon-nav-w\)\+16px\)\]/, 'beside the menu rail, at the left');
  assert.doesNotMatch(corner.className, /\bborder\b/, 'an island, no border');
  assert.ok(corner.querySelector('[data-agents-arrangements]'));
});

test('a corner with no arrangement stays empty, hidden', async (t) => {
  const bar = await mount(t, [STYLES[0]!], 'constellation', true);
  const corner = bar.host.querySelector<HTMLElement>('[data-agents-bottom-left]')!;
  assert.equal(corner.childElementCount, 0);
  assert.match(corner.className, /\bempty:hidden\b/);
});
