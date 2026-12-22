/**
 * A project's window, split as a replaceable dialog: the host
 * (`ProjectEditDialog`, opened by the agents grid, a project's card, the
 * canvas and the chat's project menu) reads the record and keeps the calls to
 * the daemon; the product's window, the project's side panel, paints from
 * `useProjectEditDialog()`. The slot name `project.edit.dialog` is reserved,
 * not declared: no plugin can claim it before the client API that publishes it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Call = { url: string; method: string; body: unknown };

const ACME = { slug: 'acme', name: 'Acme', color: '#112233', icon: '', workspace: 'work', cwd: '/srv/acme', speech: '' };
/** The colour the daemon draws from the name "Acme": the same formula as `autoColor`. */
const AUTO_ACME = '#d742b4';

/** The workspaces, in the order the projects page lists them. */
const WORKSPACES = [
  { slug: 'home', name: 'Home', color: '#22aa44', lead_agent: null, projects: [] },
  { slug: 'work', name: 'work', color: '#3355ff', lead_agent: null, projects: ['acme'] },
];

type Refusal = { status: number; body: unknown };

async function mount(slug: string | null, opts: {
  agentsLeft?: string[];
  agents?: unknown[];
  tab?: string;
  /** The daemon's refusal of a write naming this field (PUT), or of every creation (`create`). */
  refuse?: Partial<Record<'cwd' | 'create', Refusal>>;
} = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Element', 'Node',
    'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'HTMLTextAreaElement', 'SVGElement', 'Event',
    'CustomEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'getComputedStyle', 'localStorage']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // What Radix Select asks of a browser and jsdom does not have.
  const proto = dom.window.Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.setPointerCapture = () => {};
  proto.releasePointerCapture = () => {};
  // Records the sections the panel scrolls to: a section asked by the opener, nothing for the form.
  const scrolled: string[] = [];
  proto.scrollIntoView = function scrollIntoView(this: Element) {
    scrolled.push(this.getAttribute('data-project-section') ?? this.tagName);
  };

  const calls: Call[] = [];
  let agentsLeft = opts.agentsLeft ?? [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) as unknown : null });
    if (url === '/api/ui/projects' && method === 'GET') {
      return Response.json({ projects: [ACME, { slug: 'beta', name: 'Beta' }] });
    }
    if (url === '/api/ui/projects' && method === 'POST') {
      if (opts.refuse?.create) return Response.json(opts.refuse.create.body, { status: opts.refuse.create.status });
      return Response.json({ ok: true });
    }
    if (url === '/api/ui/agents' && method === 'GET') return Response.json({ agents: opts.agents ?? [] });
    if (url === '/api/ui/workspaces' && method === 'GET') return Response.json({ workspaces: WORKSPACES });
    if (/^\/api\/ui\/projects\/[^/]+\/meta$/.test(url) && method === 'PUT') {
      const sent = JSON.parse(String(init.body)) as { color?: string; cwd?: string };
      if (sent.cwd !== undefined && opts.refuse?.cwd) return Response.json(opts.refuse.cwd.body, { status: opts.refuse.cwd.status });
      // The daemon answers with what it stored: an emptied colour comes back drawn from the name.
      return Response.json({ meta: { color: sent.color === '' ? AUTO_ACME : sent.color ?? ACME.color } });
    }
    if (url.startsWith('/api/ui/projects/acme') && method === 'DELETE') {
      if (agentsLeft.length && !url.includes('?agents=')) return Response.json({ agents: agentsLeft }, { status: 409 });
      agentsLeft = [];
      return Response.json({ ok: true });
    }
    return Response.json({ error: 'not_found' }, { status: 404 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const { answerConfirmsForTests } = await import('./confirm-dialog/confirm-dialog-context');
  answerConfirmsForTests(() => true);
  const { ProjectEditDialog } = await import('./project-edit-dialog');
  const events: string[] = [];
  const root = createRoot(document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  await React.act(async () => {
    root.render(React.createElement(ProjectEditDialog, {
      slug, tab: opts.tab, onSaved: () => events.push('saved'), onClose: () => events.push('closed'),
    }));
  });
  await settle();
  const byText = (text: string) => Array.from(dom.window.document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ?? null;
  const click = async (el: Element | null) => {
    assert.ok(el);
    await React.act(async () => { (el as HTMLElement).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    await settle();
  };
  const named = (label: string) => dom.window.document.querySelector(`[aria-label="${label}"]`);
  /** A tab answers the press, a menu's trigger the pointer: both, as a mouse gives them. */
  const press = async (el: Element | null) => {
    assert.ok(el);
    await React.act(async () => {
      el.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false, pointerType: 'mouse' }));
      el.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await settle();
  };
  const type = async (el: Element | null, value: string) => {
    assert.ok(el instanceof dom.window.HTMLInputElement || el instanceof dom.window.HTMLTextAreaElement);
    const proto = el instanceof dom.window.HTMLInputElement ? dom.window.HTMLInputElement.prototype : dom.window.HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    await React.act(async () => {
      el.focus();
      setter?.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await settle();
  };
  /** Leaves a field: React's onBlur listens to focusout. */
  const leave = async (el: Element | null) => {
    assert.ok(el instanceof dom.window.HTMLElement);
    await React.act(async () => {
      el.focus();
      el.blur();
    });
    await settle();
  };
  const field = (name: string) => dom.window.document.querySelector<HTMLInputElement>(`#project-field-${name}-input`);
  const puts = () => calls.filter((c) => c.method === 'PUT');
  /** The sections shown, in their order: neither hidden nor left empty by a section with nothing to show. */
  const sections = () => Array.from(dom.window.document.querySelectorAll<HTMLElement>('[data-project-section]'))
    .filter((section) => !section.hidden && section.childElementCount > 0)
    .map((section) => section.getAttribute('data-project-section'));
  /** Opens the workspace menu and picks the option of `value`. */
  const pickWorkspace = async (value: string) => {
    await press(dom.window.document.querySelector('[data-project-workspace-select]'));
    const option = dom.window.document.querySelector(`[role="option"][data-project-workspace-option="${value}"]`);
    assert.ok(option, `option ${value}`);
    await click(option);
  };
  const options = async () => {
    await press(dom.window.document.querySelector('[data-project-workspace-select]'));
    const listed = Array.from(dom.window.document.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? '');
    await React.act(async () => {
      dom.window.document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    return listed;
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    // The dialog's focus scope hands the focus back on a timer after unmounting:
    // let it run while the window's globals are still installed.
    await new Promise((r) => setTimeout(r, 10));
    answerConfirmsForTests(null);
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { document: dom.window.document, calls, events, byText, click, named, press, type, leave, field, puts, sections, scrolled, pickWorkspace, options, settle, unmount };
}

test('project.edit.dialog is reserved, not declared: no plugin claims it before its client API', async () => {
  const { PROJECT_EDIT_DIALOG_SLOT, resetSlotsForTests, slotKind } = await import('@/lib/plugin-host/slots');
  const { clientContext } = await import('@/lib/plugin-host/loader');
  assert.equal(PROJECT_EDIT_DIALOG_SLOT, 'project.edit.dialog');
  resetSlotsForTests();
  assert.equal(slotKind(PROJECT_EDIT_DIALOG_SLOT), null);
  const plugin = clientContext('acme-window', [PROJECT_EDIT_DIALOG_SLOT]);
  assert.throws(() => plugin.slots.register({ slot: PROJECT_EDIT_DIALOG_SLOT }, () => null), /not declared/);
});

test('the panel is one scroll of sections, no tabs, the form first with every field open', async () => {
  const view = await mount('acme');
  try {
    assert.ok(view.document.querySelector('[data-project-panel]'), 'the side panel, not a centred popup');
    assert.equal(view.document.querySelector('[data-project-panel] h2')?.textContent, 'Acme', 'the name, from the record the host read');
    assert.equal(view.document.querySelector('[data-project-panel-workspace]')?.textContent, 'work');
    assert.equal(view.document.querySelectorAll('[role="tab"], [role="tablist"]').length, 0, 'no tabs');
    assert.deepEqual(view.sections(), ['project', 'secrets'], 'no agent, nothing waiting, no state line, no integration: the form and the secrets, which always say who receives what');
    assert.equal(view.document.querySelector('[data-project-section="project"] h4')?.textContent, 'Project', 'under its short label');
    assert.ok(view.document.querySelector('[data-project-section="project"] [data-project-form="edit"]'));
    assert.ok(!view.document.querySelector('[data-project-panel-work]'), 'no "nothing waits" row, no "no mission" row');
    assert.equal(view.field('name')?.value, 'Acme');
    assert.equal(view.field('slug')?.value, 'acme');
    assert.ok(view.field('slug')?.readOnly, 'the slug is the project\'s for good: the daemon has no rename');
    assert.equal(view.field('cwd')?.value, '/srv/acme');
    assert.ok(!view.document.querySelector('[aria-label^="Change"]'), 'no Edit button left');
    assert.equal(view.document.querySelector('[data-project-save-state]')?.textContent, '', 'nothing saved yet');
    assert.equal(view.puts().length, 0);
  } finally {
    await view.unmount();
  }
});

test('"Project settings…" still asks for `settings`: the panel opens on its form, at the top', async () => {
  const view = await mount('acme', { tab: 'settings' });
  try {
    assert.ok(view.document.querySelector('[data-project-section="project"] [data-project-form="edit"]'));
    assert.ok(!view.document.querySelector('[data-project-section="settings"]'));
    assert.deepEqual(view.scrolled, [], 'the form is at the top already: nothing scrolls');
  } finally {
    await view.unmount();
  }
});

test('Git and Services are the project\'s state lines, and a section none of its lines paints is hidden', async () => {
  const { clientContext } = await import('@/lib/plugin-host/loader');
  const { useProjectSignal } = await import('./project-signal/project-signal');
  const React = await import('react');
  // The git line has nothing to say (not a repository); a plugin's CI line has.
  const quiet = () => null;
  const ci = () => {
    const signal = useProjectSignal();
    return React.createElement('div', { 'data-ci-line': `${signal?.project}:${signal?.mode}` }, 'CI passed');
  };
  const disposers = [
    clientContext('@timon/git', ['project.signal']).slots.register({ slot: 'project.signal', order: 10 }, quiet),
    clientContext('acme-ci', ['project.signal']).slots.register({ slot: 'project.signal', order: 40 }, ci),
  ];
  const view = await mount('acme');
  try {
    assert.deepEqual(view.sections(), ['project', 'services', 'secrets'], 'Git hidden, Services shown after the form');
    const services = view.document.querySelector('[data-project-section="services"]');
    assert.equal(services?.querySelector('h4')?.textContent, 'Services');
    assert.ok(services?.querySelector('[data-ci-line="acme:panel"]'), 'the plugin\'s line, in the panel\'s mode');
    assert.ok(!(services?.textContent ?? '').includes('Containers'), 'no container row of the panel\'s own');
  } finally {
    await view.unmount();
    for (const dispose of disposers) dispose();
  }
});

test('an opener asking for a section scrolls to it once its lines paint; a section that never shows scrolls nothing', async () => {
  const { clientContext } = await import('@/lib/plugin-host/loader');
  const React = await import('react');
  const ci = () => React.createElement('div', { 'data-ci-line': '' }, 'CI passed');
  const dispose = clientContext('acme-ci', ['project.signal']).slots.register({ slot: 'project.signal', order: 40 }, ci);
  try {
    const services = await mount('acme', { tab: 'services' });
    try {
      assert.deepEqual(services.scrolled, ['services']);
    } finally {
      await services.unmount();
    }
    const git = await mount('acme', { tab: 'git' });
    try {
      assert.deepEqual(git.scrolled, [], 'no git line paints: the panel stays on its form');
    } finally {
      await git.unmount();
    }
  } finally {
    dispose();
  }
});

test('a click on an agent opens its conversation, and its chat icon names the gesture in a tooltip', async () => {
  const view = await mount('acme', { agents: [{ name: 'acme.coder', project: 'acme', role: 'coder' }, { name: 'other.coder', project: 'beta' }] });
  try {
    assert.deepEqual(view.sections(), ['project', 'agents', 'secrets'], 'the agents, second');
    const rows = Array.from(view.document.querySelectorAll('[data-project-agent]')).map((row) => row.getAttribute('data-project-agent'));
    assert.deepEqual(rows, ['acme.coder'], 'the project\'s agents only');
    const open = view.document.querySelector('[data-project-agent="acme.coder"] [data-project-agent-open]');
    assert.equal(open?.tagName, 'A', 'the agent itself is the link');
    assert.equal(open?.getAttribute('href'), '/chat?agent=acme.coder');
    const icon = view.document.querySelector('[data-project-agent="acme.coder"] a:not([data-project-agent-open])');
    assert.equal(icon?.getAttribute('aria-label'), open?.getAttribute('aria-label'));
    assert.equal(icon?.getAttribute('title'), null, 'a real tooltip, not the browser\'s title');
    await view.click(open);
    assert.ok(view.events.includes('closed'), 'the panel leaves for the conversation');
  } finally {
    await view.unmount();
  }
});

test('a text field saves once left, alone, and nothing leaves while its value is the stored one', async () => {
  const view = await mount('acme');
  try {
    await view.leave(view.field('name'));
    assert.equal(view.puts().length, 0, 'left unchanged: no call');
    await view.type(view.field('name'), 'Acme Corp');
    assert.equal(view.puts().length, 0, 'the pause has not run out yet');
    await view.leave(view.field('name'));
    assert.deepEqual(view.puts().map((c) => [c.url, c.body]), [['/api/ui/projects/acme/meta', { slug: 'acme', name: 'Acme Corp' }]], 'the field alone');
    await new Promise((r) => setTimeout(r, 700));
    await view.settle();
    await view.leave(view.field('name'));
    assert.equal(view.puts().length, 1, 'neither the pause nor a second blur writes it again');
    assert.deepEqual(view.events, ['saved'], 'the caller reloads, the panel stays');
    assert.equal(view.document.querySelector('[data-project-panel] h2')?.textContent, 'Acme Corp');
    assert.equal(view.document.querySelector('[data-project-save-state]')?.textContent, 'Saved');
    assert.equal(view.field('name')?.value, 'Acme Corp');
  } finally {
    await view.unmount();
  }
});

test('a pause in the typing saves without leaving the field, the last value winning', async () => {
  const view = await mount('acme');
  try {
    await view.type(view.field('speech'), 'Ships');
    await view.type(view.field('speech'), 'Ships rockets');
    await new Promise((r) => setTimeout(r, 700));
    await view.settle();
    assert.deepEqual(view.puts().map((c) => c.body), [{ slug: 'acme', speech: 'Ships rockets' }], 'one write, of the last value');
  } finally {
    await view.unmount();
  }
});

test('a refusal stays under its field with what was typed, and is not sent again', async () => {
  const refusal = { status: 403, body: { error: 'cwd must be an existing directory on the host: "/nope" (ENOENT)', code: 'project_cwd_denied' } };
  const view = await mount('acme', { refuse: { cwd: refusal } });
  try {
    await view.type(view.field('cwd'), '/nope');
    await view.leave(view.field('cwd'));
    assert.equal(view.puts().length, 1);
    const error = view.document.querySelector('[data-project-field-error="cwd"]');
    assert.match(error?.textContent ?? '', /existing directory/);
    assert.equal(view.field('cwd')?.value, '/nope', 'what was typed is kept');
    assert.equal(view.field('cwd')?.getAttribute('aria-invalid'), 'true');
    await view.leave(view.field('cwd'));
    assert.equal(view.puts().length, 1, 'the same refused value is not sent again');
    assert.ok(!view.events.includes('saved'));
  } finally {
    await view.unmount();
  }
});

test('an emptied working directory is never written: leaving the field puts the path back', async () => {
  const view = await mount('acme');
  try {
    await view.type(view.field('cwd'), '');
    await new Promise((r) => setTimeout(r, 700));
    await view.settle();
    assert.equal(view.puts().length, 0, 'the pause does not clear it');
    await view.leave(view.field('cwd'));
    assert.equal(view.puts().length, 0);
    assert.equal(view.field('cwd')?.value, '/srv/acme');
  } finally {
    await view.unmount();
  }
});

test('the workspace is a menu of the workspaces in the page\'s order, then None, saved on the pick', async () => {
  const view = await mount('acme');
  try {
    assert.ok(!view.document.querySelector('[data-project-field="workspace"] input'), 'no free field');
    assert.match(view.document.querySelector('[data-project-workspace-select]')?.textContent ?? '', /work/);
    assert.deepEqual(await view.options(), ['Home', 'work', 'None (unsorted)']);
    await view.pickWorkspace('home');
    assert.deepEqual(view.puts().map((c) => c.body), [{ slug: 'acme', workspace: 'Home' }], 'the workspace\'s name, at once');
    assert.equal(view.document.querySelector('[data-project-panel-workspace]')?.textContent, 'Home', 'the head follows');
    await view.pickWorkspace(':none');
    assert.deepEqual(view.puts()[1]?.body, { slug: 'acme', workspace: '' }, 'None clears it');
    assert.equal(view.document.querySelector('[data-project-panel-workspace]')?.textContent, 'No workspace');
  } finally {
    await view.unmount();
  }
});

test('the head menu deletes; refused for the agents left, it asks their fate, then deletes with it', async () => {
  const view = await mount('acme', { agentsLeft: ['acme.coder', 'acme.reviewer'] });
  try {
    await view.press(view.document.querySelector('[data-project-panel-menu]'));
    const item = Array.from(view.document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.trim() === 'Delete');
    assert.ok(item, 'Delete is in the head menu');
    await view.click(item);
    assert.deepEqual(view.events, [], 'nothing closes on the refusal');
    assert.match(view.document.body.textContent ?? '', /acme\.coder, acme\.reviewer/);
    const select = view.document.querySelector('select');
    assert.ok(select, 'move is preselected, towards another project');
    assert.equal((select as HTMLSelectElement).value, 'beta');
    await view.click(view.byText('Delete the project'));
    const deletes = view.calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    assert.deepEqual(deletes, ['/api/ui/projects/acme', '/api/ui/projects/acme?agents=move&to=beta']);
    assert.deepEqual(view.events, ['saved', 'closed']);
  } finally {
    await view.unmount();
  }
});

test('creation: the same form, empty, written by Create; then each field saves by itself', async () => {
  const view = await mount(null);
  try {
    assert.ok(!view.document.querySelector('[data-project-panel-menu]'), 'nothing to delete yet');
    assert.ok(!view.calls.some((c) => c.url === '/api/ui/projects' && c.method === 'GET'));
    assert.ok(view.document.querySelector('[data-project-form="create"]'));
    assert.equal(view.document.activeElement, view.field('name'), 'the name takes the focus');
    await view.type(view.field('name'), 'Acme Labs');
    assert.equal(view.field('slug')?.value, 'acme-labs', 'the slug follows the name');
    await view.leave(view.field('name'));
    assert.equal(view.calls.filter((c) => c.method !== 'GET').length, 0, 'nothing is written before Create');
    await view.pickWorkspace('work');
    assert.equal(view.calls.filter((c) => c.method !== 'GET').length, 0, 'a pick neither');
    await view.click(view.document.querySelector('[data-project-create]'));
    const post = view.calls.filter((c) => c.method === 'POST' && c.url === '/api/ui/projects');
    assert.deepEqual(post.map((c) => c.body), [{ slug: 'acme-labs', name: 'Acme Labs', workspace: 'work' }]);
    assert.deepEqual(view.events, ['saved'], 'the panel stays open');
    assert.ok(view.document.querySelector('[data-project-section="project"] [data-project-form="edit"]'), 'on the new project\'s form');
    assert.equal(view.field('name')?.value, 'Acme Labs', 'what was written, without a blank beat');
    await view.type(view.field('speech'), 'Labs');
    await view.leave(view.field('speech'));
    assert.deepEqual(view.puts().map((c) => [c.url, c.body]), [['/api/ui/projects/acme-labs/meta', { slug: 'acme-labs', speech: 'Labs' }]]);
  } finally {
    await view.unmount();
  }
});

test('creation: a missing name and a slug already taken show under their field, the draft kept', async () => {
  const taken = { status: 400, body: { error: 'The project change was refused', code: 'project_refused', params: { detail: 'project already exists: "acme"' } } };
  const view = await mount(null, { refuse: { create: taken } });
  try {
    await view.click(view.document.querySelector('[data-project-create]'));
    assert.equal(view.document.querySelector('[data-project-field-error="name"]')?.textContent, 'A name is required.');
    assert.equal(view.calls.filter((c) => c.method === 'POST').length, 0, 'refused before the daemon');
    await view.type(view.field('name'), 'Acme');
    assert.ok(!view.document.querySelector('[data-project-field-error="name"]'), 'typing clears its error');
    await view.click(view.document.querySelector('[data-project-create]'));
    assert.equal(view.calls.filter((c) => c.method === 'POST').length, 1);
    assert.equal(view.document.querySelector('[data-project-field-error="slug"]')?.textContent, 'Another project already uses this slug.');
    assert.equal(view.field('slug')?.value, 'acme', 'the slug typed is kept');
    assert.ok(view.document.querySelector('[data-project-form="create"]'), 'still a creation');
    await view.type(view.field('slug'), 'acme!');
    await view.click(view.document.querySelector('[data-project-create]'));
    assert.match(view.document.querySelector('[data-project-field-error="slug"]')?.textContent ?? '', /Invalid slug/);
    assert.equal(view.calls.filter((c) => c.method === 'POST').length, 1, 'an invalid slug is refused before the daemon');
  } finally {
    await view.unmount();
  }
});

test('the Archived switch saves the status at once, archived then active', async () => {
  const view = await mount('acme');
  try {
    const sw = () => view.document.querySelector('[data-project-status-switch]');
    assert.equal(sw()?.getAttribute('aria-checked'), 'false');
    await view.click(sw());
    assert.deepEqual(view.puts().map((c) => c.body), [{ slug: 'acme', status: 'archived' }]);
    assert.equal(sw()?.getAttribute('aria-checked'), 'true');
    await view.click(sw());
    assert.deepEqual(view.puts()[1]?.body, { slug: 'acme', status: 'active' });
  } finally {
    await view.unmount();
  }
});

test('"Auto" really clears the colour, at once; another field saved afterwards does not send it', async () => {
  const { autoColor } = await import('@/lib/project-visual');
  assert.equal(autoColor('Acme'), AUTO_ACME, 'the stand-in daemon draws the same colour as the app');
  const view = await mount('acme');
  try {
    assert.equal(view.field('color')?.value, '#112233');
    await view.click(view.document.querySelector('[data-project-color-auto]'));
    assert.deepEqual(view.puts().map((c) => c.body), [{ slug: 'acme', color: '' }], 'the emptied colour is sent, at once');
    assert.equal(view.field('color')?.value, '', 'the field reads automatic');
    assert.equal(view.document.querySelector('[data-project-color-auto]')?.getAttribute('aria-pressed'), 'true');
    await view.leave(view.field('color'));
    assert.equal(view.puts().length, 1, 'leaving the automatic colour writes nothing');

    await view.type(view.field('name'), 'Acme Two');
    await view.leave(view.field('name'));
    assert.deepEqual(view.puts()[1]?.body, { slug: 'acme', name: 'Acme Two' }, 'the colour is not sent again');
  } finally {
    await view.unmount();
  }
});

test('the field a refusal is about is read from the daemon\'s words', async () => {
  const { fieldOfRefusal } = await import('./project-edit-dialog');
  assert.equal(fieldOfRefusal('project already exists: "acme"'), 'slug');
  assert.equal(fieldOfRefusal('invalid slug "a b"'), 'slug');
  assert.equal(fieldOfRefusal('icon: an emoji or short text'), 'icon');
  assert.equal(fieldOfRefusal('cwd must be an absolute path: "x"'), 'cwd');
  assert.equal(fieldOfRefusal('unknown workspace "x" (known: none)'), 'workspace');
  assert.equal(fieldOfRefusal('database is locked'), null);
});
