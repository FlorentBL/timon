/**
 * A section's header of the Projects view: a click anywhere on it folds the
 * section with the mouse, except on its own controls (the caret, the "…"
 * menu) and outside its DOM (a menu or a dialog painted in a portal), and the
 * header no longer links to the canvas.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '@/lib/i18n';
import type { PoleRecord } from '@/app/agents/agents-client';
import type { ProjectSection } from './project-sections';
import type { SectionGroup, SectionStats } from './workspace-section';

setLocale('en');

async function withDom<T>(run: (react: typeof import('react')) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><div id="elsewhere"></div>', { url: 'http://localhost/agents?view=projects', pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'Event', 'MouseEvent', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  try {
    return await run(React);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
}

const workspace = { slug: 'studio', name: 'Studio', color: '#0ea5e9' } as PoleRecord;
const section: ProjectSection<SectionGroup> = { key: 'studio', workspace, awake: [], sleeping: [] };
const stats: SectionStats = { agents: 0, working: 0, lead: null, missionsPerDay: [] };

async function mount(withFold: boolean, run: (host: HTMLElement, toggles: () => number, react: typeof import('react')) => Promise<void>) {
  await withDom(async (React) => {
    const { createRoot } = await import('react-dom/client');
    const { WorkspaceSection } = await import('./workspace-section');
    const host = document.getElementById('root');
    assert.ok(host);
    let count = 0;
    const root = createRoot(host);
    await React.act(async () => {
      root.render(React.createElement(WorkspaceSection, {
        section, stats, projectsBySlug: new Map(), canManage: true,
        onEdit: () => {}, onDelete: () => {}, onDropProject: () => {}, renderCard: () => null,
        onToggleFold: withFold ? () => { count += 1; } : undefined,
      }));
    });
    try { await run(host, () => count, React); } finally { await React.act(async () => { root.unmount(); }); }
  });
}

test('a click on the name or the bare header folds the section, once', async () => {
  await mount(true, async (host, toggles, React) => {
    const header = host.querySelector<HTMLElement>('[data-section-header]');
    assert.ok(header);
    assert.match(header.className, /cursor-pointer/);
    assert.match(header.className, /hover:bg-\[var\(--timon-step-2\)\]/);
    assert.equal(header.getAttribute('role'), null, 'the caret stays the keyboard control');
    assert.equal(header.getAttribute('tabindex'), null);
    const title = header.querySelector<HTMLElement>('h2');
    assert.ok(title);
    await React.act(async () => { title.click(); });
    assert.equal(toggles(), 1);
    await React.act(async () => { header.click(); });
    assert.equal(toggles(), 2);
  });
});

test('the caret folds once, and the "…" trigger does not fold', async () => {
  await mount(true, async (host, toggles, React) => {
    const carets = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Collapse"]');
    assert.ok(carets.length > 0);
    await React.act(async () => { carets[0]!.click(); });
    assert.equal(toggles(), 1, 'the caret alone, not the header behind it');
    const menu = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Studio"]');
    assert.ok(menu);
    await React.act(async () => { menu.click(); });
    assert.equal(toggles(), 1);
  });
});

test('without a fold, the header has no pointer and a click does nothing', async () => {
  await mount(false, async (host, toggles, React) => {
    const header = host.querySelector<HTMLElement>('[data-section-header]');
    assert.ok(header);
    assert.doesNotMatch(header.className, /cursor-pointer/);
    await React.act(async () => { header.click(); });
    assert.equal(toggles(), 0);
  });
});

test('the header no longer links to the canvas', async () => {
  await mount(true, async (host) => {
    assert.ok(!host.querySelector('header a'));
  });
});

test('only a plain click in the header itself folds', async () => {
  await withDom(async () => {
    const { headerClickFolds } = await import('./workspace-section');
    const header = document.createElement('header');
    header.innerHTML = '<h2>Studio</h2><button type="button"><svg></svg></button><a href="/x">x</a>';
    document.body.append(header);
    const portal = document.createElement('div');
    portal.innerHTML = '<div role="menu"><div role="menuitem">Edit</div></div><div role="dialog"><p>Sure?</p></div>';
    document.body.append(portal);
    assert.equal(headerClickFolds(header, header.querySelector('h2'), ''), true);
    assert.equal(headerClickFolds(header, header.querySelector('h2'), 'Stu'), false, 'a text selection is no click');
    assert.equal(headerClickFolds(header, header.querySelector('svg'), ''), false, 'a picto inside a button');
    assert.equal(headerClickFolds(header, header.querySelector('a'), ''), false);
    assert.equal(headerClickFolds(header, portal.querySelector('[role="menuitem"]'), ''), false, 'a menu in a portal');
    assert.equal(headerClickFolds(header, portal.querySelector('p'), ''), false, 'a dialog in a portal');
    assert.equal(headerClickFolds(header, null, ''), false);
  });
});
