/**
 * A workspace's own menu on the canvas: the right click on its grouping node
 * opens it, the menu of the agent that leads it reaches it in one step.
 * Renaming and recolouring are offered only to an account that may manage
 * workspaces.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Hierarchy, Parent } from '@/lib/hierarchy';
import type { PoleRecord } from './agents-client';
import type { WorkspaceMenuHost } from './workspace-menu';

async function setup() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async (input: string | URL | Request) => {
    if (String(input) === '/api/ui/auth/me') return Response.json({ user: { id: 'u1', email: 'a@example.com' }, needsSetup: false, can: {} });
    return Response.json({ error: 'not_found' }, { status: 404 });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { refreshMe } = await import('@/hooks/use-me');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  await refreshMe();
  const root = createRoot(dom.window.document.getElementById('root')!);
  const mount = async (el: React.ReactElement) => { await React.act(async () => { root.render(el); }); };
  const items = () => Array.from(dom.window.document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]'));
  const labels = () => items().map((item) => item.textContent ?? '');
  const click = async (label: string) => {
    const item = items().find((candidate) => candidate.textContent === label);
    assert.ok(item, `no entry "${label}" among ${JSON.stringify(labels())}`);
    await React.act(async () => { item.click(); });
  };
  const done = async () => {
    await React.act(async () => { root.unmount(); });
    // The menu's focus scope restores focus on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  };
  return { React, mount, items, labels, click, done };
}

const OPS: PoleRecord = { slug: 'ops', name: 'Ops', color: '#22c55e', lead_agent: null, projects: [] };

function hierarchy(lead?: string): Hierarchy {
  return {
    main: null, parentOf: new Map<string, Parent>(), leadOfProject: new Map<string, string>(), workspaceOfProject: new Map<string, string>(), projectNodes: new Map<string, Parent>(),
    leadOfWorkspace: new Map(lead ? [['ops', lead]] : []), workspaceOfLead: new Map(lead ? [[lead, 'ops']] : []),
  };
}

function host(over: Partial<WorkspaceMenuHost> = {}) {
  const calls: string[] = [];
  const menu: WorkspaceMenuHost = {
    focused: false, canManage: true,
    onRename: () => calls.push('rename'),
    onColor: () => calls.push('color'),
    onLogo: () => calls.push('logo'),
    onFocus: () => calls.push('focus'),
    ...over,
  };
  return { calls, menu };
}

async function nodeMenu(env: Awaited<ReturnType<typeof setup>>, target: string, menu: WorkspaceMenuHost | null, counters: { closed: number; edited: number }) {
  const { NodeMenu } = await import('./node-menu');
  const noop = () => {};
  const lead = target.startsWith('workspace:') ? undefined : target;
  await env.mount(env.React.createElement(NodeMenu, {
    target: { id: target, x: 10, y: 10 },
    agents: lead ? [{ name: lead, project: null }] : [],
    poles: [OPS],
    hierarchy: hierarchy(lead),
    workspaceMenu: menu ? () => menu : undefined,
    onClose: () => { counters.closed += 1; },
    onEditPole: () => { counters.edited += 1; },
    onReportsTo: noop, onMovePole: noop, onDuplicate: noop,
  }));
}

test('a grouping node opens its workspace\'s menu', async () => {
  const env = await setup();
  try {
    const { calls, menu } = host();
    const counters = { closed: 0, edited: 0 };
    await nodeMenu(env, 'workspace:ops', menu, counters);
    assert.deepEqual(env.labels().slice(0, -1), ['Change colour', 'Change logo', 'Rename', 'Show only this workspace']);
    assert.match(env.labels().at(-1) ?? '', /^Edit .+ Ops$/, 'the full edit dialog stays one entry away');

    await env.click('Show only this workspace');
    assert.deepEqual(calls, ['focus']);
  } finally {
    await env.done();
  }
});

test('a focused workspace offers the way back', async () => {
  const env = await setup();
  try {
    const { menu } = host({ focused: true });
    await nodeMenu(env, 'workspace:ops', menu, { closed: 0, edited: 0 });
    assert.ok(env.labels().includes('Show all workspaces'));
  } finally {
    await env.done();
  }
});

test('an account that may not manage workspaces neither renames nor recolours', async () => {
  const env = await setup();
  try {
    const { menu } = host({ canManage: false });
    await nodeMenu(env, 'workspace:ops', menu, { closed: 0, edited: 0 });
    assert.ok(env.labels().includes('Show only this workspace'));
    assert.ok(!env.labels().includes('Rename') && !env.labels().includes('Change colour'));
  } finally {
    await env.done();
  }
});

test('the agent that leads a workspace reaches the workspace\'s menu from its own', async () => {
  const env = await setup();
  try {
    const { menu } = host();
    await nodeMenu(env, 'alice', menu, { closed: 0, edited: 0 });
    assert.ok(env.labels().includes('Open chat'), 'the agent keeps its own menu');
    assert.ok(!env.labels().includes('Change colour'));

    await env.click('Workspace Ops');
    assert.deepEqual(env.labels().slice(0, 2), ['Back', 'Change colour']);
    assert.ok(!env.labels().includes('Open chat'));

    await env.click('Back');
    assert.ok(env.labels().includes('Open chat'));
  } finally {
    await env.done();
  }
});

test('without a canvas behind it, a workspace keeps the one entry it had', async () => {
  const env = await setup();
  try {
    const counters = { closed: 0, edited: 0 };
    await nodeMenu(env, 'workspace:ops', null, counters);
    assert.equal(env.labels().length, 1);
    await env.click(env.labels()[0]!);
    assert.equal(counters.edited, 1);
  } finally {
    await env.done();
  }
});

/**
 * `agents.workspace.menu`: a plugin's entry, registered once, is painted
 * after the product's entries for whichever workspace the menu opened on.
 */
