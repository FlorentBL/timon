/**
 * The model presets bar of the series planner, mounted for real in the form
 * (`components/series-plan-presets.tsx`). Since slice 12 it lives in a bloc's
 * unfolded models: save a column from the floppy beside its header, apply a
 * preset to the column chosen at apply time (primary, fallback), and the
 * edges — roles outside the bloc's pipeline, pairs the catalogue no longer
 * offers, a name already taken, the pipeline a preset names.
 *
 * The store is the real one (`hooks/use-plan-presets.ts`) over a fake daemon
 * that keeps what it is sent, so a save is proven by the `PUT` it produces.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import type { SeriesPlanAnswer, SeriesPlanFormPayload } from '../components/series-plan-form';
import type { PlanPreset } from './plan-presets';

const CATALOG = {
  defaultBackend: 'claude',
  backends: [
    { id: 'claude', label: 'Claude', brand: 'anthropic', models: [{ slug: 'opus', label: 'Opus' }, { slug: 'sonnet', label: 'Sonnet' }] },
    { id: 'codex', label: 'Codex', brand: 'openai', models: [{ slug: 'gpt-5.5', label: 'GPT-5.5' }] },
  ],
};

let served = 0;
/** What the daemon's list of Kanban pipelines answers: an empty list (the
 *  built-ins only) unless a test says otherwise. */
let pipelinesRoute: () => Response | Promise<Response> = () => Response.json({ pipelines: [] });

type StoredPreset = Omit<PlanPreset, 'updatedAt'> & { updatedAt?: number };

