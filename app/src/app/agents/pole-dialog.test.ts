import assert from 'node:assert/strict';
import test from 'node:test';

// jsdom has no layout engine: the test pins the two rules that keep the
// dialog inside its box, which a real browser measured 12px too wide without.
test('the workspace dialog keeps its fields inside the box with long labels', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/agents' });
  const React = await import('react');
  const globals = { window: dom.window, document: dom.window.document, Node: dom.window.Node, Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement, navigator: dom.window.navigator, getComputedStyle: dom.window.getComputedStyle,
    MutationObserver: dom.window.MutationObserver, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, React, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { PoleDialog } = await import('./pole-dialog');
  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void) => React.act(async () => { fn(); });
  t.after(async () => {
    await act(() => root.unmount());
    // Radix's FocusScope dispatches its unmount event from a setTimeout(0)
    // queued by the unmount, built with the global CustomEvent: run once the
    // globals are restored, it is Node's, which jsdom rejects as an uncaught
    // error after the test. A 0 ms timer queued now runs after it (Node runs
    // timers of one duration in order), so it fires while jsdom is installed.
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const longName = 'Customer Success and Long-Running Research Workspace';
  await act(() => root.render(React.createElement(PoleDialog, {
    pole: { slug: 'support', name: longName, color: '#7c5cff', lead_agent: null, projects: [] },
    agents: ['support.lead-agent-with-a-very-long-display-name-for-narrow-screens'],
    onClose: () => {}, onSaved: () => {},
  })));

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'the dialog opens');
  // The implicit `auto` column grew to the footer's min-content and pushed
  // every full-width field past the right padding.
  assert.match(dialog.className, /(^|\s)grid-cols-\[minmax\(0,1fr\)\](\s|$)/);
  const footer = dialog.querySelector<HTMLElement>('form > div:last-child');
  assert.ok(footer, 'the footer is rendered');
  assert.ok(footer.querySelector('button.text-destructive'), 'an edit offers deletion');
  const classes = footer.className.split(/\s+/);
  assert.ok(classes.includes('sm:flex-wrap'), 'the footer wraps instead of widening the dialog');
  assert.ok(classes.includes('sm:space-x-0'), 'no margin stacks on the gap');
  const actions = footer.lastElementChild as HTMLElement;
  assert.ok(actions.className.split(/\s+/).includes('flex-wrap'), 'Cancel and Save wrap too');
  assert.match(dialog.textContent ?? '', new RegExp(longName));
});