async function withPluginEntry(seen: string[]) {
  const { declareLayoutSlots } = await import('@/lib/plugin-host/client-plugin-host');
  const { clientContext } = await import('@/lib/plugin-host/loader');
  const { resetSlotsForTests } = await import('@/lib/plugin-host/slots');
  const { UI_KIT } = await import('@/lib/plugin-host/ui-kit');
  const React = await import('react');
  resetSlotsForTests();
  declareLayoutSlots();
  // Admitted like a third-party half: by the exact name its manifest declares.
  const ctx = clientContext('acme-workspace-tools', ['agents.workspace.menu']);
  const { MenuActionItem, useAgentsWorkspaceMenu } = UI_KIT as unknown as {
    MenuActionItem: typeof import('@/components/ui/menu-action-item').MenuActionItem;
    useAgentsWorkspaceMenu: typeof import('@/lib/agents-workspace-menu').useAgentsWorkspaceMenu;
  };
  function Export() {
    const menu = useAgentsWorkspaceMenu();
    if (!menu) return null;
    // A plugin writes plain JS: a data attribute is one more prop of the button.
    const props = {
      icon: React.createElement('svg', { 'data-acme-icon': '' }),
      'data-acme-entry': menu.workspace.slug,
    } as React.ComponentProps<typeof MenuActionItem>;
    return React.createElement(MenuActionItem, {
      ...props,
      onClick: () => seen.push(`${menu.workspace.slug}:${menu.workspace.name}:${menu.focused}:${menu.canManage}`),
    }, 'Export workspace');
  }
  ctx.slots.register({ slot: 'agents.workspace.menu' }, Export);
  return () => { ctx.dispose(); resetSlotsForTests(); };
}

test('a plugin adds an entry to a workspace\'s menu, after the product\'s, and reads the workspace', async () => {
  const env = await setup();
  const seen: string[] = [];
  const off = await withPluginEntry(seen);
  try {
    const counters = { closed: 0, edited: 0 };
    await nodeMenu(env, 'workspace:ops', host({ focused: true, canManage: false }).menu, counters);
    assert.deepEqual(env.labels().slice(0, 2), ['Show all workspaces', 'Export workspace']);
    const entry = env.items().find((item) => item.textContent === 'Export workspace')!;
    assert.equal(entry.getAttribute('data-acme-entry'), 'ops');
    assert.equal(entry.getAttribute('role'), 'menuitem');
    // The product's item look, and a picto that follows the item (rule 16).
    assert.ok(entry.classList.contains('group') && entry.classList.contains('focus:bg-accent'));
    assert.match(entry.querySelector('[data-acme-icon]')?.parentElement?.className ?? '', /group-focus:text-current/);
    assert.ok(entry.closest('[data-slot-region="agents.workspace.menu"]'), 'the plugins\' entries sit in their own group');

    await env.click('Export workspace');
    assert.deepEqual(seen, ['ops:Ops:true:false']);
    assert.equal(counters.closed, 1, 'choosing the entry closes the menu');
  } finally {
    await env.done();
    off();
  }
});

test('the arrow keys reach a plugin\'s entry like the product\'s own', async () => {
  const env = await setup();
  const off = await withPluginEntry([]);
  try {
    await nodeMenu(env, 'workspace:ops', host().menu, { closed: 0, edited: 0 });
    const focusItem = env.items().find((item) => item.textContent === 'Show only this workspace')!;
    await env.React.act(async () => { focusItem.focus(); });
    await env.React.act(async () => {
      focusItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      // The menu's roving focus moves on the next task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(document.activeElement?.textContent, 'Export workspace');
  } finally {
    await env.done();
    off();
  }
});

test('the lead\'s step into its workspace\'s menu shows the plugins\' entries too', async () => {
  const env = await setup();
  const seen: string[] = [];
  const off = await withPluginEntry(seen);
  try {
    await nodeMenu(env, 'alice', host().menu, { closed: 0, edited: 0 });
    assert.ok(!env.labels().includes('Export workspace'), 'not in the agent\'s own menu');
    await env.click('Workspace Ops');
    assert.ok(env.labels().includes('Export workspace'));
  } finally {
    await env.done();
    off();
  }
});
