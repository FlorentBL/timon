import assert from 'node:assert/strict';
import test from 'node:test';

test('the help card opens from its button, takes plugin lines and gives the focus back', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><div id="outside"></div>', { pretendToBeVisual: true, url: 'http://localhost/agents' });
  const React = await import('react');
  const globals = { window: dom.window, document: dom.window.document, Node: dom.window.Node, Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement, navigator: dom.window.navigator, React, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { register } = await import('@/lib/plugin-host/slots');
  const { AgentsHelp, AGENTS_HELP_ITEM_SLOT, agentsHelpLines } = await import('./agents-help');
  const root = createRoot(document.getElementById('root')!);
  const h = React.createElement;
  const act = (fn: () => void) => React.act(async () => { fn(); });
  const layout = register({ slot: 'root', pluginId: 'layout', children: { [AGENTS_HELP_ITEM_SLOT]: 'list' } }, () => null);
  const plugin = register({ slot: AGENTS_HELP_ITEM_SLOT, pluginId: 'test-plugin' }, () => h('p', null, 'Plugin help line'));
  t.after(async () => {
    await act(() => root.unmount());
    plugin(); layout();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  // Only the canvas drags nodes and has workspace nodes: the other views keep the menu line.
  assert.ok(agentsHelpLines('canvas').length > agentsHelpLines('projects').length);
  // The search keys reach the search of the view on screen: each view that has one says so.
  const { t: say } = await import('@/lib/i18n');
  assert.deepEqual(agentsHelpLines('projects'), [...agentsHelpLines('company'), say('agentsHelp.searchProjects')]);
  assert.ok(agentsHelpLines('canvas').includes(say('agentsHelp.searchCanvas')));
  assert.match(say('agentsHelp.searchProjects'), /F3, Ctrl\+F, Ctrl\+K/);
  // The canvas's workspace wheel is explained there, and only there.
  const { t: tr } = await import('@/lib/i18n');
  assert.match(tr('agentsHelp.workspaceWheel'), /workspace/i);
  assert.ok(agentsHelpLines('canvas').includes(tr('agentsHelp.workspaceWheel')));
  assert.ok(!agentsHelpLines('projects').includes(tr('agentsHelp.workspaceWheel')));

  await act(() => root.render(h(AgentsHelp, { view: 'canvas' })));
  const button = document.querySelector<HTMLButtonElement>('[data-agents-help-trigger]')!;
  assert.ok(button.getAttribute('aria-label'));
  assert.equal(button.getAttribute('aria-label'), button.title);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.ok(!document.querySelector('[role="dialog"]'));

  const dialog = async () => {
    await act(() => button.click());
    const card = document.querySelector<HTMLElement>('[role="dialog"]')!;
    assert.ok(card, 'the card opens');
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    return card;
  };
  let card = await dialog();
  assert.ok(document.activeElement === card);
  assert.ok(card.querySelector('svg[role="img"]')?.getAttribute('aria-label'), 'the sketch is named');
  assert.equal(card.querySelectorAll('li').length, agentsHelpLines('canvas').length);
  assert.match(card.textContent ?? '', /Plugin help line/);

  await act(() => { card.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  assert.ok(!document.querySelector('[role="dialog"]'), 'Escape closes');
  assert.ok(document.activeElement === button);

  card = await dialog();
  await act(() => { document.getElementById('outside')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true })); });
  assert.ok(!document.querySelector('[role="dialog"]'), 'a click outside closes');
  assert.ok(document.activeElement === button);

  card = await dialog();
  await act(() => { card.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true })); });
  assert.ok(document.querySelector('[role="dialog"]'), 'a click inside keeps it open');
  await act(() => button.click());
  assert.ok(!document.querySelector('[role="dialog"]'), 'the button toggles it');
});