async function mount(form: SeriesPlanFormPayload, initial: StoredPreset[] = []) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const install = (key: string, v: unknown) => Object.defineProperty(globalThis, key, { value: v, configurable: true, writable: true });
  for (const key of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'HTMLInputElement',
    'HTMLDivElement', 'HTMLSelectElement', 'SVGElement', 'Element', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent',
    'MutationObserver', 'getComputedStyle', 'DOMRect', 'DocumentFragment', 'Text', 'ShadowRoot',
  ] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  install('cancelAnimationFrame', (id: number) => clearTimeout(id));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const proto = dom.window.Element.prototype as unknown as Record<string, unknown>;
  proto.scrollIntoView = () => {};
  install('IS_REACT_ACT_ENVIRONMENT', true);
  let stored: StoredPreset[] = initial.map((p) => ({ ...p, updatedAt: 1 }));
  const puts: Array<{ presets: StoredPreset[] }> = [];
  install('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (url === '/api/ui/prefs/model-favorites') return Response.json({ favorites: [] });
    if (url === '/api/ui/prefs/plan-presets') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(init.body ?? '{}') as { presets: StoredPreset[] };
        puts.push(body);
        stored = body.presets.map((p) => ({ ...p, updatedAt: 2 }));
      }
      return Response.json({ presets: stored });
    }
    if (url === '/api/ui/kanban/pipelines') return pipelinesRoute();
    if (url !== '/api/ui/backends/catalog') return new Response(null, { status: 404 });
    const response = Response.json(CATALOG);
    const read = response.json.bind(response);
    response.json = async () => { const body: unknown = await read(); served += 1; return body; };
    return response;
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const store = await import('../hooks/use-plan-presets');
  store.resetPlanPresetsForTest();
  const { SeriesPlanForm } = await import('../components/series-plan-form');
  const answers: SeriesPlanAnswer[] = [];
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  await React.act(async () => {
    root.render(React.createElement(SeriesPlanForm, {
      form, pending: true, busy: false, onSubmit: (a: SeriesPlanAnswer) => { answers.push(a); }, onCancel: () => {},
    }));
  });
  await until(() => served > 0, 'the backend catalog to be read');
  await until(() => true, 'the catalog to reach the form');

  const click = async (el: HTMLElement) => { await React.act(async () => { el.click(); }); };
  const type = async (el: HTMLInputElement, value: string) => {
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  /** Picks `value` in the bloc's Pipeline dropdown: opens it, clicks the entry. */
  const select = async (trigger: HTMLButtonElement, value: string) => {
    const entry = () => document.querySelector<HTMLButtonElement>(`[data-testid="bloc-destination-list"] [data-pipeline-option="${value}"]`);
    if (trigger.getAttribute('aria-expanded') !== 'true') await click(trigger);
    await until(() => entry() !== null, `the entry ${value} to be offered`);
    await click(entry()!);
  };
  const options = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-picker-row]'));
  const optionLabel = (o: Element) => o.querySelector('span > span')?.textContent ?? '';
  const rail = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] nav button'));
  const choose = async (trigger: HTMLElement, label: string) => {
    await click(trigger);
    await until(() => options().length > 0, 'the model picker to open');
    const find = () => options().find((o) => optionLabel(o) === label && !o.disabled);
    for (const button of rail().slice(1)) {
      if (find()) break;
      await click(button);
    }
    const option = find();
    assert.ok(option, `option ${label} not offered`);
    await click(option);
    await until(() => options().length === 0, 'the model picker to close on its pick');
  };
  const card = () => document.querySelector<HTMLElement>('[data-testid="plan-bloc"]')!;
  const menu = () => card().querySelector<HTMLButtonElement>('[data-testid="bloc-destination"]')!;
  /** Unfolds the first bloc's models, where its presets live: the bar reads
   *  them when it first shows. */
  const unfold = async () => {
    const button = card().querySelector<HTMLButtonElement>('[data-testid="bloc-customise"]')!;
    if (button.getAttribute('aria-expanded') !== 'true') await click(button);
    const models = card().querySelector<HTMLButtonElement>('[role="tab"][data-tab="models"]');
    if (models && models.getAttribute('aria-selected') !== 'true') await click(models);
    await until(() => store.planPresetsStore.snapshot().ready, 'the presets to be read');
    await until(() => true, 'the presets to reach the form');
  };
  const panel = () => card().querySelector<HTMLElement>('[data-testid="bloc-models-panel"]')!;
  const bar = () => panel().querySelector<HTMLElement>('[data-testid="preset-bar"]')!;
  /** The first bloc's pickers: the Model row across the roles, then the Fallback row. */
  const pickers = () => Array.from(panel().querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'));
  /** A picker by the start of its title ("Fallback of the Coder"). */
  const cell = (title: string) => pickers().find((b) => b.title.startsWith(`${title} for `))!;
  const chip = (name: string) => bar().querySelector<HTMLButtonElement>(`[data-preset-chip="${name}"] [data-preset-apply]`)!;
  const saveButton = (which: 'main' | 'fallback') => panel().querySelector<HTMLButtonElement>(`[data-preset-save="${which}"]`)!;
  /** A chip asks the column; with a single column on offer it applies at once. */
  const applyTo = async (name: string, which: 'main' | 'fallback') => {
    await click(chip(name));
    const choice = document.querySelector<HTMLButtonElement>(`[data-preset-apply-to="${which}"]`);
    if (choice) await click(choice);
  };
  const saveAs = async (which: 'main' | 'fallback', name: string) => {
    await click(saveButton(which));
    await until(() => !!document.querySelector('[data-preset-name]'), 'the save popover to open');
    await type(document.querySelector<HTMLInputElement>('[data-preset-name]')!, name);
    await click(document.querySelector<HTMLButtonElement>('[data-preset-name-confirm]')!);
  };
  const settled = async () => { await React.act(async () => { await store.planPresetsSettled(); }); };
  const launchButton = () => document.querySelector<HTMLButtonElement>('[data-testid="plan-launch"]')!;
  const launch = async () => {
    const before = answers.length;
    await click(launchButton());
    await until(() => answers.length > before, 'the plan to be submitted');
    return answers.at(-1)!;
  };
  const unmount = async () => { await React.act(async () => { root.unmount(); }); dom.window.close(); };
  return { answers, puts, click, type, select, choose, card, menu, unfold, panel, bar, pickers, cell, chip, saveButton, applyTo, saveAs, settled, launchButton, launch, unmount, until };
}

