/**
 * The Skills space: every source has its origin, a card says who holds a
 * skill, giving and removing write attachments, what the account may not do is
 * shut, a refused import says why and a deletion names who loses the skill.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Skill } from '@/lib/skill-sources';
import type { PluginsArea } from '../area-data';

type Call = { url: string; method: string; body: unknown };

const skill = (id: string, extra: Partial<Skill> = {}): Skill => ({
  id, title: id, description: `About ${id}`, source: 'timon', format: 'timon', scope: 'global',
  path: `/home/me/.timon/skills/${id}/SKILL.md`, editable: true, size: 10, updated_at: Date.now(), ...extra,
});

const SKILLS: Skill[] = [
  skill('follow-up', { title: 'Follow up', allowed_tools: ['WebFetch'] }),
  skill('timon-task'),
  skill('bare', { description: '' }),
  skill('seo', { source: 'claude-user', format: 'claude-skill', path: '/home/me/.claude/skills/seo/SKILL.md' }),
  skill('repo', { source: 'project', format: 'claude-skill', scope: 'project', path: '/work/.claude/skills/repo/SKILL.md' }),
  skill('mail:triage', { source: 'plugin', format: 'claude-skill', editable: false, path: '/home/me/.claude/plugins/mail/SKILL.md' }),
];

const ATTACHMENTS = [
  { id: 1, skill: 'follow-up', scope: 'agent', target: 'nora', mode: 'include', exclude: false },
  { id: 2, skill: 'follow-up', scope: 'role', target: 'coder', mode: 'include', exclude: false },
];

const AGENTS = [
  { name: 'nora', display_name: 'Nora', role: 'writer', allowed_tools: [] },
  { name: 'ada', display_name: 'Ada', role: 'coder', allowed_tools: ['WebFetch'] },
  { name: 'leo', display_name: 'Leo', role: 'writer', allowed_tools: [] },
];

type Options = {
  manage?: boolean;
  superadmin?: boolean;
  attachments?: { status: number };
  post?: { status: number; body: unknown };
  importReply?: { status: number; body: unknown };
  skills?: Skill[];
};

async function mount(ctx: TestContext, opts: Options = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/plugins/skills', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'MutationObserver', 'NodeFilter', 'DOMParser', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('self', dom.window);
  dom.window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const calls: Call[] = [];
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost/');
    const method = init?.method ?? 'GET';
    calls.push({ url: url.pathname + url.search, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const path = url.pathname;
    if (path === '/api/ui/auth/me') {
      return Response.json({ user: { id: 'u', is_superadmin: opts.superadmin === true }, can: { 'agents:manage': opts.manage ?? true, 'agents:privileged-config': false } });
    }
    if (path.endsWith('/import')) return Response.json(opts.importReply?.body ?? {}, { status: opts.importReply?.status ?? 201 });
    if (method === 'POST') return Response.json(opts.post?.body ?? { id: 9 }, { status: opts.post?.status ?? 200 });
    if (method === 'DELETE') return Response.json({ ok: true });
    if (path === '/api/ui/skill-attachments') {
      return opts.attachments ? Response.json({ error: 'no' }, { status: opts.attachments.status }) : Response.json({ attachments: ATTACHMENTS });
    }
    if (path === '/api/ui/agents') return Response.json({ agents: AGENTS });
    if (path === '/api/ui/skills') return Response.json({ skills: opts.skills ?? SKILLS });
    if (path.startsWith('/api/ui/skills/')) {
      return Response.json({ content: '---\nname: x\n---\nRead the **diff** first.\n' });
    }
    return Response.json({}, { status: 404 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { PathnameContext, SearchParamsContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { resetSlotsForTests } = await import('@/lib/plugin-host/slots');
  const { setLocale } = await import('@/lib/i18n');
  const { refreshMe } = await import('@/hooks/use-me');
  const { AreaSourcesProvider } = await import('../sources');
  const { AreaNavProvider } = await import('../area-nav');
  const { PluginsAreaProvider } = await import('../area-data');
  const { loadSkills } = await import('./source');
  resetSlotsForTests();
  setLocale('en');
  await refreshMe();

  const read = await loadSkills(new AbortController().signal);
  const empty = { items: [], partial: false, status: 'ready' as const, slow: false, retry: () => {} };
  const moves: string[] = [];
  const router = { push: (to: string) => moves.push(to), replace: (to: string) => moves.push(to), back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;

  const root = createRoot(document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  ctx.after(async () => {
    await act(() => root.unmount());
    // Radix gives the focus back after its portal is gone.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });

  async function show(screen: 'home' | 'origin' | 'nav' | 'item' | 'import', pathname: string) {
    const screens = {
      home: (await import('./screens/home-screen')).SkillsHomeScreen,
      origin: (await import('./screens/origin-screen')).SkillsOriginScreen,
      nav: (await import('../plugins-nav')).PluginsNav,
      item: (await import('./screens/item-screen')).SkillItemScreen,
      import: (await import('./screens/import-screen')).SkillsImportScreen,
    };
    const area = { installed: [], views: [], catalogOn: true, canInstall: false, fixed: false, failure: null } as unknown as PluginsArea;
    const sources = { offered: ['skills' as const], connectors: empty, skills: { ...read, status: 'ready' as const, slow: false, retry: () => {} } };
    await act(() => root.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(PathnameContext.Provider, { value: pathname },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
            React.createElement(AreaNavProvider, { value: { previous: null, back: () => {} } },
              React.createElement(PluginsAreaProvider, { value: area },
                React.createElement(AreaSourcesProvider, { value: sources }, React.createElement(screens[screen])))))))),
    );
    await flush();
  }

  const click = async (element: Element | null | undefined) => {
    assert.ok(element, 'the control is on screen');
    await act(() => { (element as HTMLElement).click(); });
    await flush();
  };
  const named = (label: string) => document.querySelector(`[aria-label="${label}"]`);
  const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
  const card = (id: string) => document.querySelector(`[data-item-row="${id}"]`);
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { read, calls, writes, moves, act, flush, show, click, named, button, card, window: dom.window };
}

test('every source has an origin the sidebar lists; nothing tells an imported copy apart', async () => {
  const { skillOrigin } = await import('./source');
  const { SKILL_ORIGINS, skillsLocation } = await import('@/lib/plugins-routes');
  assert.deepEqual(SKILLS.map((s) => [s.id, skillOrigin(s)]), [
    ['follow-up', 'timon'], ['timon-task', 'timon'], ['bare', 'timon'], ['seo', 'global'], ['repo', 'project'], ['mail:triage', 'plugin'],
  ]);
  for (const s of SKILLS) assert.ok(SKILL_ORIGINS.includes(skillOrigin(s)), s.id);
  assert.deepEqual(SKILL_ORIGINS, ['timon', 'global', 'project', 'plugin']);
  assert.deepEqual(skillsLocation('/plugins/skills/origin/imported'), { view: 'home' });
});

test('the list says who holds each Timon skill, a role included', async (t) => {
  const w = await mount(t);
  const holders = Object.fromEntries(w.read.items.map((e) => [e.skill.id, e.item.usedBy.map((a) => a.name)]));
  assert.deepEqual(holders['follow-up'], ['Ada', 'Nora']);
  assert.deepEqual(holders.seo, []);
  assert.equal(w.read.partial, false);
});

test('without the right to read the attachments, the list stays whole and names nobody', async (t) => {
  const w = await mount(t, { attachments: { status: 403 } });
  assert.equal(w.read.items.length, SKILLS.length);
  assert.equal(w.read.partial, false);
  assert.ok(w.read.items.every((e) => e.item.usedBy.length === 0));
});

test('a read of the attachments that breaks is said, the skills are still there', async (t) => {
  const w = await mount(t, { attachments: { status: 500 } });
  assert.equal(w.read.items.length, SKILLS.length);
  assert.equal(w.read.partial, true);
});

test('Discover files the cards by origin, each with what can be done with it', async (t) => {
  const w = await mount(t);
  await w.show('home', '/plugins/skills');
  assert.deepEqual(Array.from(document.querySelectorAll('[data-origin]')).map((s) => s.getAttribute('data-origin')), ['timon', 'global', 'project', 'plugin']);
  assert.ok(!document.querySelector('[data-source]'), 'the sources are told apart on the origin\'s page');
  assert.ok(!document.querySelector('a[href="/plugins/skills/origin/timon"]'), 'nothing more to see there');
  assert.ok(w.card('follow-up')?.querySelector('[data-skill-give]'));
  assert.match(w.card('follow-up')?.textContent ?? '', /2 agents/);
  assert.ok(w.card('seo')?.querySelector('[data-skill-import]'));
  assert.match(w.card('seo')?.textContent ?? '', /Not available in missions/);
  assert.equal(w.card('repo')?.querySelectorAll('button').length, 0, 'a project skill is neither given nor imported');
  assert.match(w.card('mail:triage')?.textContent ?? '', /From the mail plugin/);
  assert.match(w.card('mail:triage')?.textContent ?? '', /Read-only/);
  assert.match(w.card('bare')?.textContent ?? '', /No description yet\./);
});

const MANY = Array.from({ length: 8 }, (_, i) => skill(`rule-${i + 1}`));

test('Discover shows six cards of an origin, its page holds them all', async (t) => {
  const w = await mount(t, { skills: [...MANY, ...SKILLS] });
  await w.show('home', '/plugins/skills');
  const own = () => document.querySelectorAll('[data-origin="timon"] [data-item-row]').length;
  assert.equal(own(), 6);
  assert.equal(document.querySelector('[data-origin="timon"] a[href="/plugins/skills/origin/timon"]')?.textContent, 'See all');
  assert.ok(!document.querySelector('[data-page-toc]'));
  await w.show('origin', '/plugins/skills/origin/timon');
  assert.equal(own(), MANY.length + 3);
  assert.equal(document.querySelectorAll('[data-source]').length, 0, 'one source: nothing to tell apart');
});

test('closing the form of a new skill gives the keyboard back to its button', async (t) => {
  const h = await mount(t);
  await h.show('home', '/plugins/skills');
  const write = document.querySelector<HTMLButtonElement>('[data-skill-write]');
  assert.ok(write, 'the control is on screen');
  write.focus();
  await h.click(write);
  await h.click(h.button('Cancel'));
  // Radix gives the focus back after its portal is gone.
  await h.act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  assert.equal(document.activeElement === write, true);
});

test('the sidebar counts every origin, an empty one included', async (t) => {
  const w = await mount(t, { skills: [skill('follow-up')] });
  await w.show('nav', '/plugins/skills');
  const entry = document.querySelector('a[href="/plugins/skills/origin/plugin"]');
  assert.equal(entry?.textContent, 'Plugins0');
});

test('a skill a Timon plugin created says so and leads nowhere once the plugin is gone', async (t) => {
  const w = await mount(t, { skills: [skill('triage', { provided_by: 'mail' })] });
  await w.show('origin', '/plugins/skills/origin/plugin');
  assert.match(w.card('triage')?.textContent ?? '', /Provided by mail/);
  assert.equal(w.card('triage')?.querySelectorAll('[data-provided-by]').length, 0, 'no page to open');
  assert.match(document.querySelector('[data-origin="plugin"]')?.textContent ?? '', /Plugins created these/);
});

test('"Who can use it?": ticking gives, unticking what comes from a role excludes', async (t) => {
  const w = await mount(t);
  await w.show('home', '/plugins/skills');
  await w.click(w.card('follow-up')?.querySelector('[data-skill-give]'));
  assert.match(document.body.textContent ?? '', /Who can use it\?/);
  const box = (name: string) => document.querySelector(`[data-holder="${name}"] input`) as HTMLInputElement;
  assert.deepEqual([box('nora').checked, box('ada').checked, box('leo').checked], [true, true, false]);
  assert.match(document.querySelector('[data-holder="leo"]')?.textContent ?? '', /Does not have WebFetch yet/);
  assert.equal(w.button('Save')?.disabled, true, 'nothing changed');
  await w.click(box('leo'));
  assert.match(document.querySelector('[data-holder="leo"] [data-tools-added]')?.textContent ?? '', /WebFetch without asking/);
  await w.click(box('ada'));
  await w.click(w.button('Save'));
  assert.deepEqual(w.writes().map((c) => c.body), [
    { skill: 'follow-up', scope: 'agent', target: 'ada', mode: 'include', exclude: true },
    { skill: 'follow-up', scope: 'agent', target: 'leo', mode: 'include', exclude: false },
  ]);
});

test('unticking an agent\'s own attachment removes it', async (t) => {
  const w = await mount(t);
  await w.show('home', '/plugins/skills');
  await w.click(w.card('follow-up')?.querySelector('[data-skill-give]'));
  await w.click(document.querySelector('[data-holder="nora"] input'));
  await w.click(w.button('Save'));
  assert.deepEqual(w.writes().map((c) => [c.method, c.url]), [['DELETE', '/api/ui/skill-attachments/1']]);
});

test('a refused write keeps the dialog open and says why', async (t) => {
  const w = await mount(t, { post: { status: 403, body: { reason: 'skill adds Bash(git:*)' } } });
  await w.show('home', '/plugins/skills');
  await w.click(w.card('follow-up')?.querySelector('[data-skill-give]'));
  await w.click(document.querySelector('[data-holder="leo"] input'));
  await w.click(w.button('Save'));
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /Leo — Refused: skill adds Bash\(git:\*\)/);
});

test('without agents:manage, the boxes are shut and the dialog says why', async (t) => {
  const w = await mount(t, { manage: false });
  await w.show('home', '/plugins/skills');
  await w.click(w.card('follow-up')?.querySelector('[data-skill-give]'));
  const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('[data-holder] input'));
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((b) => b.disabled));
  assert.match(document.body.textContent ?? '', /needs the agents:manage permission/);
});

test('a refused import says why and imports nothing', async (t) => {
  const w = await mount(t, { importReply: { status: 409, body: { code: 'skill_exists' } } });
  await w.show('import', '/plugins/skills/import');
  await w.click(w.card('seo')?.querySelector('[data-skill-import]'));
  await w.click(w.button('Import into Timon'));
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /already exists/);
  assert.deepEqual(w.moves, []);
});

test('the page of a skill: what the agent reads, its tools, and its gestures', async (t) => {
  const w = await mount(t);
  await w.show('item', '/plugins/skills/item/follow-up');
  assert.equal(document.querySelector('[data-skill-content] strong')?.textContent, 'diff');
  assert.doesNotMatch(document.querySelector('[data-skill-content]')?.textContent ?? '', /name: x/);
  assert.match(document.querySelector('[data-skill-tools]')?.textContent ?? '', /WebFetch/);
  assert.ok(w.named('Edit the skill'));
  assert.ok(w.named('Delete the skill'));
  await w.click(Array.from(document.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent?.startsWith('Agents')));
  assert.equal(document.querySelectorAll('[data-skill-agents] [role="switch"]').length, 3);
  await w.click(w.named('Give Follow up to Leo'));
  assert.deepEqual(w.writes().map((c) => c.body), [{ skill: 'follow-up', scope: 'agent', target: 'leo', mode: 'include', exclude: false }]);
});

test('a plugin skill and, but for the operator, a shipped one are read only', async (t) => {
  const w = await mount(t);
  for (const id of ['mail:triage', 'timon-task']) {
    await w.show('item', `/plugins/skills/item/${encodeURIComponent(id)}`);
    assert.ok(document.querySelector('[data-item-page]'), id);
    assert.equal(w.named('Edit the skill'), null, id);
    assert.equal(w.named('Delete the skill'), null, id);
  }
});

test('the operator changes a shipped skill', async (t) => {
  const w = await mount(t, { superadmin: true });
  await w.show('item', '/plugins/skills/item/timon-task');
  assert.ok(w.named('Edit the skill'));
  assert.ok(w.named('Delete the skill'));
});

test('deleting names the agents that lose the skill, and only a yes deletes', async (t) => {
  const w = await mount(t);
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const asked: { title: string; description?: string }[] = [];
  let answer = false;
  answerConfirmsForTests((request) => { asked.push(request); return answer; });
  t.after(() => answerConfirmsForTests(null));
  await w.show('item', '/plugins/skills/item/follow-up');
  await w.click(w.named('Delete the skill'));
  // The title names the skill; the file it lives in is said underneath.
  assert.equal(asked[0]?.title, 'Delete “Follow up”?');
  assert.match(asked[0]?.description ?? '', /^Agents that will lose it \(2\): Ada, Nora\.\nStored at .*follow-up/);
  assert.deepEqual(w.writes(), []);
  answer = true;
  await w.click(w.named('Delete the skill'));
  assert.deepEqual(w.writes().map((c) => c.method), ['DELETE']);
  assert.match(w.writes()[0]!.url, /^\/api\/ui\/skills\/follow-up\?path=/);
  assert.deepEqual(w.moves, ['/plugins/skills']);
});
