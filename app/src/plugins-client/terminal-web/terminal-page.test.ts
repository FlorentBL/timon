/**
 * Opening `/terminal?project=<slug>` starts a shell only in that project:
 * the page mounts its workspace on the project from the first render, and a
 * workspace that is gone never starts the shell its late read asked for.
 * Real `TerminalPage`, jsdom, a terminal service whose answers the test gives.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Session = { id: string; scope: string | null; cwd: string; shell: string; createdAt: number; lastActivityAt: number; clients: number; cols: number; rows: number; exited: boolean; exitCode: number | null };

function session(id: string, scope: string | null): Session {
  return { id, scope, cwd: `/home/alex/${id}`, shell: 'bash', createdAt: 1, lastActivityAt: 1, clients: 0, cols: 80, rows: 24, exited: false, exitCode: null };
}

async function mount(ctx: TestContext, search: string) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost/terminal${search}`, pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['matchMedia', 'sessionStorage', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLDivElement', 'Element', 'Node', 'SVGElement',
    'DocumentFragment', 'MutationObserver', 'NodeFilter', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent',
    'KeyboardEvent', 'getComputedStyle', 'localStorage']) {
    install(key, Reflect.get(dom.window, key));
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);

  // Every read of the sessions waits for the test; a creation is recorded and
  // left pending (no shell view to mount).
  const reads: Array<(sessions: Session[]) => void> = [];
  const creations: Array<{ scope: unknown; cwd: unknown }> = [];
  install('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/ui/terminal/web') {
      return new Promise<Response>((resolve) => { reads.push((sessions) => resolve(Response.json({ enabled: true, sessions }))); });
    }
    if (url === '/api/ui/terminal/web/sessions' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { scope?: unknown; cwd?: unknown };
      creations.push({ scope: body.scope ?? null, cwd: body.cwd ?? null });
      return new Promise<Response>(() => { /* the shell never answers in this test */ });
    }
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { TerminalPage } = await import('./terminal-page');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await React.act(async () => { root.unmount(); });
  };
  ctx.after(async () => {
    await unmount();
    await new Promise((r) => setTimeout(r, 10));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await React.act(async () => { root.render(React.createElement(TerminalPage)); });
  await settle();
  return {
    reads, creations, settle, unmount,
    /** Answers every read still waiting with `sessions`. */
    answerAll: async (sessions: Session[]) => {
      for (const answer of reads.splice(0)) answer(sessions);
      await settle();
    },
    selectedTab: () => dom.window.document.querySelector('[role="tablist"] [aria-selected="true"]')?.textContent ?? null,
  };
}

test('a project link with no shell starts exactly one, in that project', async (t) => {
  const page = await mount(t, '?project=sable');
  await page.answerAll([]);
  assert.deepEqual(page.creations, [{ scope: { kind: 'project', slug: 'sable' }, cwd: null }]);
  assert.equal(page.selectedTab(), 'sable');
});

test('a project link whose project has a shell starts none, even when nothing else has one', async (t) => {
  const page = await mount(t, '?project=sable');
  await page.answerAll([session('s1', 'project:sable')]);
  assert.deepEqual(page.creations, []);
  assert.equal(page.selectedTab(), 'sable');
});

test('the page reads the sessions once for its picker and once for the project workspace', async (t) => {
  // A workspace first mounted on no project, then remounted on the project, made it three.
  const page = await mount(t, '?project=sable');
  assert.equal(page.reads.length, 2);
});

test('leaving the page before the sessions arrive starts no shell', async (t) => {
  const page = await mount(t, '?project=sable');
  await page.unmount();
  await page.answerAll([]);
  assert.deepEqual(page.creations, []);
});

test('without a project link, an empty list starts one shell with no project, as before', async (t) => {
  const page = await mount(t, '');
  assert.equal(page.selectedTab(), 'No project');
  await page.answerAll([]);
  assert.deepEqual(page.creations, [{ scope: null, cwd: null }]);
});
