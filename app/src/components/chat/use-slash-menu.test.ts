/**
 * The page loads the skills only once a slash is typed. The composer owns the
 * draft, so the slash menu is what tells the page: a slash under the caret
 * must call `onSlashTyped`, plain words must not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

async function typedAt(input: string, caret: number): Promise<number> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat' });
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  for (const key of keys) Object.defineProperty(globalThis, key, { value: values[key], configurable: true, writable: true });
  try {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { useSlashMenu } = await import('./use-slash-menu');
    let calls = 0;
    const onSlashTyped = () => { calls += 1; };
    function Probe() {
      const taRef = React.useRef<HTMLTextAreaElement | null>(null);
      const slash = useSlashMenu(input, () => {}, [], taRef, onSlashTyped);
      React.useEffect(() => { slash.setCaret(caret); }, [slash]);
      return null;
    }
    const root = createRoot(dom.window.document.getElementById('root')!);
    await React.act(async () => { root.render(React.createElement(Probe)); });
    await React.act(async () => { root.unmount(); });
    return calls;
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('a lone slash under the caret tells the page to load the skills', async () => {
  assert.ok(await typedAt('/', 1) > 0);
});

test('a slash that starts a word mid-sentence tells it too', async () => {
  assert.ok(await typedAt('Ask Sable /ind', 14) > 0);
});

test('plain words do not', async () => {
  assert.equal(await typedAt('Ask Sable', 9), 0);
});