const plain: SeriesPlanFormPayload = { kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }] };

const night: StoredPreset = {
  id: 'p-night',
  name: 'Night',
  roles: {
    orchestrator: { backend: 'codex', model: 'gpt-5.5' },
    code: { backend: 'claude', model: 'opus' },
    review: { backend: 'claude', model: 'sonnet' },
  },
};

test('the floppy beside MODEL saves the bloc\'s primary column under the typed name, and the chip appears', async () => {
  const r = await mount(plain);
  try {
    await r.unfold();
    assert.match(r.bar().textContent!, /No preset yet/);
    assert.equal(r.saveButton('main').disabled, true, 'nothing to save before a pick');
    await r.choose(r.cell('Model of the Coder'), 'Opus');
    await r.choose(r.cell('Fallback of the Coder'), 'GPT-5.5');
    await r.saveAs('main', 'Day');
    await r.settled();
    assert.equal(r.puts.length, 1);
    const [saved] = r.puts[0]!.presets;
    assert.equal(saved!.name, 'Day');
    // The fallback pick stays out: the primary column was saved.
    assert.deepEqual(saved!.roles, { code: { backend: 'claude', model: 'opus' } });
    assert.ok(r.chip('Day'));
    assert.match(document.querySelector('[data-testid="preset-saved"]')!.textContent!, /Saved as “Day”/);
  } finally { await r.unmount(); }
});

test('a preset asks its column when applied: primary, then fallback; it sets the bloc, never the pilot', async () => {
  const r = await mount(plain, [night]);
  try {
    await r.unfold();
    await r.click(r.chip('Night'));
    assert.ok(document.querySelector('[data-preset-apply-to="main"]'), 'the column is asked');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-apply-to="main"]')!);
    const first = await r.launch();
    assert.deepEqual(first.roles, {});
    assert.deepEqual(first.groups, { A: { code: { backend: 'claude', model: 'opus' }, review: { backend: 'claude', model: 'sonnet' } } });
    await r.applyTo('Night', 'fallback');
    assert.deepEqual((await r.launch()).groups, {
      A: {
        code: { backend: 'claude', model: 'opus', fallbackBackend: 'claude', fallbackModel: 'opus' },
        review: { backend: 'claude', model: 'sonnet', fallbackBackend: 'claude', fallbackModel: 'sonnet' },
      },
    });
    assert.equal(r.puts.length, 0, 'applying writes nothing');
  } finally { await r.unmount(); }
});

test('a preset only sets the rows of the bloc\'s pipeline', async () => {
  const r = await mount(plain, [night]);
  try {
    await r.select(r.menu(), 'code-self'); // code, doc
    await r.unfold();
    await r.applyTo('Night', 'main');
    assert.deepEqual((await r.launch()).groups, { A: { code: { backend: 'claude', model: 'opus' } } });
  } finally { await r.unmount(); }
});

test('on a new mission, a preset sets the mission\'s model, and only the primary column is offered', async () => {
  const r = await mount(plain, [{ id: 'p-m', name: 'Mission', roles: { mission: { backend: 'codex', model: 'gpt-5.5' } } }]);
  try {
    await r.select(r.menu(), 'new-mission');
    await r.unfold();
    assert.ok(!r.panel().querySelector('[data-preset-save="fallback"]'));
    await r.applyTo('Mission', 'main');
    assert.deepEqual((await r.launch()).groups, { A: { mission: { backend: 'codex', model: 'gpt-5.5' } } });
  } finally { await r.unmount(); }
});

