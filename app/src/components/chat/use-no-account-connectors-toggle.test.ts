/**
 * The connectors switch follows the agent on screen: after the chat moves to
 * another agent, flipping it saves for that agent, never for the one the
 * callback was first built for. The callback stays the same one, so what
 * receives it does not render again each time the page does.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type Save = (patch: { no_account_connectors: boolean }) => void;

test('the switch saves for the agent on screen after the chat changes agent', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key],
      configurable: true, writable: true,
    });
  }
  saved.set('IS_REACT_ACT_ENVIRONMENT', Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT'));
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });
  try {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { useNoAccountConnectorsToggle } = await import('./use-no-account-connectors-toggle');
    const writes: string[] = [];
    const saverOf = (agent: string): Save => (patch) => { writes.push(`${agent}:${patch.no_account_connectors}`); };
    let toggle: (next: boolean) => void = () => {};
    function Harness({ agent }: { agent: string }): null {
      toggle = useNoAccountConnectorsToggle(saverOf(agent));
      return null;
    }
    const host = document.getElementById('root');
    assert.ok(host);
    const root = createRoot(host);
    await React.act(async () => { root.render(React.createElement(Harness, { agent: 'alice' })); });
    const first = toggle;
    toggle(true);
    await React.act(async () => { root.render(React.createElement(Harness, { agent: 'bob' })); });
    assert.equal(toggle, first, 'one callback for every render');
    toggle(true);
    toggle(false);
    await React.act(async () => { root.unmount(); });
    assert.deepEqual(writes, ['alice:true', 'bob:true', 'bob:false']);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
