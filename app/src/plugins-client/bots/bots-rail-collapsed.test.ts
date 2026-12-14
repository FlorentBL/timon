/**
 * The TIMs rail remembers which projects are folded. The write to storage
 * belongs to the click: one click, one write, even under Strict Mode, where
 * React replays a `setState` updater and a write hidden in it ran twice.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

type Dom = { window: Window & typeof globalThis };

async function withDom<T>(run: (dom: Dom, react: typeof import('react')) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/bots', pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  try {
    return await run(dom as unknown as Dom, React);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
}

test('folding a project writes it once to storage, and a fresh rail reads it back', async () => {
  await withDom(async (dom, React) => {
    const { createRoot } = await import('react-dom/client');
    const { useCollapsedProjects } = await import('./bots-rail');

    // jsdom's storage takes no own property: the spy goes on its prototype.
    const proto = dom.window.Storage.prototype;
    const writes: string[] = [];
    const setItem = proto.setItem;
    proto.setItem = function spy(this: Storage, key: string, value: string) { writes.push(value); setItem.call(this, key, value); };

    let collapsed = new Set<string>();
    let toggle: (key: string) => void = () => undefined;
    function Probe(): null {
      [collapsed, toggle] = useCollapsedProjects();
      return null;
    }
    const mount = async () => {
      const root = createRoot(document.getElementById('root')!);
      await React.act(async () => { root.render(React.createElement(React.StrictMode, null, React.createElement(Probe))); });
      return root;
    };

    const first = await mount();
    assert.deepEqual([...collapsed], []);
    await React.act(async () => { toggle('alpha'); });
    assert.deepEqual([...collapsed], ['alpha']);
    assert.deepEqual(writes, ['["alpha"]'], 'one click, one write');
    await React.act(async () => { toggle('beta'); });
    await React.act(async () => { toggle('alpha'); });
    assert.deepEqual([...collapsed], ['beta']);
    assert.deepEqual(writes, ['["alpha"]', '["alpha","beta"]', '["beta"]']);
    await React.act(async () => { first.unmount(); });

    const second = await mount();
    assert.deepEqual([...collapsed], ['beta'], 'the folded project is read back');
    await React.act(async () => { second.unmount(); });
  });
});
