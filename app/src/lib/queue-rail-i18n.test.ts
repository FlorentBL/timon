/**
 * TIM-0144: the Tasks tile mixed English and French whatever the chosen
 * language ("file vide", "in progress · N", "Validation requise"). These tests
 * render the tile in English and in French and read what reaches the screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

interface Feed {
  missions: Record<string, unknown>[];
  tasks: Record<string, unknown>[];
  agents?: { name: string; project?: string | null }[];
  project?: string;
  activityUnavailable?: boolean;
}

interface Rendered {
  text: string;
  headings: string[];
  labels: string[];
  ids: string[];
  count: string | null;
  requests: string[];
  /** Per task row: its runner, its model and the chat it links to (#1203). */
  queued: { runner: string | null; model: string | null; href: string | null; title: string | null }[];
}

async function renderRail(locale: string, feed: Feed): Promise<Rendered> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, dom.window[key]);
  install('EventSource', class { close() {} addEventListener() {} removeEventListener() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const requests: string[] = [];
  install('fetch', async (url: string) => {
    requests.push(url);
    if (url.startsWith('/api/ui/missions')) return feed.activityUnavailable
      ? new Response(null, { status: 503 })
      : Response.json({ missions: feed.missions });
    if (url.startsWith('/api/ui/tasks')) {
      const status = new URL(url, 'http://localhost').searchParams.get('status');
      return Response.json({ tasks: feed.tasks.filter((task) => !status || task.status === status) });
    }
    if (url.startsWith('/api/ui/agents')) return Response.json({ agents: feed.agents ?? [] });
    if (url.startsWith('/api/ui/projects')) return Response.json({ projects: [] });
    return Response.json({});
  });
  if (feed.project) dom.window.localStorage.setItem('timon.queue-rail.project', feed.project);

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { getLocale, setLocale } = await import('./i18n');
  await import('./i18n-test-locales');
  const { QueueRail } = await import('../app/agents/queue-rail');
  const previous = getLocale();
  setLocale(locale);
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const root = createRoot(document.getElementById('root')!);
  try {
    await React.act(async () => {
      root.render(
        React.createElement(AppRouterContext.Provider, { value: router as never },
          React.createElement(QueueRail, { handle: null })),
      );
    });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const container = document.getElementById('root')!;
    return {
      text: container.textContent ?? '',
      headings: Array.from(container.querySelectorAll('h3')).map((h) => (h.textContent ?? '').trim()),
      labels: Array.from(container.querySelectorAll('[aria-label]')).map((el) => el.getAttribute('aria-label') ?? ''),
      ids: Array.from(container.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id') ?? ''),
      count: container.querySelector('header > span:nth-child(2)')?.textContent ?? null,
      requests,
      queued: Array.from(container.querySelectorAll('[data-task-runner]')).map((row) => ({
        runner: row.getAttribute('data-task-runner'),
        model: row.querySelector('[data-task-model]')?.getAttribute('data-task-model') ?? null,
        href: row.closest('a')?.getAttribute('href') ?? null,
        title: row.getAttribute('title'),
      })),
    };
  } finally {
    await React.act(async () => { root.unmount(); });
    setLocale(previous);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
}

const EMPTY: Feed = { missions: [], tasks: [] };
const BUSY: Feed = {
  missions: [
    { id: 'm1', agent_name: 'timon.coder', mission: 'build the thing', status: 'running', turn_active: true },
    { id: 'm2', agent_name: 'timon.reviewer', mission: 'review it', status: 'running', pending_action_at: 1 },
  ],
  tasks: [
    { id: 't1', title: 'doc the thing', agent_name: 'timon.librarian', status: 'PENDING', type: 'doc' },
    { id: 't2', title: 'build the thing', agent_name: 'timon.coder', status: 'IN_PROGRESS', mission_id: 'm1' },
    { id: 't3', title: 'review it', agent_name: 'timon.reviewer', status: 'IN_PROGRESS', mission_id: 'm2' },
  ],
};

test('the empty queue reads in English', async () => {
  const r = await renderRail('en', EMPTY);
  assert.match(r.text, /Queue empty/);
  assert.match(r.text, /No task running or waiting\./);
  assert.doesNotMatch(r.text, /file vide|Aucune/);
});

test('the empty queue reads in French', async () => {
  const r = await renderRail('fr', EMPTY);
  assert.match(r.text, /File vide/);
  assert.match(r.text, /Aucune tâche en cours ni en attente\./); // french-ok: the French locale under test
  assert.doesNotMatch(r.text, /Queue empty|No task/);
});

test('the counters and activity labels read in English', async () => {
  const r = await renderRail('en', BUSY);
  assert.deepEqual(r.headings, ['in progress · 2', 'queued · 1']);
  assert.match(r.text, /Validation required/);
  assert.ok(r.labels.includes('Needs validation'), r.labels.join(', '));
  assert.doesNotMatch(r.text, /Validation requise/);
});

test('the counters and activity labels read in French', async () => {
  const r = await renderRail('fr', BUSY);
  assert.deepEqual(r.headings, ['en cours · 2', 'en attente · 1']);
  assert.match(r.text, /Validation requise/);
  assert.ok(r.labels.includes('Validation requise'), r.labels.join(', '));
  assert.doesNotMatch(r.text, /in progress|queued/);
});

// #1203: a queued task names the agent the roles hand it to and the model it
// will run on, and opens that agent's chat, where its mission will land.
test('a queued task shows the agent and the model that will really run it', async () => {
  const r = await renderRail('en', {
    missions: [],
    tasks: [{
      id: 't2', title: 'review the thing', agent_name: 'timon.reviewer-ui', status: 'PENDING', type: 'review',
      run_by: { agent: 'timon.reviewer', source: 'pinned', reason: 'pinned', planned: true },
      effective_backend: 'claude', effective_model: 'claude-opus-4-7',
    }],
  });
  assert.equal(r.queued.length, 1);
  const row = r.queued[0];
  assert.ok(row, 'one queued row');
  assert.equal(row.runner, 'timon.reviewer');
  assert.equal(row.model, 'opus');
  assert.match(row.href ?? '', /timon\.reviewer(?!-ui)/);
  assert.match(row.title ?? '', /timon\.reviewer on claude \/ claude-opus-4-7/);
  assert.match(row.title ?? '', /Assigned to timon\.reviewer-ui, will be run by timon\.reviewer/);
  assert.match(r.text, /timon\.reviewer/);
});

test('standalone idle and active missions never create task rows or counts', async () => {
  const r = await renderRail('en', {
    missions: [
      { id: 'idle', agent_name: 'timon.merger', mission: 'idle conversation', status: 'running', turn_active: false, task_id: null },
      { id: 'active', agent_name: 'timon.coder', mission: 'active conversation', status: 'running', turn_active: true, task_id: null },
    ],
    tasks: [],
  });
  assert.deepEqual(r.headings, []);
  assert.deepEqual(r.ids, []);
  assert.equal(r.count, null);
  assert.match(r.text, /Queue empty/);
  assert.doesNotMatch(r.text, /idle conversation|active conversation/);
});

test('task IDs, not matching titles or mission activity, determine queue membership', async () => {
  const r = await renderRail('en', {
    missions: [
      { id: 'm1', agent_name: 'timon.coder', mission: 'same title', status: 'running', turn_active: false },
      { id: 'other', agent_name: 'timon.coder', mission: 'same title', status: 'running', turn_active: true, task_id: null },
    ],
    tasks: [
      { id: 'running', title: 'same title', agent_name: 'timon.coder', status: 'IN_PROGRESS', mission_id: 'm1' },
      { id: 'waiting', title: 'same title', agent_name: 'timon.coder', status: 'PENDING' },
      { id: 'without-mission', title: 'no mission yet', agent_name: 'timon.coder', status: 'IN_PROGRESS' },
      { id: 'done', title: 'finished', agent_name: 'timon.coder', status: 'DONE' },
      { id: 'blocked', title: 'blocked', agent_name: 'timon.coder', status: 'BLOCKED' },
    ],
  });
  assert.deepEqual(r.headings, ['in progress · 2', 'queued · 1']);
  assert.deepEqual(r.ids, ['running', 'without-mission', 'waiting']);
  assert.equal(r.count, '3');
  assert.ok(r.labels.includes('Idle'));
  assert.ok(!r.labels.includes('Thinking'));
  assert.match(r.queued[0]?.href ?? '', /mission=m1/);
  assert.doesNotMatch(r.queued[1]?.href ?? '', /mission=/);
  assert.ok(r.requests.includes('/api/ui/tasks?view=queue&done_limit=1'));
});

test('running task rows preserve the actual runner, model and linked mission', async () => {
  const r = await renderRail('en', {
    missions: [],
    tasks: [{
      id: 'running', title: 'review task title', agent_name: 'timon.reviewer-ui', status: 'IN_PROGRESS', mission_id: 'missing-from-feed',
      run_by: { agent: 'timon.reviewer', source: 'pinned', reason: 'pinned' },
      effective_backend: 'claude', effective_model: 'claude-opus-4-7',
    }],
  });
  assert.deepEqual(r.ids, ['running']);
  assert.equal(r.queued[0]?.runner, 'timon.reviewer');
  assert.equal(r.queued[0]?.model, 'opus');
  assert.match(r.queued[0]?.href ?? '', /timon\.reviewer.*mission=missing-from-feed/);
  assert.match(r.text, /review task title/);
});

test('the project filter matches the board, not the mission or rerouted runner project', async () => {
  const r = await renderRail('en', {
    missions: [{ id: 'm1', agent_name: 'beta.coder', mission: 'not the task title', status: 'running' }],
    agents: [{ name: 'alpha.coder', project: 'alpha' }, { name: 'beta.coder', project: 'beta' }, { name: 'loose' }],
    project: 'alpha',
    tasks: [
      { id: 'fallback', title: 'assigned project', agent_name: 'alpha.coder', status: 'IN_PROGRESS', mission_id: 'm1', run_by: { agent: 'beta.coder' } },
      { id: 'explicit', title: 'explicit project', agent_name: 'beta.coder', project: 'alpha', status: 'PENDING' },
      { id: 'other', title: 'other project', agent_name: 'alpha.coder', project: 'beta', status: 'IN_PROGRESS' },
      { id: 'loose', title: 'no project', agent_name: 'loose', status: 'PENDING' },
      { id: 'missing', title: 'missing agent', agent_name: 'unknown', status: 'IN_PROGRESS' },
    ],
  });
  assert.deepEqual(r.ids, ['fallback', 'explicit']);
  assert.deepEqual(r.headings, ['in progress · 1', 'queued · 1']);
  assert.equal(r.count, '2');
  assert.match(r.text, /assigned project/);
  assert.doesNotMatch(r.text, /not the task title/);
});

test('task counts include cards beyond the display caps', async () => {
  const r = await renderRail('en', {
    missions: [],
    tasks: [
      ...Array.from({ length: 13 }, (_, i) => ({ id: `r${i}`, title: 'running', agent_name: 'timon.coder', status: 'IN_PROGRESS' })),
      ...Array.from({ length: 21 }, (_, i) => ({ id: `q${i}`, title: 'waiting', agent_name: 'timon.coder', status: 'PENDING' })),
    ],
  });
  assert.equal(r.ids.length, 32);
  assert.deepEqual(r.headings, ['in progress · 13', 'queued · 21']);
  assert.equal(r.count, '34');
});

test('an unavailable activity feed does not hide actual Kanban tasks', async () => {
  const r = await renderRail('en', { ...BUSY, activityUnavailable: true });
  assert.deepEqual(r.ids, ['t2', 't3', 't1']);
  assert.deepEqual(r.headings, ['in progress · 2', 'queued · 1']);
  assert.equal(r.count, '3');
});