test('a pair the catalogue no longer offers is left out and named under the bar', async () => {
  const r = await mount(plain, [{
    id: 'p-old',
    name: 'Old',
    roles: {
      code: { backend: 'claude@gone', model: 'opus' },
      doc: { backend: 'claude', model: 'haiku' },
      review: { backend: 'claude', model: 'sonnet' },
    },
  }]);
  try {
    await r.unfold();
    await r.applyTo('Old', 'main');
    assert.deepEqual((await r.launch()).groups, { A: { review: { backend: 'claude', model: 'sonnet' } } });
    const orphans = document.querySelector<HTMLElement>('[data-testid="preset-orphans"]')!;
    assert.match(orphans.textContent!, /Coder \(claude@gone \/ opus\)/);
    assert.match(orphans.textContent!, /claude \/ haiku/);
    assert.match(orphans.title, /account no longer connected/);
    assert.match(orphans.title, /model no longer offered/);
  } finally { await r.unmount(); }
});

test('saving under a name already taken asks first, then replaces that preset in place', async () => {
  const r = await mount(plain, [night]);
  try {
    await r.unfold();
    await r.choose(r.pickers()[0]!, 'Sonnet');
    await r.saveAs('main', 'night');
    const confirm = document.querySelector<HTMLElement>('[data-testid="preset-overwrite"]')!;
    assert.match(confirm.textContent!, /“night” already exists/);
    await r.settled();
    assert.equal(r.puts.length, 0, 'nothing sent before the confirmation');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-overwrite-confirm]')!);
    await r.settled();
    assert.equal(r.puts.length, 1);
    assert.deepEqual(r.puts[0]!.presets.map(({ id, name, roles }) => ({ id, name, roles })), [
      { id: 'p-night', name: 'night', roles: { code: { backend: 'claude', model: 'sonnet' } } },
    ]);
  } finally { await r.unmount(); }
});

test('the menu of a preset renames it and deletes it after a confirmation', async () => {
  const r = await mount(plain, [night]);
  try {
    await r.unfold();
    const openMenu = async (name: string) => {
      await r.click(r.bar().querySelector<HTMLButtonElement>(`[data-preset-chip="${name}"] [data-preset-menu]`)!);
      await r.until(() => !!document.querySelector('[data-preset-rename]'), 'the preset menu to open');
    };
    await openMenu('Night');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-rename]')!);
    await r.type(document.querySelector<HTMLInputElement>('[data-preset-name]')!, 'Weekend');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-name-confirm]')!);
    await r.settled();
    assert.equal(r.puts.at(-1)!.presets[0]!.name, 'Weekend');
    assert.ok(r.chip('Weekend'));

    await openMenu('Weekend');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-delete]')!);
    assert.match(document.querySelector('[data-testid="preset-delete"]')!.textContent!, /Delete “Weekend”\?/);
    await r.settled();
    assert.equal(r.puts.length, 1, 'the delete waits for its confirmation');
    await r.click(document.querySelector<HTMLButtonElement>('[data-preset-delete-confirm]')!);
    await r.settled();
    assert.deepEqual(r.puts.at(-1)!.presets, []);
    assert.match(r.bar().textContent!, /No preset yet/);
  } finally { await r.unmount(); }
});

test('a column showing the resolved defaults can be saved as it is shown', async () => {
  const r = await mount({ ...plain, defaults: { code: { model: 'claude / opus', fallback: 'codex / gpt-5.5' } } });
  try {
    await r.unfold();
    assert.equal(r.saveButton('main').disabled, false, 'the defaults on screen are something to save');
    await r.saveAs('fallback', 'Defaults');
    await r.settled();
    assert.deepEqual(r.puts[0]!.presets[0]!.roles, { code: { backend: 'codex', model: 'gpt-5.5' } });
  } finally { await r.unmount(); }
});

/* ── Pipelines: a preset keeps the one it was saved for ── */

test('a preset stores the bloc\'s pipeline, and applying it moves the bloc to that pipeline again', async () => {
  const self: StoredPreset = { id: 'p-self', name: 'Self', roles: { code: { backend: 'claude', model: 'sonnet' } }, pipeline: 'code-self' };
  const r = await mount(plain, [night, self]);
  try {
    await r.unfold();
    await r.choose(r.pickers()[0]!, 'Opus'); // coder, on `full`
    await r.saveAs('main', 'Day');
    await r.settled();
    const sent = r.puts[0]!.presets;
    assert.equal(sent.find((p) => p.name === 'Day')!.pipeline, 'full');
    assert.equal(sent.find((p) => p.name === 'Self')!.pipeline, 'code-self');
    assert.equal('pipeline' in sent.find((p) => p.name === 'Night')!, false, 'an older preset goes back as it came');

    await r.applyTo('Self', 'main');
    assert.equal(r.menu().value, 'code-self');
    assert.ok(!document.querySelector('[data-testid="preset-pipeline-missing"]'));
    assert.deepEqual(await r.launch(), {
      mode: 'kanban-full', roles: {},
      blocs: { A: { kind: 'pipeline', pipeline: 'code-self' } },
      groups: { A: { code: { backend: 'claude', model: 'sonnet' } } },
      note: undefined,
    });
  } finally { await r.unmount(); }
});

test('a preset whose pipeline was deleted falls back to full, says so, and still sets its models', async () => {
  const gone: StoredPreset = {
    id: 'p-gone', name: 'Gone', pipeline: 'gone-flow',
    roles: { code: { backend: 'claude', model: 'opus' }, review: { backend: 'claude', model: 'sonnet' } },
  };
  const r = await mount(plain, [gone]);
  try {
    await r.select(r.menu(), 'code-self'); // no reviewer row
    await r.unfold();
    await r.applyTo('Gone', 'main');
    const said = document.querySelector<HTMLElement>('[data-testid="preset-pipeline-missing"]')!;
    assert.match(said.textContent!, /Its pipeline “gone-flow” no longer exists: .+ is used instead\./);
    assert.equal(r.menu().value, 'full');
    // The pairs go to the rows of `full`: the reviewer is set too.
    assert.deepEqual((await r.launch()).groups, { A: { code: { backend: 'claude', model: 'opus' }, review: { backend: 'claude', model: 'sonnet' } } });
  } finally { await r.unmount(); }
});

test('a preset applied before the pipelines are read keeps its pairs for rows full does not have', async () => {
  // `probe` runs its code step on the research role, absent from `full`.
  const step = (s: Record<string, unknown>) => ({
    instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...s,
  });
  const probe = {
    id: 'probe', name: 'Probe', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2, steps: [
      step({ id: 'code', kind: 'code', role: 'research', on: { pass: 'review' } }),
      step({ id: 'review', kind: 'review', role: 'review', on: { fail: 'code' }, terminal: true }),
    ],
  };
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  pipelinesRoute = async () => { await gate; return Response.json({ pipelines: [probe] }); };
  const preset: StoredPreset = {
    id: 'p-probe', name: 'Probe', pipeline: 'probe',
    roles: { research: { backend: 'claude', model: 'opus' }, review: { backend: 'codex', model: 'gpt-5.5' } },
  };
  const r = await mount(plain, [preset]);
  try {
    await r.unfold();
    await r.applyTo('Probe', 'main');
    assert.equal(r.menu().value, 'probe');
    assert.equal(r.launchButton().disabled, true, 'the launch waits for the list');

    release();
    await r.until(() => !r.launchButton().disabled, 'the list to be read');
    assert.deepEqual((await r.launch()).groups, {
      A: { research: { backend: 'claude', model: 'opus' }, review: { backend: 'codex', model: 'gpt-5.5' } },
    });
  } finally {
    await r.unmount();
    pipelinesRoute = () => Response.json({ pipelines: [] });
  }
});
