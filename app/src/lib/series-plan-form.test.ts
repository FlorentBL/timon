/**
 * The series planner card, mounted for real (slices 12 and 13): one stacked
 * card per bloc, a Pipeline dropdown in three groups, beside it one Customise
 * button whose panel holds the Models and, for a Kanban bloc, Integration tabs,
 * held blocs with the person's note, Launch at the right above and below the
 * blocs counting tasks and missions apart, and the receipt once sent.
 *
 * Every model cell is the shared ModelPicker (`docs/MODEL-PICKER.md`): its
 * inherit entry stands for "no setting", and a subscription account is picked
 * by its own instance id.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import type { SeriesPlanAnswer, SeriesPlanFormPayload } from '../components/series-plan-form';
import { planReceiptOf, type PlanReceipt } from './series-plan-blocs';

const CATALOG = {
  defaultBackend: 'claude',
  backends: [
    { id: 'claude', label: 'Claude', brand: 'anthropic', models: [{ slug: 'opus', label: 'Opus' }, { slug: 'sonnet', label: 'Sonnet' }] },
    { id: 'codex', label: 'Codex', brand: 'openai', models: [{ slug: 'gpt-5.5', label: 'GPT-5.5' }] },
    {
      id: 'claude@krz', label: 'Claude', vendor: 'Anthropic', brand: 'anthropic', instanceOf: 'claude',
      account: { id: 'krz', name: 'KRZDIGITAL' }, models: [{ slug: 'opus', label: 'Opus' }],
    },
    {
      id: 'claude@perso', label: 'Claude', vendor: 'Anthropic', brand: 'anthropic', instanceOf: 'claude',
      account: { id: 'perso', name: 'Perso', state: 'reauth' }, models: [{ slug: 'opus', label: 'Opus' }],
    },
  ],
};

/** What the daemon's branch check answers, and what it was asked. */
let branchRoute: (branch: string, kind?: string) => Response = () => new Response(null, { status: 404 });
const branchChecks: Array<{ url: string; branch: string; kind?: string }> = [];
/** What the daemon's list of Kanban pipelines answers; an empty list by default, so
 *  the card lists the built-ins it always knows. */
let pipelinesRoute: () => Response | Promise<Response> = () => Response.json({ pipelines: [] });

// Catalog bodies read so far. The store caches the catalog for the whole
// process: only the first mount fetches it, later ones paint it at once.
let served = 0;

type MountOptions = {
  /** Scope of the session draft; none by default, as before the draft existed. */
  missionId?: string;
  /** Stands for the tab's `sessionStorage`, shared across mounts to play a reload. */
  storage?: Storage;
  /** What the card's `resolve` answers: `false` = the plan did not reach the daemon. */
  delivered?: boolean;
  /** Mount an answered card. */
  pending?: boolean;
  receipt?: PlanReceipt | null;
};

async function mount(form: SeriesPlanFormPayload, opts: MountOptions = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  if (opts.storage) Object.defineProperty(dom.window, 'sessionStorage', { value: opts.storage, configurable: true });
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
  proto.hasPointerCapture = () => false;
  proto.setPointerCapture = () => {};
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/ui/prefs/model-favorites') return Response.json({ favorites: [] });
    if (url === '/api/ui/prefs/plan-presets') return Response.json({ presets: [] });
    if (url === '/api/ui/kanban/pipelines') return pipelinesRoute();
    if (url.endsWith('/integration/branch')) {
      const { branch, kind } = JSON.parse(String(init?.body ?? '{}')) as { branch: string; kind?: string };
      branchChecks.push({ url, branch, kind });
      return branchRoute(branch, kind);
    }
    if (url !== '/api/ui/backends/catalog') return new Response(null, { status: 404 });
    const response = Response.json(CATALOG);
    const read = response.json.bind(response);
    response.json = async () => { const body: unknown = await read(); served += 1; return body; };
    return response;
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { SeriesPlanForm } = await import('../components/series-plan-form');
  const answers: SeriesPlanAnswer[] = [];
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const render = (pending: boolean, receipt: PlanReceipt | null = opts.receipt ?? null) => root.render(React.createElement(SeriesPlanForm, {
    form, pending, busy: false, missionId: opts.missionId, onCancel: () => {}, receipt,
    onSubmit: async (a: SeriesPlanAnswer) => { answers.push(a); return opts.delivered ?? true; },
  }));
  await React.act(async () => { render(opts.pending ?? true); });
  await until(() => served > 0, 'the backend catalog to be read');
  // One more turn: the store publishes the catalog after reading it.
  await until(() => true, 'the catalog to reach the form');
  const click = async (el: HTMLElement) => { await React.act(async () => { el.click(); }); };
  const key = async (el: HTMLElement, name: string) => {
    await React.act(async () => {
      el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      el.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: name, bubbles: true, cancelable: true }));
    });
  };
  /** The rows of the open picker: the inherit entry first, then the models of the provider shown. */
  const options = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-picker-row]'));
  /** A row's name, without the slug printed under it. */
  const optionLabel = (o: Element) => o.querySelector('span > span')?.textContent ?? '';
  const rail = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] nav button'));
  const openMenu = async (trigger: HTMLElement) => {
    await click(trigger);
    await until(() => options().length > 0, 'the model picker to open');
  };
  const closeMenu = async () => {
    await key(document.activeElement as HTMLElement, 'Escape');
    await until(() => options().length === 0, 'the model picker to close');
  };
  /** Opens a picker and clicks the row named `label`, on the provider `provider`
   *  (its rail label, "Anthropic · KRZDIGITAL") or on the first one offering it. */
  const choose = async (trigger: HTMLElement, label: string, provider?: string) => {
    await openMenu(trigger);
    const find = () => options().find((o) => optionLabel(o) === label && !o.disabled);
    for (const button of rail().slice(1)) {
      if (!provider && find()) break;
      if (provider && button.getAttribute('aria-label') !== provider) continue;
      await click(button);
      if (provider) break;
    }
    const option = find();
    assert.ok(option, `option ${label} not offered (offered: ${options().map(optionLabel).join(', ')})`);
    await click(option);
    await until(() => options().length === 0, 'the model picker to close on its pick');
  };
  const pickersIn = (el: Element) => Array.from(el.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'));
  const launch = async () => {
    const button = launchButton();
    assert.equal(button.disabled, false, 'Launch is enabled');
    const before = answers.length;
    await click(button);
    await until(() => answers.length > before, 'the plan to be submitted');
  };
  /** The card once the daemon answered: no longer pending, with the receipt
   *  its `permission_resolved` event carried, if any. */
  const settle = async (receipt: PlanReceipt | null = null) => { await React.act(async () => { render(false, receipt); }); };
  const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
    await React.act(async () => {
      const ctor = el instanceof dom.window.HTMLInputElement ? dom.window.HTMLInputElement : dom.window.HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(ctor.prototype, 'value')!.set!;
      setter.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  /** Picks `value` in a bloc's Pipeline dropdown: opens it, clicks the entry. */
  const select = async (trigger: HTMLButtonElement, value: string) => {
    if (trigger.getAttribute('aria-expanded') !== 'true') await click(trigger);
    await until(() => pipelineOption(value) !== null, `the entry ${value} to be offered`);
    await click(pipelineOption(value)!);
    await until(() => trigger.getAttribute('aria-expanded') === 'false', 'the Pipeline menu to close on its pick');
  };
  const unmount = async () => { await React.act(async () => { root.unmount(); }); dom.window.close(); };
  return { answers, until, click, key, type, select, options, optionLabel, rail, openMenu, closeMenu, choose, pickersIn, launch, settle, unmount, window: dom.window };
}

const blocCards = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="plan-bloc"]'));
const bloc = (name: string) => document.querySelector<HTMLElement>(`[data-testid="plan-bloc"][data-bloc="${name}"]`)!;
/** A bloc's Pipeline dropdown trigger; its `value` is the bloc's choice. */
const menu = (name: string) => bloc(name).querySelector<HTMLButtonElement>('[data-testid="bloc-destination"]')!;
/** An entry of the open Pipeline dropdown (portaled to the body). */
const pipelineOption = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="bloc-destination-list"] [data-pipeline-option="${id}"]`);
/** A bloc's Customise button, or null when it has none. */
const customise = (name: string) => bloc(name).querySelector<HTMLButtonElement>('[data-testid="bloc-customise"]');
/** The Customise panel under the row, when open. */
const customisePanel = (name: string) => bloc(name).querySelector<HTMLElement>('[data-testid="bloc-customise-panel"]');
/** One tab of the open Customise panel. */
const tab = (name: string, key: 'models' | 'integration') => bloc(name).querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${key}"]`);
/** The tab the open panel shows. */
const shownTab = (name: string) => customisePanel(name)?.getAttribute('data-tab') ?? null;
const dotOf = (el: Element) => el.querySelector('[data-testid="bloc-change-dot"]');
const modelsPanel = (name: string) => bloc(name).querySelector<HTMLElement>('[data-testid="bloc-models-panel"]');
/** What a bloc's row holds, in order. */
const rowItems = (name: string) => Array.from(bloc(name).querySelector('[data-testid="bloc-menus"]')!.children).map((c) => c.getAttribute('data-testid'));
/** Opens a bloc's Customise panel, on its Models tab when it has two. */
async function openModels(r: Awaited<ReturnType<typeof mount>>, name: string) {
  if (!customisePanel(name)) await r.click(customise(name)!);
  const models = tab(name, 'models');
  if (models && models.getAttribute('aria-selected') !== 'true') await r.click(models);
}
/** A cell of the Models panel, by its title ("Model of the Coder for A"). */
const modelCell = (name: string, title: string) =>
  Array.from(bloc(name).querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')).find((b) => b.title === `${title} for ${name}`)!;
const launchButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="plan-launch"]'));
const launchButton = () => launchButtons()[0]!;

/** Two blocs the pilot proposed, one it held back, and a part of its own. */
const planned: SeriesPlanFormPayload = {
  kind: 'series_plan',
  chantier: 'Planner',
  volets: [
    { title: 'Bloc card', group: 'Card' },
    { title: 'Pipeline list', group: 'Card', description: 'in the project' },
    { title: 'Per-bloc pipeline', group: 'Engine' },
    { title: 'Order in a bloc', group: 'Order' },
  ],
  blocs: {
    Card: { destination: 'full', reason: 'Two interface tasks, one file.' },
    Engine: { destination: 'code-self' },
    Order: { destination: 'full', ready: false, missing: 'Nobody looked at the engine yet.' },
  },
  defaults: { code: { model: 'claude / sonnet', fallback: 'codex / gpt-5.5' } },
};

test('one stacked card per bloc: its name, why and parts on top; below, its row of menus, surfaces only', async () => {
  const r = await mount(planned);
  try {
    assert.deepEqual(blocCards().map((c) => c.getAttribute('data-bloc')), ['Card', 'Engine', 'Order']);
    const card = bloc('Card');
    assert.equal(card.querySelector('[data-testid="bloc-name"]')!.textContent, 'Card');
    assert.equal(card.querySelector('[data-testid="bloc-why"]')!.textContent, 'Two interface tasks, one file.');
    assert.deepEqual(Array.from(card.querySelectorAll('[data-testid="bloc-parts"] li')).map((li) => li.textContent), ['Bloc card', 'Pipeline list — in the project']);
    // Stacked: what the bloc is on top, what is decided for it below, each its own surface.
    assert.deepEqual(Array.from(card.children).map((c) => c.getAttribute('data-testid')), ['bloc-top', 'bloc-bottom']);
    assert.match(card.className, /flex-col/);
    const [top, bottom] = Array.from(card.children) as [HTMLElement, HTMLElement];
    assert.match(top.className, /bg-foreground\/\[0\.025\]/, 'the lighter surface on top');
    assert.match(bottom.className, /bg-foreground\/\[0\.06\]/);
    for (const el of [card, top, bottom]) assert.ok(!/\bborder-[tblrxy]\b|\bdivide-/.test(el.className), 'no line between the halves');
    assert.ok(top.querySelector('[data-testid="bloc-parts"]') && bottom.querySelector('[data-testid="bloc-menus"]'));
    // The row: the Pipeline dropdown and the Customise button, nothing else.
    assert.deepEqual(rowItems('Card'), ['bloc-pipeline', 'bloc-customise']);
    assert.equal(bloc('Card').querySelector('[data-testid="bloc-pipeline"] > span')!.textContent, 'Pipeline');
    assert.equal(menu('Card').getAttribute('aria-label'), 'Pipeline of Card');
    assert.equal(menu('Card').textContent, 'Code, review, merge, doc');
    assert.equal(menu('Card').value, 'full');
    assert.equal(menu('Engine').value, 'code-self');
    assert.equal(menu('Order').value, 'wait');
    // The dropdown keeps a bounded width that shrinks; the button sits right after it.
    assert.match(card.querySelector('[data-testid="bloc-menus"]')!.className, /\bflex\b/);
    assert.match(card.querySelector('[data-testid="bloc-pipeline"]')!.className, /flex-\[0_1_360px\]/);
    assert.match(customise('Card')!.className, /flex-none/);
  } finally { await r.unmount(); }
});

test('a Kanban bloc of a job with a project: the row holds the Pipeline dropdown and one Customise button; no Models or Integration menu, no summary', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    assert.deepEqual(rowItems('A'), ['bloc-pipeline', 'bloc-customise']);
    assert.equal(bloc('A').querySelector('[data-testid="bloc-menus"]')!.textContent, 'PipelineCode, review, merge, docCustomise');
    for (const gone of ['bloc-models', 'bloc-integration']) assert.ok(!bloc('A').querySelector(`[data-testid="${gone}"]`), `no ${gone} menu`);
    const button = customise('A')!;
    assert.equal(button.textContent, 'Customise');
    assert.equal(button.getAttribute('aria-label'), 'Customise: A');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.title, 'Models and integration of this bloc');
    assert.equal(button.getAttribute('data-changed'), null);
    assert.ok(!dotOf(button));
    assert.ok(!customisePanel('A'));
    assert.ok(!bloc('A').querySelector('select'), 'no native select left');
  } finally { await r.unmount(); }
});

test('the Pipeline menu is the app\'s dropdown, in three groups: the pipelines (never code-group), in sequence, and not this round', async () => {
  const r = await mount(planned);
  try {
    assert.ok(!document.querySelector('select'), 'not the browser\'s native select');
    const trigger = menu('Card');
    assert.match(trigger.className, /border-input/, 'a bordered field');
    assert.ok(trigger.querySelector('svg'), 'with its chevron');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    await r.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const list = document.querySelector('[data-testid="bloc-destination-list"]')!;
    const groups = Array.from(list.querySelectorAll<HTMLElement>('[role="group"]'));
    assert.deepEqual(groups.map((g) => g.getAttribute('aria-label')), ['A pipeline, on the Kanban', 'Without a pipeline, in sequence', 'Not launched this round']);
    const entries = (g: HTMLElement) => Array.from(g.querySelectorAll<HTMLButtonElement>('[role="option"]')).map((o) => [o.dataset.pipelineOption, o.textContent]);
    assert.deepEqual(entries(groups[0]!).map(([id]) => id), ['full', 'code-self']);
    assert.deepEqual(entries(groups[1]!), [['here', 'In this mission'], ['new-mission', 'In a new mission']]);
    assert.deepEqual(entries(groups[2]!), [['wait', 'Not ready, we talk again']]);
    assert.equal(pipelineOption('full')!.getAttribute('aria-selected'), 'true');
    await r.click(pipelineOption('here')!);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'a pick closes it');
    assert.equal(menu('Card').value, 'here');
    assert.equal(menu('Card').textContent, 'In this mission');
  } finally { await r.unmount(); }
});

test('a bloc done in this mission or held back shows only the Pipeline dropdown and its one-line hint, no button', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    await r.select(menu('A'), 'here');
    assert.deepEqual(rowItems('A'), ['bloc-pipeline']);
    assert.equal(bloc('A').querySelector('[data-testid="bloc-hint"]')!.textContent, 'The pilot does it in this conversation.');
    await r.select(menu('A'), 'wait');
    assert.deepEqual(rowItems('A'), ['bloc-pipeline']);
    assert.match(bloc('A').querySelector('[data-testid="bloc-hint"]')!.textContent!, /does not leave this round/);
    await r.select(menu('A'), 'full');
    assert.ok(!bloc('A').querySelector('[data-testid="bloc-hint"]'));
  } finally { await r.unmount(); }
});

test('untouched, the answer names every bloc where the pilot proposed it, with no models', async () => {
  const r = await mount(planned);
  try {
    await r.launch();
    assert.deepEqual(r.answers[0], {
      mode: 'kanban-full',
      roles: {},
      blocs: { Card: { kind: 'pipeline', pipeline: 'full' }, Engine: { kind: 'pipeline', pipeline: 'code-self' }, Order: { kind: 'wait' } },
      note: undefined,
    });
  } finally { await r.unmount(); }
});

test('a plan in the earlier shape opens every part as its own bloc on full', async () => {
  const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }, { title: 'B' }] });
  try {
    assert.deepEqual(blocCards().map((c) => c.getAttribute('data-bloc')), ['A', 'B']);
    await r.launch();
    assert.deepEqual(r.answers[0]!.blocs, { A: { kind: 'pipeline', pipeline: 'full' }, B: { kind: 'pipeline', pipeline: 'full' } });
  } finally { await r.unmount(); }
});

test('a held bloc is dimmed with what is missing, and returns the person\'s note to the pilot', async () => {
  const r = await mount(planned);
  try {
    const order = bloc('Order');
    assert.equal(order.getAttribute('data-state'), 'wait');
    assert.match(order.querySelector('[data-testid="bloc-parts"]')!.className, /opacity-55/);
    assert.equal(order.querySelector('[data-testid="bloc-why"]')!.textContent, 'For the pilot: Nobody looked at the engine yet.');
    assert.ok(!customise('Order'), 'a held bloc carries no models');
    const note = order.querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!;
    assert.equal(note.placeholder, 'Your answer to the pilot, if you have it');
    await r.type(note, 'Look at the dispatcher first');
    await r.launch();
    assert.deepEqual(r.answers[0]!.blocs!.Order, { kind: 'wait', note: 'Look at the dispatcher first' });
  } finally { await r.unmount(); }
});

test('the person may send a bloc the pilot held back, and hold back one it proposed', async () => {
  const r = await mount(planned);
  try {
    await r.select(menu('Order'), 'full');
    assert.equal(bloc('Order').getAttribute('data-state'), 'ready');
    assert.equal(bloc('Order').querySelector('[data-testid="bloc-why"]')!.textContent, 'You send it despite the pilot\'s reservation.');
    await r.select(menu('Engine'), 'wait');
    const note = bloc('Engine').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!;
    assert.equal(note.placeholder, 'What is wrong? The pilot will read it.');
    await r.launch();
    assert.deepEqual(r.answers[0]!.blocs, { Card: { kind: 'pipeline', pipeline: 'full' }, Engine: { kind: 'wait' }, Order: { kind: 'pipeline', pipeline: 'full' } });
  } finally { await r.unmount(); }
});

test('under the blocs: Cancel and Launch alone at the right, then the message; no bar on top, no summary sentence', async () => {
  const r = await mount(planned);
  try {
    const bars = Array.from(document.querySelectorAll('[data-testid="plan-launch-bar"]'));
    assert.equal(bars.length, 1, 'no bar at the top of the card');
    const [bar] = bars as [Element];
    const blocs = document.querySelector('[data-testid="plan-blocs"]')!;
    const message = document.querySelector('[data-testid="plan-message"]')!;
    assert.ok(blocs.compareDocumentPosition(bar) & r.window.Node.DOCUMENT_POSITION_FOLLOWING, 'the buttons come after the blocs');
    assert.ok(bar.compareDocumentPosition(message) & r.window.Node.DOCUMENT_POSITION_FOLLOWING, 'the message comes after the buttons');
    assert.equal(message.parentElement!.lastElementChild, message, 'the message is the last thing on the card');
    assert.deepEqual(Array.from(bar.querySelectorAll('button')).map((b) => b.textContent), ['Cancel', 'Launch 3 tasks']);
    assert.match(bar.className, /justify-end/);
    assert.equal(bar.textContent, 'CancelLaunch 3 tasks', 'nothing else beside the buttons');
    assert.ok(!document.querySelector('[data-testid="plan-waiting"]'));
  } finally { await r.unmount(); }
});

test('the message field has a label tied to it, and a placeholder that says what it can do', async () => {
  const r = await mount(planned);
  try {
    const message = document.querySelector('[data-testid="plan-message"]')!;
    const label = message.querySelector('label')!;
    const field = message.querySelector('textarea')!;
    assert.equal(label.textContent, 'Message to the pilot');
    assert.equal(document.getElementById(label.htmlFor), field);
    assert.equal(field.placeholder, 'It may qualify or contradict the choices above');
  } finally { await r.unmount(); }
});

test('Launch counts the ready tasks and is disabled when nothing is ready', async () => {
  const r = await mount(planned);
  try {
    assert.equal(launchButton().textContent, 'Launch 3 tasks');
    await r.select(menu('Card'), 'wait');
    await r.select(menu('Engine'), 'wait');
    assert.equal(launchButton().textContent, 'Nothing to launch');
    assert.equal(launchButton().disabled, true);
    await r.select(menu('Order'), 'here');
    assert.equal(launchButton().textContent, 'Start here', 'a bloc done in this mission is not counted as leaving');
    assert.equal(launchButton().disabled, false);
  } finally { await r.unmount(); }
});

test('the launch counts the tasks sent to the Kanban and the missions opened apart; a bloc done here is not counted', async () => {
  const r = await mount(planned);
  try {
    await r.select(menu('Engine'), 'new-mission');
    await r.select(menu('Order'), 'here');
    assert.equal(launchButton().textContent, 'Launch 2 tasks and 1 mission');
    await r.select(menu('Card'), 'new-mission');
    assert.equal(launchButton().textContent, 'Launch 2 missions');
  } finally { await r.unmount(); }
});

test('Customise opens the Models panel under the row: the roles as columns, a Model and a Fallback row; a change applies to that bloc and resets in one click', async () => {
  const r = await mount(planned);
  try {
    const button = customise('Card')!;
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.title, 'Models of this bloc', 'no project: models only');
    assert.ok(!modelsPanel('Card'));
    await r.click(button);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(button.textContent, 'Close');
    const outer = customisePanel('Card')!;
    // Under the row, on the bloc's full width.
    assert.equal(outer.parentElement, bloc('Card').querySelector('[data-testid="bloc-bottom"]'));
    assert.equal(button.getAttribute('aria-controls'), outer.id);
    assert.ok(!outer.querySelector('[role="tablist"]'), 'one content, no tabs');
    const panel = modelsPanel('Card')!;
    assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-row]')).map((h) => [h.getAttribute('data-bloc-row'), h.textContent]),
      [['code', 'Coder'], ['review', 'Reviewer'], ['merge', 'Merger'], ['doc', 'Docs']]);
    assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-column]')).map((c) => c.getAttribute('data-bloc-column')), ['main', 'fallback']);
    const grid = panel.querySelector<HTMLElement>('[data-testid="bloc-models-grid"]')!;
    assert.match(grid.getAttribute('style')!, /repeat\(4, minmax\(110px, 1fr\)\)/, 'one column per role, wide enough to read a name');
    // The Model row first, then the Fallback row: the cells read across.
    assert.deepEqual(r.pickersIn(panel).map((p) => p.title.replace(/ for Card$/, '')), [
      'Model of the Coder', 'Model of the Reviewer', 'Model of the Merger', 'Model of the Docs',
      'Fallback of the Coder', 'Fallback of the Reviewer', 'Fallback of the Merger', 'Fallback of the Docs',
    ]);
    const codeMain = modelCell('Card', 'Model of the Coder');
    const codeFallback = modelCell('Card', 'Fallback of the Coder');
    // The inherit entry names what applies today, in full.
    assert.match(codeMain.textContent!, /Sonnet/);
    assert.ok(!codeMain.querySelector('.truncate'), 'a model name is not cut');
    await r.choose(codeMain, 'Opus', 'Anthropic');
    await r.choose(codeFallback, 'GPT-5.5');
    assert.equal(codeMain.getAttribute('data-changed'), 'true');
    // The other blocs are untouched.
    assert.equal(customise('Engine')!.textContent, 'Customise');
    await r.launch();
    assert.deepEqual(r.answers[0]!.groups, {
      Card: { code: { backend: 'claude', model: 'opus', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' } },
    });
    await r.click(bloc('Card').querySelector<HTMLButtonElement>('[data-testid="bloc-models-reset"]')!);
    assert.ok(!bloc('Card').querySelector('[data-testid="bloc-models-reset"]'), 'nothing left to reset');
    await r.click(button);
    assert.ok(!customisePanel('Card'), 'a second click folds it');
    assert.equal(button.textContent, 'Customise');
    await r.launch();
    assert.equal('groups' in r.answers[1]!, false);
  } finally { await r.unmount(); }
});

test('the presets wrap instead of overflowing the panel', async () => {
  const r = await mount(planned);
  try {
    await openModels(r, 'Card');
    const chips = modelsPanel('Card')!.querySelector<HTMLElement>('[data-testid="preset-chips"]')!;
    assert.match(chips.className, /flex-wrap/);
    assert.ok(!/overflow-x-auto/.test(chips.className));
  } finally { await r.unmount(); }
});

test('the Customise panel holds two tabs, Models and Integration, as a real tablist the arrows move along', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    await r.click(customise('A')!);
    const list = customisePanel('A')!.querySelector<HTMLElement>('[role="tablist"]')!;
    assert.equal(list.getAttribute('aria-label'), 'Customise A');
    const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    assert.deepEqual(tabs.map((b) => [b.dataset.tab, b.textContent]), [['models', 'Models'], ['integration', 'Integration']]);
    assert.equal(shownTab('A'), 'models', 'nothing changed: it opens on Models');
    assert.deepEqual(tabs.map((b) => [b.getAttribute('aria-selected'), b.tabIndex]), [['true', 0], ['false', -1]]);
    const content = customisePanel('A')!.querySelector<HTMLElement>('[role="tabpanel"]')!;
    assert.equal(content.getAttribute('aria-labelledby'), tab('A', 'models')!.id);
    assert.equal(tab('A', 'models')!.getAttribute('aria-controls'), content.id);
    assert.ok(modelsPanel('A') && !branchPanel());
    await r.click(tab('A', 'integration')!);
    assert.ok(branchPanel() && !modelsPanel('A'), 'one tab at a time');
    assert.equal(content.getAttribute('aria-labelledby'), tab('A', 'integration')!.id);
    assert.equal(tab('A', 'integration')!.title, 'Branch feat/branch-job, a pull request into main at the end', 'the branch named in its tooltip');
    await r.key(tab('A', 'integration')!, 'ArrowRight');
    assert.equal(shownTab('A'), 'models', 'the arrows wrap around');
    assert.equal(document.activeElement, tab('A', 'models'));
    await r.key(tab('A', 'models')!, 'End');
    assert.equal(shownTab('A'), 'integration');
    assert.equal(document.activeElement, tab('A', 'integration'));
    await r.key(tab('A', 'integration')!, 'ArrowLeft');
    assert.equal(shownTab('A'), 'models');
    // No line between the tabs and their content.
    for (const el of [customisePanel('A')!, list]) assert.ok(!/\bborder-[tblrxy]?\b|\bdivide-/.test(el.className));
  } finally { await r.unmount(); }
});

test('a change for this series marks the closed button "Customised" with a dot and a tooltip, and its tab with the same dot; the panel opens on the tab that holds it', async () => {
  branchRoute = (branch) => Response.json({ ok: true, branch });
  const r = await mount(landed(PR_LANDING));
  try {
    const button = customise('A')!;
    const closeAndRead = async () => {
      await r.click(button);
      assert.ok(!customisePanel('A'));
      return { text: button.textContent, dot: dotOf(button) !== null, title: button.title, changed: button.getAttribute('data-changed') };
    };
    // A fallback.
    await r.click(button);
    await r.choose(modelCell('A', 'Fallback of the Coder'), 'GPT-5.5');
    assert.equal(button.textContent, 'Close', 'open, it reads Close');
    assert.ok(!dotOf(button));
    assert.ok(dotOf(tab('A', 'models')!), 'the tab that holds the change has the dot');
    assert.equal(tab('A', 'models')!.getAttribute('data-changed'), 'true');
    assert.ok(!dotOf(tab('A', 'integration')!));
    assert.deepEqual(await closeAndRead(), { text: 'Customised', dot: true, title: 'Changed for this series: 1 model', changed: 'true' });
    // A model.
    await r.click(button);
    assert.equal(shownTab('A'), 'models', 'it opens on the tab that holds the change');
    await r.choose(modelCell('A', 'Model of the Coder'), 'Opus', 'Anthropic');
    assert.deepEqual(await closeAndRead(), { text: 'Customised', dot: true, title: 'Changed for this series: 2 models', changed: 'true' });
    // The integration.
    await r.click(button);
    await r.click(tab('A', 'integration')!);
    await r.click(card('keep'));
    assert.ok(dotOf(tab('A', 'integration')!));
    assert.ok(dotOf(tab('A', 'models')!));
    assert.deepEqual(await closeAndRead(), {
      text: 'Customised', dot: true, title: 'Changed for this series: 2 models and the integration (Branch feat/branch-job, kept)', changed: 'true',
    });
    await r.click(button);
    assert.equal(shownTab('A'), 'integration', 'both changed: the Integration tab first');
    // Models back to the pipeline's: the integration alone.
    await r.click(tab('A', 'models')!);
    await r.click(bloc('A').querySelector<HTMLButtonElement>('[data-testid="bloc-models-reset"]')!);
    assert.ok(!dotOf(tab('A', 'models')!));
    assert.deepEqual(await closeAndRead(), {
      text: 'Customised', dot: true, title: 'Changed for this series: the integration (Branch feat/branch-job, kept)', changed: 'true',
    });
    await r.click(button);
    assert.equal(shownTab('A'), 'integration');
    await r.click(resetBranch()!);
    assert.deepEqual(await closeAndRead(), { text: 'Customise', dot: false, title: 'Models and integration of this bloc', changed: null });
  } finally { await r.unmount(); }
});

test('a new destination starts from its own models: a new mission keeps the button, its panel shows the mission\'s model only', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    await openModels(r, 'A');
    await r.choose(modelCell('A', 'Model of the Coder'), 'Opus', 'Anthropic');
    await r.select(menu('A'), 'new-mission');
    assert.ok(!customisePanel('A'), 'a new destination folds the panel');
    assert.deepEqual(rowItems('A'), ['bloc-pipeline', 'bloc-customise']);
    assert.equal(customise('A')!.textContent, 'Customise', 'its own models start untouched');
    assert.equal(customise('A')!.title, 'The model of this bloc\'s mission');
    assert.equal(bloc('A').querySelector('[data-testid="bloc-hint"]')!.textContent, 'A mission opens for this bloc.');
    await r.click(customise('A')!);
    assert.ok(!customisePanel('A')!.querySelector('[role="tablist"]'), 'one content, no tabs');
    assert.ok(!branchPanel(), 'no integration for a mission');
    const panel = modelsPanel('A')!;
    assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-row]')).map((row) => row.getAttribute('data-bloc-row')), ['mission']);
    assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-column]')).map((c) => c.getAttribute('data-bloc-column')), ['main']);
    assert.equal(r.pickersIn(panel).length, 1);
    await r.choose(r.pickersIn(panel)[0]!, 'GPT-5.5');
    await r.click(customise('A')!);
    assert.equal(customise('A')!.textContent, 'Customised');
    assert.equal(customise('A')!.title, 'Changed for this series: 1 model');
    await r.launch();
    assert.deepEqual(r.answers[0]!.blocs!.A, { kind: 'new-mission' });
    assert.deepEqual(r.answers[0]!.groups, { A: { mission: { backend: 'codex', model: 'gpt-5.5' } } });
    assert.equal('landings' in r.answers[0]!, false);
  } finally { await r.unmount(); }
});

test('a bloc coded in this mission has no Customise button', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    assert.ok(customise('A'));
    await r.select(menu('A'), 'here');
    assert.ok(!customise('A'));
    assert.ok(!customisePanel('A'));
    await r.launch();
    assert.deepEqual(r.answers[0], { mode: 'sequential-here', roles: {}, blocs: { A: { kind: 'here' } }, note: undefined });
  } finally { await r.unmount(); }
});

test('a bloc points to a subscription account by its instance id; an account to sign in again is listed but not pickable', async () => {
  const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }] });
  try {
    await openModels(r, 'A');
    const codeMain = modelCell('A', 'Model of the Coder');
    const codeFallback = modelCell('A', 'Fallback of the Coder');
    await r.choose(codeMain!, 'Opus', 'Anthropic · KRZDIGITAL');
    assert.equal(codeMain!.querySelector('span[title]')!.getAttribute('title'), 'Anthropic · KRZDIGITAL / Opus');
    await r.openMenu(codeFallback!);
    const personal = r.rail().find((b) => b.getAttribute('aria-label') === 'Anthropic · Perso')!;
    assert.ok(personal, 'the account to sign in again stays on the rail');
    await r.click(personal);
    assert.deepEqual(r.options().slice(1).map((o) => [r.optionLabel(o), o.disabled]), [['Opus', true]]);
    await r.closeMenu();
    await r.launch();
    assert.deepEqual(r.answers[0]!.groups, { A: { code: { backend: 'claude@krz', model: 'opus' } } });
  } finally { await r.unmount(); }
});

test('once the daemon took it, the card is the receipt: what left and where, what stays in discussion; not editable', async () => {
  const r = await mount(planned);
  try {
    await r.type(bloc('Order').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!, 'Tomorrow');
    await r.launch();
    const answer = r.answers[0]!;
    // Refused by the daemon (no receipt): the card stays the plan, never a receipt of tasks that did not leave.
    await r.settle(null);
    assert.ok(!document.querySelector('[data-testid="plan-receipt"]'));
    assert.equal(blocCards().length, 3);
    // Taken: the event carries the receipt the daemon kept.
    const receipt = planReceiptOf({
      behavior: 'allow',
      updatedInput: {
        plan: answer,
        receipt: {
          round: 1, earlier_tasks: 0,
          blocs: [
            { bloc: 'Card', volets: ['Bloc card', 'Pipeline list'], destination: answer.blocs!.Card },
            { bloc: 'Engine', volets: ['Per-bloc pipeline'], destination: answer.blocs!.Engine },
            { bloc: 'Order', volets: ['Order in a bloc'], destination: answer.blocs!.Order, missing: 'Nobody looked at the engine yet.' },
          ],
        },
      },
    });
    await r.settle(receipt);
    assert.equal(blocCards().length, 0);
    assert.equal(launchButtons().length, 0);
    const view = document.querySelector('[data-testid="plan-receipt"]')!;
    const line = (name: string) => view.querySelector(`[data-receipt-bloc="${name}"]`)!.textContent;
    assert.match(view.textContent!, /^Launched this round/);
    assert.equal(line('Card'), 'Card2 tasks → Code, review, merge, docOn the Kanban');
    assert.match(line('Engine')!, /^Engine1 task → .*On the Kanban$/);
    assert.match(view.textContent!, /Still under discussion/);
    assert.equal(line('Order'), 'OrderTomorrow');
  } finally { await r.unmount(); }
});

const answerButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="plan-answer"]'));

test('"Reply" sits inside the message field, says it launches nothing, and is enabled by the message or a held bloc\'s note, even with nothing ready', async () => {
  const r = await mount(planned);
  try {
    assert.equal(answerButtons().length, 1);
    const reply = answerButtons()[0]!;
    assert.equal(reply.textContent, 'Reply');
    assert.equal(reply.parentElement, document.querySelector('[data-testid="plan-message"] textarea')!.parentElement, 'beside the field, in its box');
    assert.match(reply.className, /bottom-1\.5 right-1\.5/);
    assert.equal(reply.title, 'Sends this message and the notes of the blocs not ready to the pilot. Launches nothing.');
    assert.ok(!document.querySelector('[data-testid="plan-launch-bar"] [data-testid="plan-answer"]'), 'no longer in the button row');
    for (const button of answerButtons()) assert.equal(button.disabled, true, 'nothing written yet');
    // A note on a ready bloc does not count: only a held one carries a note.
    const order = bloc('Order').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!;
    await r.type(order, '   ');
    assert.equal(answerButtons()[0]!.disabled, true, 'blank text is nothing');
    await r.type(order, 'Look at the dispatcher first');
    for (const button of answerButtons()) assert.equal(button.disabled, false);
    // Nothing ready: Launch is disabled, the answer is not.
    await r.select(menu('Card'), 'wait');
    await r.select(menu('Engine'), 'wait');
    assert.equal(launchButton().disabled, true);
    assert.equal(answerButtons()[0]!.disabled, false);
    await r.type(order, '');
    assert.equal(answerButtons()[0]!.disabled, true);
    await r.type(document.querySelector<HTMLTextAreaElement>('textarea')!, 'Cut it in two');
    assert.equal(answerButtons()[0]!.disabled, false, 'the free message alone is enough');
  } finally { await r.unmount(); }
});

test('the answer without launching says launch: false, with the picks, the notes and the message, and no landing', async () => {
  const r = await mount(planned);
  try {
    await r.type(bloc('Order').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!, 'Look at the dispatcher first');
    await r.type(document.querySelector<HTMLTextAreaElement>('textarea')!, 'Cut Card in two');
    await r.click(answerButtons().at(-1)!);
    await r.until(() => r.answers.length > 0, 'the answer to be sent');
    assert.deepEqual(r.answers[0], {
      mode: 'kanban-full',
      roles: {},
      blocs: { Card: { kind: 'pipeline', pipeline: 'full' }, Engine: { kind: 'pipeline', pipeline: 'code-self' }, Order: { kind: 'wait', note: 'Look at the dispatcher first' } },
      note: 'Cut Card in two',
      launch: false,
    });
  } finally { await r.unmount(); }
});

test('Launch still sends the typed message with the plan', async () => {
  const r = await mount(planned);
  try {
    await r.type(document.querySelector<HTMLTextAreaElement>('[data-testid="plan-message"] textarea')!, 'Go ahead');
    await r.launch();
    assert.equal(r.answers[0]!.note, 'Go ahead');
    assert.equal('launch' in r.answers[0]!, false);
  } finally { await r.unmount(); }
});

test('a bloc proposed on a pipeline that was not found says so and names what it follows; a proposed pipeline that exists is kept', async () => {
  const r = await mount({
    ...planned,
    blocs: {
      Card: { destination: 'full', not_found: 'full-copy' },
      Engine: { destination: 'new-mission', not_found: 'ghost-flow' },
      Order: { destination: 'code-self' },
    },
  });
  try {
    const notice = (name: string) => bloc(name).querySelector('[data-testid="bloc-pipeline-not-found"]');
    assert.equal(notice('Card')!.textContent, 'The pilot proposed the pipeline “full-copy”, which was not found: this bloc follows Code, review, merge, doc instead.');
    assert.equal(notice('Engine')!.textContent, 'The pilot proposed the pipeline “ghost-flow”, which was not found: this bloc follows In a new mission instead.');
    assert.equal(notice('Order'), null);
    assert.equal(menu('Order').value, 'code-self');
    // Once the person picks something else, the notice has said its piece.
    await r.select(menu('Card'), 'code-self');
    assert.equal(notice('Card'), null);
    await r.launch();
    assert.deepEqual(r.answers[0]!.blocs, {
      Card: { kind: 'pipeline', pipeline: 'code-self' }, Engine: { kind: 'new-mission' }, Order: { kind: 'pipeline', pipeline: 'code-self' },
    });
  } finally { await r.unmount(); }
});

test('a bloc that opened on the project\'s default says so until the person picks another; an unusable default is told once', async () => {
  const r = await mount({
    ...planned,
    blocs: { Card: { destination: 'code-self', project_default: true }, Engine: { destination: 'full' }, Order: { destination: 'full' } },
    project_default: { pipeline: 'code-self' },
  });
  try {
    const mark = (name: string) => bloc(name).querySelector('[data-testid="bloc-project-default"]');
    assert.equal(mark('Card')!.textContent, 'The project\'s default pipeline');
    assert.ok(!mark('Engine'), 'a bloc the pilot named is not marked');
    assert.ok(!document.querySelector('[data-testid="plan-project-default-refused"]'));
    await r.select(menu('Card'), 'full');
    assert.ok(!mark('Card'));
  } finally { await r.unmount(); }

  const refused = await mount({
    ...planned,
    project_default: { pipeline: 'ui-flow', refusal: { pipeline: 'ui-flow', reason: 'unavailable', unavailable: { step: 'review', kind: 'review', reason: 'no_agent_type', agentType: 'reviewer' } } },
  });
  try {
    assert.match(document.querySelector('[data-testid="plan-project-default-refused"]')!.textContent ?? '',
      /^This project's default pipeline “ui-flow” could not be used \(.+\): the blocs nobody named follow your own default instead\.$/);
  } finally { await refused.unmount(); }
});

test('an answer that launched nothing shows a receipt that says so, with the message and each bloc\'s pick and note', async () => {
  const receipt = planReceiptOf({
    behavior: 'allow',
    updatedInput: {
      plan: { mode: 'kanban-full', roles: {}, note: 'Cut Card in two', launch: false },
      launched: false,
      receipt: {
        round: 1, earlier_tasks: 0, launched: false,
        blocs: [
          { bloc: 'Card', volets: ['Bloc card', 'Pipeline list'], destination: { kind: 'pipeline', pipeline: 'full' } },
          { bloc: 'Order', volets: ['Order in a bloc'], destination: { kind: 'wait', note: 'Tomorrow' }, missing: 'Nobody looked at the engine yet.' },
        ],
      },
    },
  });
  assert.equal(receipt?.launched, false);
  assert.equal(receipt?.note, 'Cut Card in two');
  const r = await mount(planned, { pending: false, receipt });
  try {
    const view = document.querySelector('[data-testid="plan-receipt"]')!;
    assert.equal(view.querySelector('[data-testid="plan-not-launched"]')!.textContent, 'Nothing was launched: your answer went back to the pilot.');
    assert.doesNotMatch(view.textContent!, /Launched this round|On the Kanban/);
    assert.equal(view.querySelector('[data-testid="plan-receipt-note"]')!.textContent, 'Your message: Cut Card in two');
    assert.equal(view.querySelector('[data-receipt-bloc="Card"]')!.textContent, 'CardYou picked Code, review, merge, doc');
    assert.equal(view.querySelector('[data-receipt-bloc="Order"]')!.textContent, 'OrderNot ready · Tomorrow');
  } finally { await r.unmount(); }
});

test('a launched receipt carries no "launched: false" nor the message', () => {
  const receipt = planReceiptOf({
    behavior: 'allow',
    updatedInput: { plan: { mode: 'kanban-full', roles: {}, note: 'Go' }, receipt: { round: 1, earlier_tasks: 0, blocs: [] } },
  });
  assert.deepEqual(receipt, { round: 1, earlierTasks: 0, blocs: [] });
});

test('an answered card shows the receipt the daemon kept, round included, after a reload', async () => {
  const receipt: PlanReceipt = {
    round: 2, earlierTasks: 3,
    blocs: [
      { bloc: 'Card', parts: 2, destination: { kind: 'new-mission' }, changed: 1 },
      { bloc: 'Order', parts: 1, destination: { kind: 'wait' }, missing: 'Nobody looked at the engine yet.', changed: 0 },
    ],
  };
  const r = await mount(planned, { pending: false, receipt });
  try {
    assert.equal(document.querySelector('[data-testid="plan-round"]')!.textContent, 'Round 2 · 3 tasks already launched in earlier rounds');
    const receiptView = document.querySelector('[data-testid="plan-receipt"]')!;
    assert.equal(receiptView.querySelector('[data-receipt-bloc="Card"]')!.textContent, 'Card2 tasks → In a new mission · 1 model changedNew mission');
    assert.equal(receiptView.querySelector('[data-receipt-bloc="Order"]')!.textContent, 'OrderNobody looked at the engine yet.');
  } finally { await r.unmount(); }
});

test('a later round says so above the blocs; the first one does not', async () => {
  const r = await mount({ ...planned, round: { number: 3, earlier_tasks: 1 } });
  try {
    assert.equal(document.querySelector('[data-testid="plan-round"]')!.textContent, 'Round 3 · 1 task already launched in earlier rounds');
  } finally { await r.unmount(); }
  const first = await mount(planned);
  try { assert.ok(!document.querySelector('[data-testid="plan-round"]')); } finally { await first.unmount(); }
});

/** A `Storage` that outlives one jsdom window: the tab's sessionStorage across a reload. */
function tabStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

test('TODO #515: a reload of a pending plan card gives back the destinations, the models, the held notes and the note', async () => {
  const storage = tabStorage();
  const long = 'Merge volet 2 before volet 3.\nKeep the migration out of tonight.';
  let r = await mount(planned, { missionId: 'm1', storage });
  try {
    await r.select(menu('Engine'), 'full');
    await openModels(r, 'Engine');
    await r.choose(modelCell('Engine', 'Model of the Coder'), 'GPT-5.5');
    await r.type(bloc('Order').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!, 'later');
    await r.type(document.querySelector('textarea')!, long);
  } finally { await r.unmount(); }

  r = await mount(planned, { missionId: 'm1', storage });
  try {
    assert.equal(menu('Engine').value, 'full');
    assert.equal(customise('Engine')!.textContent, 'Customised');
    assert.equal(customise('Engine')!.title, 'Changed for this series: 1 model');
    assert.equal(bloc('Order').querySelector<HTMLInputElement>('[data-testid="bloc-note"]')!.value, 'later');
    assert.equal(document.querySelector('textarea')!.value, long);
    await r.launch();
    assert.deepEqual(r.answers[0], {
      mode: 'kanban-full',
      roles: {},
      blocs: { Card: { kind: 'pipeline', pipeline: 'full' }, Engine: { kind: 'pipeline', pipeline: 'full' }, Order: { kind: 'wait', note: 'later' } },
      groups: { Engine: { code: { backend: 'codex', model: 'gpt-5.5' } } },
      note: long,
    });
  } finally { await r.unmount(); }

  // Sent: the next card of the same plan starts fresh.
  r = await mount(planned, { missionId: 'm1', storage });
  try {
    assert.equal(menu('Engine').value, 'code-self');
    assert.equal(document.querySelector('textarea')!.value, '');
  } finally { await r.unmount(); }
});

test('TODO #515: a plan the daemon did not receive keeps its draft; another mission or another plan starts empty', async () => {
  const storage = tabStorage();
  let r = await mount(planned, { missionId: 'm1', storage, delivered: false });
  try {
    await r.type(document.querySelector('textarea')!, 'keep me');
    await r.launch();
  } finally { await r.unmount(); }

  r = await mount(planned, { missionId: 'm1', storage });
  try { assert.equal(document.querySelector('textarea')!.value, 'keep me'); } finally { await r.unmount(); }
  r = await mount(planned, { missionId: 'm2', storage });
  try { assert.equal(document.querySelector('textarea')!.value, ''); } finally { await r.unmount(); }
  r = await mount({ ...planned, chantier: 'Another job' }, { missionId: 'm1', storage });
  try { assert.equal(document.querySelector('textarea')!.value, ''); } finally { await r.unmount(); }
});

/* The Integration menu: beside each Kanban bloc's Models menu, how its pipeline's work reaches the target, overridden for this series. */
const landed = (landing: NonNullable<SeriesPlanFormPayload['landing']>, extra: Partial<SeriesPlanFormPayload> = {}): SeriesPlanFormPayload => ({
  kind: 'series_plan', chantier: 'Branch job', volets: [{ title: 'A' }], landing, ...extra,
});
const LANDING = { project: 'acme', prefix: 'feat/', branch: 'feat/branch-job', base_ref: 'origin/main', continues: false };
const BRANCHES = [
  { name: 'feat/kanban-pr-landing', committed_at: 3 },
  { name: 'main', committed_at: 2 },
  { name: 'fix/old', committed_at: 1 },
];
const PR_LANDING = { ...LANDING, mode: 'pr' as const, target: 'main', kind: 'new' as const, finish: 'merge' as const, branches: BRANCHES };
const LOCAL_LANDING = { ...PR_LANDING, mode: 'local' as const, base_ref: 'main' };
/** A bloc's Integration tab, once its panel is open. */
const integration = (name = 'A') => tab(name, 'integration')!;
/** Opens a bloc's Customise panel on its Integration tab. */
async function openIntegration(r: Awaited<ReturnType<typeof mount>>, name = 'A') {
  if (!customisePanel(name)) await r.click(customise(name)!);
  if (integration(name).getAttribute('aria-selected') !== 'true') await r.click(integration(name));
}
/** What the Integration tab says: the chosen card's sentence, or that the pipeline has none. */
async function lineText(r: Awaited<ReturnType<typeof mount>>, name = 'A'): Promise<string> {
  await openIntegration(r, name);
  const chosen = bloc(name).querySelector('[data-testid="plan-integration"] [role="radio"][aria-checked="true"] > span');
  return (chosen ? chosen.firstChild!.textContent : bloc(name).querySelector('[data-testid="bloc-integration-none"]')!.textContent) ?? '';
}
/** The Integration tab's tooltip, which names the branch. */
async function lineTitle(r: Awaited<ReturnType<typeof mount>>, name = 'A'): Promise<string> {
  await openIntegration(r, name);
  return integration(name).title;
}
const branchPanel = (name = 'A') => bloc(name).querySelector<HTMLElement>('[data-testid="bloc-branch-panel"]');
const branchInput = (name = 'A') => bloc(name).querySelector<HTMLInputElement>('[data-testid="plan-branch-input"]')!;
const branchError = (name = 'A') => bloc(name).querySelector<HTMLElement>('[data-testid="plan-branch-error"]');
const segment = (group: 'plan-branch-kind', value: string, name = 'A') =>
  bloc(name).querySelector<HTMLButtonElement>(`[data-testid="${group}"] button[data-value="${value}"]`);
/** One of the three integration cards of the open panel. */
const card = (value: 'target' | 'merge' | 'keep', name = 'A') =>
  bloc(name).querySelector<HTMLButtonElement>(`[data-testid="plan-integration"] [role="radio"][data-value="${value}"]`)!;
const listed = (name = 'A') => Array.from(bloc(name).querySelectorAll<HTMLButtonElement>('[data-testid="plan-branch-list"] [role="option"]'));
const resetBranch = (name = 'A') => bloc(name).querySelector<HTMLButtonElement>('[data-testid="bloc-branch-reset"]');

async function typeTopic(r: Awaited<ReturnType<typeof mount>>, value: string, input: HTMLInputElement = branchInput()) {
  await r.type(input, value);
}

test('a job without a project has no Integration tab and sends no landing', async () => {
  const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }] });
  try {
    await r.click(customise('A')!);
    assert.ok(modelsPanel('A'));
    assert.ok(!tab('A', 'integration') && !customisePanel('A')!.querySelector('[role="tablist"]'));
    await r.launch();
    for (const key of ['branch', 'finish', 'landings']) assert.equal(key in r.answers[0]!, false, key);
  } finally { await r.unmount(); }
});

test('no Advanced section: the Integration tab, after Models, shows how the work reaches the target', async () => {
  branchChecks.length = 0;
  const r = await mount(landed(PR_LANDING));
  try {
    assert.ok(!/Advanced/.test(document.body.textContent!), 'the Advanced section is gone');
    assert.ok(!branchPanel());
    await r.click(customise('A')!);
    assert.ok(tab('A', 'models')!.compareDocumentPosition(integration()) & r.window.Node.DOCUMENT_POSITION_FOLLOWING, 'after the Models tab');
    assert.equal(await lineText(r), 'On a branch, merged into main at the end');
    assert.ok(!/Landing|Branch:/.test(bloc('A').textContent!), 'the word a person reads is Integration');
    assert.equal(integration().getAttribute('data-changed'), null);
    await r.launch();
    for (const key of ['branch', 'finish', 'landings']) assert.equal(key in r.answers[0]!, false, `untouched, no ${key}`);
    assert.deepEqual(branchChecks, [], 'the proposal judged at opening is not checked again');
  } finally { await r.unmount(); }
});

test('the menu says each case in the editor\'s words; its tooltip names the branch; a pipeline with no repository step has none', async () => {
  const own = (id: string, landing?: unknown, steps = [step({ id: 'code', kind: 'code', role: 'code', terminal: true })]) => ({
    id, name: id, version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2, steps, ...(landing ? { landing } : {}),
  });
  const pipelines = [
    ...LISTED,
    own('merged-flow', { branch: 'job', finish: 'merge' }),
    own('kept-flow', { branch: 'job', finish: 'keep' }),
    own('on-target', { branch: 'target' }),
  ];
  await withPipelines(async () => {
    const r = await mount(landed({ ...LOCAL_LANDING, pull_request: { base_ref: 'origin/main' } }));
    try {
      await pipelinesRead(r);
      assert.equal(await lineText(r), 'Directly in main', 'a built-in follows a project that merges locally');
      assert.equal(await lineTitle(r), 'Directly in main');
      await r.select(menu('A'), 'merged-flow');
      assert.equal(await lineText(r), 'On a branch, merged into main at the end');
      assert.equal(await lineTitle(r), 'Branch feat/branch-job, merged into main at the end');
      await r.select(menu('A'), 'kept-flow');
      assert.equal(await lineText(r), 'On a branch, kept');
      assert.equal(await lineTitle(r), 'Branch feat/branch-job, kept');
      await r.select(menu('A'), 'to-forge');
      assert.equal(await lineText(r), 'On a branch, merged into main at the end');
      assert.equal(await lineTitle(r), 'Branch feat/branch-job, opens a pull request into main');
      await r.select(menu('A'), 'write');
      assert.equal(await lineText(r), 'None: this pipeline does not touch the repository');
      assert.ok(!branchPanel(), 'nothing to choose');
      assert.equal(integration().getAttribute('data-branch'), 'none');
      await r.launch();
      assert.equal('landings' in r.answers[0]!, false);
    } finally { await r.unmount(); }
    const pr = await mount(landed(PR_LANDING, { blocs: { A: { destination: 'on-target' } } }));
    try {
      await pipelinesRead(pr);
      assert.equal(await lineText(pr), 'Directly in main', 'its own landing wins over a pull request project');
    } finally { await pr.unmount(); }
  }, pipelines);
});

test('a payload without mode nor target reads as the pull request project it was', async () => {
  const r = await mount(landed(LANDING));
  try {
    assert.equal(await lineTitle(r), 'Branch feat/branch-job, a pull request into main at the end');
    assert.ok(branchPanel()!.querySelector('[data-testid="plan-resolves-issues"]'));
  } finally { await r.unmount(); }
});

test('the Integration panel: three cards with a line each, the pipeline\'s own marked; a change is for this series only, in the accent colour, and goes back to the pipeline\'s in one click', async () => {
  branchChecks.length = 0;
  branchRoute = (branch) => Response.json({ ok: true, branch });
  const r = await mount(landed(PR_LANDING));
  try {
    await openIntegration(r);
    const cards = Array.from(bloc('A').querySelectorAll<HTMLButtonElement>('[data-testid="plan-integration"] [role="radio"]'));
    assert.deepEqual(cards.map((c) => c.dataset.value), ['target', 'merge', 'keep']);
    assert.deepEqual(cards.map((c) => c.firstElementChild!.textContent), [
      'Directly in main', 'On a branch, merged into main at the end · what the pipeline says', 'On a branch, kept',
    ]);
    assert.equal(card('merge').lastElementChild!.textContent, 'The tasks gather on one branch; a last task opens its pull request into main.');
    assert.equal(card('merge').getAttribute('aria-checked'), 'true');
    // A pipeline that works on a branch cannot be sent straight to the target by the answer.
    assert.equal(card('target').disabled, true);
    assert.match(card('target').textContent!, /it works on a branch/);
    // The branch appears because the work goes on one.
    assert.equal(segment('plan-branch-kind', 'new')!.getAttribute('aria-pressed'), 'true');
    assert.equal(branchPanel()!.querySelector('[data-testid="plan-branch-prefix"]')!.textContent, 'feat/');
    assert.equal(branchInput().value, 'branch-job');
    assert.ok(!resetBranch(), 'nothing changed yet');
    assert.ok(!/for this series only/.test(branchPanel()!.textContent!));
    await typeTopic(r, 'other-name');
    await r.click(card('keep'));
    assert.equal(card('keep').getAttribute('aria-checked'), 'true');
    assert.equal(await lineText(r), 'On a branch, kept');
    assert.equal(integration().getAttribute('data-changed'), 'true');
    assert.ok(dotOf(integration()), 'the accent dot on its tab');
    assert.match(branchPanel()!.textContent!, /Changed for this series only; the pipeline is not changed\. Back to the pipeline's/);
    await r.until(() => branchChecks.length === 1 && !launchButton().disabled, 'the name to be checked');
    assert.deepEqual(branchChecks.map((c) => [c.branch, c.kind]), [['feat/other-name', 'new']]);
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'new', name: 'feat/other-name' }, finish: 'keep' } });
    for (const key of ['branch', 'finish']) assert.equal(key in r.answers[0]!, false, `no top-level ${key}`);

    await r.click(resetBranch()!);
    assert.equal(await lineText(r), 'On a branch, merged into main at the end');
    assert.equal(integration().getAttribute('data-changed'), null);
    assert.equal(branchInput().value, 'branch-job');
    assert.ok(!resetBranch());
    await r.launch();
    assert.equal('landings' in r.answers[1]!, false, 'back to the pipeline\'s: it lands as it says');
  } finally { await r.unmount(); }
});

test('a project that merges locally: a built-in directly in the target has no branch; one of the other cards takes it onto a new branch for this series', async () => {
  branchRoute = (branch) => Response.json({ ok: true, branch });
  const r = await mount(landed(LOCAL_LANDING));
  try {
    assert.equal(await lineText(r), 'Directly in main');
    await openIntegration(r);
    assert.equal(card('target').getAttribute('aria-checked'), 'true');
    assert.match(card('target').textContent!, /what the pipeline says/);
    assert.equal(card('target').lastElementChild!.textContent, 'Each finished task lands in main; no shared branch.');
    assert.ok(!segment('plan-branch-kind', 'new'), 'no branch while the work goes directly in the target');
    assert.ok(!bloc('A').querySelector('[data-testid="plan-branch-input"]'));
    await r.click(card('merge'));
    assert.equal(card('merge').lastElementChild!.textContent, 'The tasks gather on one branch; a last task merges it into main.');
    assert.equal(segment('plan-branch-kind', 'new')!.getAttribute('aria-pressed'), 'true');
    assert.equal(branchInput().value, 'branch-job', 'the name the job would get');
    assert.ok(!branchPanel()!.querySelector('[data-testid="plan-resolves-issues"]'), 'no pull request, no issues to close');
    await r.until(() => !launchButton().disabled, 'the name to be checked');
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'new', name: 'feat/branch-job' } } });
    await r.click(card('keep'));
    await r.launch();
    assert.deepEqual(r.answers[1]!.landings, { full: { branch: { kind: 'new', name: 'feat/branch-job' }, finish: 'keep' } });
    await r.click(card('target'));
    assert.ok(!segment('plan-branch-kind', 'new'), 'back on the target, the branch goes');
    assert.ok(!resetBranch(), 'the pipeline\'s own again');
    await r.launch();
    assert.equal('landings' in r.answers[2]!, false);
  } finally { await r.unmount(); }
});

test('two blocs on one pipeline share its branch; another pipeline gets its own; an existing branch is picked for one only', async () => {
  branchRoute = (branch, kind) => Response.json({ ok: true, branch, kind });
  await withPipelines(async () => {
    const form = landed(PR_LANDING, {
      volets: [{ title: 'a1', group: 'A' }, { title: 'b1', group: 'B' }, { title: 'c1', group: 'C' }],
      blocs: { A: { destination: 'full' }, B: { destination: 'full' }, C: { destination: 'ui-flow' } },
    });
    const r = await mount(form);
    try {
      await r.until(() => menu('C').value === 'ui-flow' && document.querySelector('[data-pipelines="loaded"]') !== null, 'the account\'s pipelines to be listed');
      assert.equal(await lineTitle(r, 'A'), 'Branch feat/branch-job, a pull request into main at the end');
      assert.equal(await lineTitle(r, 'B'), integration('A').title, 'same pipeline, same branch');
      assert.equal(await lineTitle(r, 'C'), 'Branch feat/branch-job-ui-flow, a pull request into main at the end', 'a further pipeline adds its id');
      assert.match(bloc('B').querySelector('[data-testid="bloc-branch-hint"]')!.textContent!, /Shared with the bloc “A”/);
      assert.match(bloc('A').querySelector('[data-testid="bloc-branch-hint"]')!.textContent!, /Applies to every bloc of this pipeline/);
      await r.click(segment('plan-branch-kind', 'existing', 'A')!);
      await r.click(listed('A')[0]!);
      assert.equal(integration('A').getAttribute('data-changed'), 'true');
      assert.equal(integration('B').getAttribute('data-changed'), 'true', 'the change is the pipeline\'s');
      assert.equal(customise('B')!.getAttribute('data-changed'), 'true');
      assert.equal(integration('B').title, 'Branch feat/kanban-pr-landing, a pull request into main at the end');
      assert.equal(integration('C').getAttribute('data-changed'), null);
      assert.equal(customise('C')!.getAttribute('data-changed'), null);
      assert.equal(integration('C').title, 'Branch feat/branch-job-ui-flow, a pull request into main at the end');
      await r.until(() => !launchButton().disabled, 'the pick to be checked');
      await r.launch();
      assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'existing', name: 'feat/kanban-pr-landing' } } });
    } finally { await r.unmount(); }
  });
});

test('a typed name goes to the daemon: its refusal shows under the field and blocks the launch; its numbering is shown', async () => {
  branchChecks.length = 0;
  branchRoute = (branch) => (branch.includes('timon')
    ? Response.json({ error: 'reserved', code: 'plan_branch_refused', params: { detail: 'reserved for Timon' }, ok: false, refusal: 'reserved for Timon' }, { status: 400 })
    : Response.json({ ok: true, branch: `${branch}-2` }));
  const r = await mount(landed(PR_LANDING));
  try {
    await openIntegration(r);
    await typeTopic(r, 'timon-thing');
    await r.until(() => branchError() !== null, 'the refusal to show');
    assert.match(branchError()!.textContent!, /reserved for Timon/);
    assert.equal(branchInput().getAttribute('aria-invalid'), 'true');
    assert.equal(launchButton().disabled, true);
    assert.deepEqual(branchChecks.map((c) => [c.branch, c.kind]), [['feat/timon-thing', 'new']]);
    await typeTopic(r, 'taken');
    await r.until(() => /Created as feat\/taken-2/.test(branchPanel()!.textContent!), 'the numbered name to show');
    assert.equal(launchButton().disabled, false);
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'new', name: 'feat/taken' } } });
  } finally { await r.unmount(); }
});

test('an unnamed branch or a refused proposal opens the Integration panel with its error', async () => {
  const r = await mount(landed({ ...PR_LANDING, branch: 'feat/fix-bfd1c111de16', refusal: 'it carries an id' }));
  try {
    assert.equal(customise('A')!.getAttribute('aria-expanded'), 'true');
    assert.equal(shownTab('A'), 'integration');
    assert.equal(integration().getAttribute('aria-selected'), 'true');
    assert.match(branchError()!.textContent!, /it carries an id/);
    assert.equal(launchButton().disabled, true);
  } finally { await r.unmount(); }
  const unnamed = await mount(landed({ ...PR_LANDING, branch: 'feat/<topic>' }));
  try {
    assert.equal(branchInput().value, '');
    assert.match(branchError()!.textContent!, /Name the branch/);
    assert.equal(launchButton().disabled, true);
  } finally { await unnamed.unmount(); }
});

test('"Existing" lists the repository\'s branches but the target, checks the pick and sends it as it is', async () => {
  for (const landing of [LOCAL_LANDING, PR_LANDING]) {
    branchChecks.length = 0;
    branchRoute = (branch, kind) => (branch === 'fix/old'
      ? Response.json({ error: 'landed', code: 'plan_branch_refused', params: { detail: 'fix/old already landed in main' } }, { status: 400 })
      : Response.json({ ok: true, branch, kind }));
    const r = await mount(landed(landing));
    try {
      await openIntegration(r);
      // On a project that merges locally, the built-in works in the target: take it onto a branch first.
      if (landing.mode === 'local') await r.click(card('merge'));
      await r.click(segment('plan-branch-kind', 'existing')!);
      assert.deepEqual(listed().map((o) => o.textContent), ['feat/kanban-pr-landing', 'fix/old'], 'newest first, never the target');
      assert.match(branchError()!.textContent!, /Pick the branch/);
      assert.equal(launchButton().disabled, true, 'nothing picked yet');
      await r.click(listed()[1]!);
      await r.until(() => branchError()?.textContent?.includes('already landed') === true, 'the refusal to show');
      assert.equal(launchButton().disabled, true);
      await r.click(listed()[0]!);
      await r.until(() => !launchButton().disabled, 'the pick to be accepted');
      assert.deepEqual(branchChecks.map((c) => [c.branch, c.kind]), [['fix/old', 'existing'], ['feat/kanban-pr-landing', 'existing']]);
      await r.launch();
      assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'existing', name: 'feat/kanban-pr-landing' } } });
    } finally { await r.unmount(); }
  }
});

test('a long branch list gets a search field; an empty one says so', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ name: `feat/topic-${i}`, committed_at: 100 - i }));
  const r = await mount(landed({ ...LOCAL_LANDING, branches: [...many, { name: 'fix/needle', committed_at: 1 }] }));
  try {
    await openIntegration(r);
    await r.click(card('keep'));
    await r.click(segment('plan-branch-kind', 'existing')!);
    assert.equal(listed().length, 13);
    const search = branchPanel()!.querySelector<HTMLInputElement>('[data-testid="plan-branch-search"]')!;
    await typeTopic(r, 'NEED', search);
    assert.deepEqual(listed().map((o) => o.textContent), ['fix/needle']);
    await typeTopic(r, 'nothing-like-it', search);
    assert.equal(listed().length, 0);
    assert.match(branchPanel()!.textContent!, /No branch matches/);
  } finally { await r.unmount(); }
  const none = await mount(landed({ ...LOCAL_LANDING, branches: [{ name: 'main', committed_at: 1 }] }));
  try {
    await openIntegration(none);
    await none.click(card('merge'));
    await none.click(segment('plan-branch-kind', 'existing')!);
    assert.match(branchPanel()!.querySelector('[data-testid="plan-branch-none"]')!.textContent!, /no other branch/);
    assert.equal(launchButton().disabled, true);
  } finally { await none.unmount(); }
});

test('"On a branch, kept" is sent for the pipeline, said on its menu, and drops the issues box', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    await openIntegration(r);
    await r.click(branchPanel()!.querySelector<HTMLInputElement>('[data-testid="plan-resolves-issues"]')!);
    await r.click(card('keep'));
    assert.equal(await lineText(r), 'On a branch, kept');
    assert.ok(!branchPanel()!.querySelector('[data-testid="plan-resolves-issues"]'));
    await r.click(resetBranch()!);
    assert.equal(branchPanel()!.querySelector<HTMLInputElement>('[data-testid="plan-resolves-issues"]')!.checked, false, 'back to the pipeline\'s unticks it too');
    await r.click(card('keep'));
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { finish: 'keep' } }, 'no pull request, nothing to close');
  } finally { await r.unmount(); }
});

test('the branch of the job under way is offered picked, and the person may name another one', async () => {
  for (const landing of [PR_LANDING, { ...LOCAL_LANDING, pull_request: { base_ref: 'origin/main' } }]) {
    branchChecks.length = 0;
    branchRoute = (branch, kind) => (branch.includes('0123abcd')
      ? Response.json({ error: 'id', code: 'plan_branch_refused', params: { detail: 'it carries an id' } }, { status: 400 })
      : Response.json({ ok: true, branch, kind }));
    await withPipelines(async () => {
      // A project that merges locally carries its branch on for a pipeline that works on one.
      const form = landed({ ...landing, branch: 'feat/started', continues: true, finish: 'keep' }, { blocs: { A: { destination: 'to-forge' } } });
      const r = await mount(landing.mode === 'pr' ? landed({ ...landing, branch: 'feat/started', continues: true, finish: 'keep' }) : form);
      try {
        if (landing.mode !== 'pr') await r.until(() => menu('A').value === 'to-forge', 'the account\'s pipelines to be listed');
        assert.equal(await lineTitle(r), landing.mode === 'pr' ? 'Branch feat/started, kept' : 'Branch feat/started, opens a pull request into main',
          'the end the series chose, unless the pipeline decides it');
        assert.equal(segment('plan-branch-kind', 'existing')!.getAttribute('aria-pressed'), 'true');
        assert.equal(listed()[0]!.textContent, 'feat/started');
        assert.equal(listed()[0]!.getAttribute('aria-selected'), 'true');
        assert.match(branchPanel()!.querySelector('[data-testid="plan-branch-continues"]')!.textContent!, /carries on/);
        assert.equal(launchButton().disabled, false);
        assert.deepEqual(branchChecks, [], 'the job under way needs no check');

        await r.click(segment('plan-branch-kind', 'new')!);
        assert.equal(branchInput().value, '');
        assert.equal(launchButton().disabled, true, 'a new branch needs a name');
        await typeTopic(r, 'fix-0123abcd');
        await r.until(() => branchError()?.textContent?.includes('carries an id') === true, 'the refusal to show');
        assert.equal(launchButton().disabled, true);
        await typeTopic(r, 'release-automation');
        await r.until(() => !launchButton().disabled, 'the new name to be accepted');
        if (landing.mode === 'pr') await r.click(card('merge'));
        else assert.equal(card('keep').disabled, true, 'the open_pr step decides the end');
        await r.launch();
        const id = landing.mode === 'pr' ? 'full' : 'to-forge';
        assert.deepEqual(r.answers[0]!.landings, { [id]: { branch: { kind: 'new', name: 'feat/release-automation' } } });
      } finally { await r.unmount(); }
    });
  }
});

test('carrying on with the job under way keeps the end the series chose', async () => {
  const r = await mount(landed({ ...PR_LANDING, branch: 'feat/started', continues: true, finish: 'keep' }));
  try {
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { finish: 'keep' } }, 'the branch carries on by itself; the end is said');
  } finally { await r.unmount(); }
});

test('"Resolves its issues entirely" sits in the Integration panel, only for a pull request, off by default, and is sent only when ticked', async () => {
  const r = await mount(landed(PR_LANDING));
  try {
    await r.launch();
    assert.equal('landings' in r.answers[0]!, false, 'untouched, nothing to say');
  } finally { await r.unmount(); }
  const ticked = await mount(landed(PR_LANDING));
  try {
    await openIntegration(ticked);
    const box = branchPanel()!.querySelector<HTMLInputElement>('[data-testid="plan-resolves-issues"]')!;
    assert.equal(box.checked, false);
    await ticked.click(box);
    await ticked.click(customise('A')!);
    assert.equal(customise('A')!.textContent, 'Customised', 'folded, the button still says it changed');
    assert.match(customise('A')!.title, /^Changed for this series: the integration/);
    await ticked.launch();
    assert.deepEqual(ticked.answers[0]!.landings, { full: { resolves_issues: true } });
    assert.equal('resolves_issues' in ticked.answers[0]!, false, 'never at the top level');
  } finally { await ticked.unmount(); }
});

test('the session draft keeps each pipeline\'s branch and end', async () => {
  const storage = tabStorage();
  branchRoute = (branch) => Response.json({ ok: true, branch });
  let r = await mount(landed(PR_LANDING), { missionId: 'm1', storage });
  try {
    await openIntegration(r);
    await r.click(segment('plan-branch-kind', 'existing')!);
    await r.click(listed()[0]!);
    await r.click(card('keep'));
  } finally { await r.unmount(); }

  r = await mount(landed(PR_LANDING), { missionId: 'm1', storage });
  try {
    assert.equal(customise('A')!.textContent, 'Customised');
    assert.equal(await lineText(r), 'On a branch, kept');
    assert.equal(integration().getAttribute('data-changed'), 'true');
    await r.until(() => !launchButton().disabled, 'the restored pick to be checked again');
    await r.launch();
    assert.deepEqual(r.answers[0]!.landings, { full: { branch: { kind: 'existing', name: 'feat/kanban-pr-landing' }, finish: 'keep' } });
  } finally { await r.unmount(); }
});

/* ── Pipelines: the account's own, one that cannot run here, and the list's state ── */

const step = (s: Record<string, unknown>) => ({
  instructions: '', output: {}, proof: [], on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon', ...s,
});
/** Built-ins as the daemon lists them, then pipelines of the person's own. */
const LISTED = [
  { id: 'full', name: 'Code, review, merge, doc', version: 1, builtin: true, owner_user_id: null, created_at: null, updated_at: null, steps: [
    step({ id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } }),
    step({ id: 'review', kind: 'review', role: 'review', on: { pass: 'merge', fail: 'code' } }),
    step({ id: 'merge', kind: 'merge', role: 'merge', on: { pass: 'doc' }, terminal: true }),
    step({ id: 'doc', kind: 'doc', role: 'doc' }),
  ] },
  { id: 'ui-flow', name: 'UI change', version: 2, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2, steps: [
    step({ id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } }),
    step({ id: 'review', kind: 'review', role: 'review', on: { fail: 'code' }, maxIterations: 2, terminal: true, backend: 'claude', model: 'opus' }),
  ] },
  { id: 'write', name: 'Writing, read by a person', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2, steps: [
    step({ id: 'draft', kind: 'doc', role: 'doc', on: { pass: 'read' } }),
    step({ id: 'read', kind: 'human', terminal: true }),
  ] },
  { id: 'to-forge', name: 'To the forge', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 2, steps: [
    step({ id: 'code', kind: 'code', role: 'code', terminal: true }),
    step({ id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' }),
  ] },
];

async function withPipelines<T>(run: () => Promise<T>, listed: readonly unknown[] = LISTED): Promise<T> {
  pipelinesRoute = () => Response.json({ pipelines: listed });
  try { return await run(); } finally { pipelinesRoute = () => Response.json({ pipelines: [] }); }
}

/** The list fails its first read, then answers `listed`. */
async function withFailingList<T>(run: () => Promise<T>, listed: readonly unknown[]): Promise<T> {
  let reads = 0;
  pipelinesRoute = () => {
    reads += 1;
    return reads === 1 ? Response.json({ error: 'internal' }, { status: 500 }) : Response.json({ pipelines: listed });
  };
  try { return await run(); } finally { pipelinesRoute = () => Response.json({ pipelines: [] }); }
}

/** Waits until the card read the account's pipelines. */
async function pipelinesRead(r: Awaited<ReturnType<typeof mount>>) {
  await r.until(() => document.querySelector('[data-testid="plan-blocs"][data-pipelines="loaded"]') !== null, 'the account\'s pipelines to be listed');
}

/** Opens a bloc's Pipeline dropdown and gives back its entry `id`. */
async function optionOf(r: Awaited<ReturnType<typeof mount>>, name: string, id: string) {
  if (menu(name).getAttribute('aria-expanded') !== 'true') await r.click(menu(name));
  await r.until(() => pipelineOption(id) !== null, `the entry ${id} to be listed`);
  return pipelineOption(id)!;
}

test('the account\'s pipelines join the menu; one picked sends it, and its step roles make the model columns', async () => {
  await withPipelines(async () => {
    const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }] });
    try {
      assert.equal((await optionOf(r, 'A', 'ui-flow')).textContent, 'UI change');
      assert.equal(pipelineOption('ui-flow')!.closest('[role="group"]')!.getAttribute('data-group'), 'kanban');
      await r.select(menu('A'), 'ui-flow');
      await openModels(r, 'A');
      const panel = modelsPanel('A')!;
      assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-row]')).map((row) => row.getAttribute('data-bloc-row')), ['code', 'review']);
      // The review step sets its own model: the cell says it comes from the pipeline.
      assert.match(modelCell('A', 'Model of the Reviewer').textContent!, /Opus/);
      await r.launch();
      assert.deepEqual(r.answers[0]!.blocs, { A: { kind: 'pipeline', pipeline: 'ui-flow' } });
    } finally { await r.unmount(); }
  });
});

test('a step run by a person shows that in its column instead of a model', async () => {
  await withPipelines(async () => {
    const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }], blocs: { A: { destination: 'write' } } });
    try {
      await pipelinesRead(r);
      await openModels(r, 'A');
      const panel = modelsPanel('A')!;
      assert.deepEqual(Array.from(panel.querySelectorAll('[data-bloc-row]')).map((row) => row.getAttribute('data-bloc-row')), ['doc']);
      assert.match(panel.querySelector<HTMLElement>('[data-testid="bloc-models-grid"]')!.getAttribute('style')!, /repeat\(2,/, 'a column for the person\'s step');
      assert.match(panel.textContent!, /Person's step/);
      assert.equal(panel.querySelector('[data-bloc-person]')!.textContent, 'run by a person');
    } finally { await r.unmount(); }
  });
});

test('a pipeline no agent of the project can run is disabled with its reason; a bloc proposed on it falls back to full, said', async () => {
  await withPipelines(async () => {
    const form: SeriesPlanFormPayload = {
      kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }], blocs: { A: { destination: 'ui-flow' } },
      pipeline_availability: { 'ui-flow': { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'globex.tester' } },
    };
    const r = await mount(form);
    try {
      const option = await optionOf(r, 'A', 'ui-flow');
      assert.equal(option.disabled, true, 'listed, disabled');
      assert.equal(option.firstElementChild!.textContent, 'UI change');
      assert.equal(option.querySelector('[data-option-reason]')!.textContent,
        'Not available in this project: globex.tester, who runs the review step, is not in this project');
      await r.click(option);
      assert.equal(menu('A').getAttribute('aria-expanded'), 'true', 'a disabled entry cannot be picked');
      await r.click(menu('A'));
      assert.equal(menu('A').value, 'full');
      assert.match(bloc('A').querySelector('[data-testid="bloc-pipeline-missing"]')!.textContent!,
        /The pipeline “ui-flow” cannot run in this project/);
      await r.launch();
      assert.deepEqual(r.answers[0]!.blocs, { A: { kind: 'pipeline', pipeline: 'full' } });
    } finally { await r.unmount(); }
  });
});

test('a list that could not be read keeps the proposed pipeline, holds the launch, and a retry settles it', async () => {
  await withFailingList(async () => {
    const r = await mount({ kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A' }], blocs: { A: { destination: 'ui-flow' } } });
    const failed = () => document.querySelector<HTMLElement>('[data-testid="plan-pipelines-failed"]');
    try {
      await r.until(() => failed() !== null, 'the failed list to be said');
      assert.match(failed()!.textContent!, /“ui-flow” stays selected: Launch waits/);
      assert.equal(menu('A').value, 'ui-flow');
      assert.equal(launchButton().disabled, true);
      await r.click(document.querySelector<HTMLButtonElement>('[data-testid="plan-pipelines-retry"]')!);
      await r.until(() => failed() === null && !launchButton().disabled, 'the list to be read again');
      await r.launch();
      assert.deepEqual(r.answers[0]!.blocs, { A: { kind: 'pipeline', pipeline: 'ui-flow' } });
    } finally { await r.unmount(); }
  }, LISTED);
});

test('a bloc on a pipeline that opens a pull request shows it read-only but for the branch, in a project that merges locally', async () => {
  await withPipelines(async () => {
    const r = await mount(landed({ ...LOCAL_LANDING, pull_request: { base_ref: 'origin/main' } }));
    try {
      await pipelinesRead(r);
      assert.equal(await lineText(r), 'Directly in main', 'the project\'s own landing first');
      await r.select(menu('A'), 'to-forge');
      assert.equal(await lineText(r), 'On a branch, merged into main at the end');
      assert.equal(integration().title, 'Branch feat/branch-job, opens a pull request into main');
      await openIntegration(r);
      assert.ok(segment('plan-branch-kind', 'new'), 'the branch can change');
      assert.equal(card('merge').getAttribute('aria-checked'), 'true');
      assert.match(card('merge').textContent!, /“Open a pull request” step opens its pull request/);
      assert.equal(card('keep').disabled, true, 'the end cannot');
      assert.equal(card('target').disabled, true);
      assert.match(bloc('A').querySelector('[data-testid="bloc-branch-hint"]')!.textContent!, /“Open a pull request” step decides the end/);
      assert.ok(branchPanel()!.querySelector('[data-testid="plan-resolves-issues"]'), 'its pull request may resolve the issues');
      await r.launch();
      assert.deepEqual(r.answers[0]!.blocs, { A: { kind: 'pipeline', pipeline: 'to-forge' } });
      assert.equal('landings' in r.answers[0]!, false);
    } finally { await r.unmount(); }
  });
});

test('a project that cannot open the pull request its pipeline asks for says why and holds the launch', async () => {
  await withPipelines(async () => {
    const r = await mount(landed({ ...LOCAL_LANDING, pull_request: { base_ref: 'origin/main', refusal: 'no GitHub account' } }));
    try {
      await r.select(menu('A'), 'to-forge');
      assert.match(bloc('A').querySelector('[data-testid="bloc-branch-pr-refused"]')!.textContent!, /which this project cannot open yet: no GitHub account/);
      assert.equal(launchButton().disabled, true);
      await r.select(menu('A'), 'full');
      assert.equal(launchButton().disabled, false);
    } finally { await r.unmount(); }
  });
});

// ── The crew: who runs a bloc's pipeline, between the dropdown and Customise ──

/** Who runs each step in the job's project, as the daemon sends it. */
const CREW: NonNullable<SeriesPlanFormPayload['crew']> = {
  pilot: 'shop.main',
  pipelines: {
    full: [
      { step: 'code', kind: 'code', agents: ['shop.coder'] },
      { step: 'review', kind: 'review', agents: ['shop.reviewer'] },
      { step: 'merge', kind: 'merge', agents: ['shop.merger'] },
      { step: 'doc', kind: 'doc', agents: ['shop.librarian'] },
    ],
    'code-self': [{ step: 'code', kind: 'code', agents: ['shop.coder'] }],
    'ui-flow': [
      { step: 'code', kind: 'code', agents: ['shop.coder'] },
      { step: 'review', kind: 'review', agents: ['shop.coder'] },
    ],
    write: [
      { step: 'draft', kind: 'doc', agents: ['shop.writer-a', 'shop.writer-b'], agentType: 'research' },
      { step: 'read', kind: 'human', agents: [], person: { name: 'Ada', avatar_url: null, you: true } },
    ],
  },
};
const crewed: SeriesPlanFormPayload = { ...planned, crew: CREW };
/** The faces of a bloc's crew, by their accessible name. */
const crewFaces = (name: string) => Array.from(bloc(name).querySelectorAll<HTMLElement>('[data-testid="bloc-crew"] [role="img"]'));
const crewNames = (name: string) => crewFaces(name).map((f) => f.getAttribute('aria-label')!.split('. ')[0]);

test('the crew sits between the Pipeline dropdown and Customise, which goes to the far right of the row', async () => {
  const r = await mount(crewed);
  try {
    assert.deepEqual(rowItems('Card'), ['bloc-pipeline', 'bloc-crew', 'bloc-customise']);
    assert.match(customise('Card')!.className, /\bml-auto\b/, 'the empty space before the button');
    assert.match(bloc('Card').querySelector('[data-testid="bloc-menus"]')!.className, /\bflex\b/);
    assert.ok(!/flex-wrap/.test(bloc('Card').querySelector('[data-testid="bloc-menus"]')!.className), 'the crew never pushes the button to a new line');
    assert.equal(bloc('Card').querySelector('[data-testid="bloc-crew"]')!.getAttribute('aria-label'), 'Who runs Card');
  } finally { await r.unmount(); }
});

test('a built-in shows its agents in the order of its steps, each with its step and model; a one-step pipeline has one', async () => {
  const r = await mount(crewed);
  try {
    assert.deepEqual(crewNames('Card'), ['shop.coder', 'shop.reviewer', 'shop.merger', 'shop.librarian']);
    const [coder] = crewFaces('Card');
    assert.equal(coder!.getAttribute('aria-label'), 'shop.coder. Code · Sonnet');
    assert.equal(coder!.tabIndex, 0, 'reachable by keyboard');
    assert.ok(!bloc('Card').querySelector('[data-testid="bloc-crew"]')!.textContent!.includes('Code'), 'no step label under the faces');
    assert.deepEqual(crewNames('Engine'), ['shop.coder']);
  } finally { await r.unmount(); }
});

test('changing the pipeline changes the crew; a new mission shows its pilot; a bloc done here or held back shows none', async () => {
  const r = await mount(crewed);
  try {
    assert.ok(!bloc('Order').querySelector('[data-testid="bloc-crew"]'), 'held back');
    await r.select(menu('Card'), 'code-self');
    assert.deepEqual(crewNames('Card'), ['shop.coder']);
    await r.select(menu('Card'), 'new-mission');
    assert.deepEqual(crewNames('Card'), ['shop.main']);
    assert.match(crewFaces('Card')[0]!.getAttribute('aria-label')!, /Pilot of the new mission/);
    await r.select(menu('Card'), 'here');
    assert.ok(!bloc('Card').querySelector('[data-testid="bloc-crew"]'), 'done in this mission');
    assert.deepEqual(rowItems('Card'), ['bloc-pipeline']);
  } finally { await r.unmount(); }
});

test('an agent of several steps shows once; every agent of a step\'s type shows, said in the tooltip; a person\'s step shows the person', async () => {
  await withPipelines(async () => {
    const r = await mount({ ...crewed, volets: [{ title: 'A' }, { title: 'B' }], blocs: { A: { destination: 'ui-flow' }, B: { destination: 'write' } } });
    try {
      await pipelinesRead(r);
      assert.deepEqual(crewNames('A'), ['shop.coder']);
      assert.equal(crewFaces('A')[0]!.getAttribute('aria-label'), 'shop.coder. Code · Sonnet. Review · Opus');
      assert.deepEqual(crewNames('B'), ['shop.writer-a', 'shop.writer-b', 'You']);
      assert.match(crewFaces('B')[0]!.getAttribute('aria-label')!, /the least busy of the 2 takes it/);
      assert.equal(crewFaces('B')[2]!.getAttribute('aria-label'), 'You. Person\'s step · a person');
    } finally { await r.unmount(); }
  });
});

test('an agent whose model is changed for this series wears the accent ring, the others none', async () => {
  const r = await mount(crewed);
  try {
    const ringed = () => Array.from(bloc('Card').querySelectorAll('[data-crew-member][data-changed="true"]')).map((li) => li.getAttribute('data-crew-member'));
    assert.deepEqual(ringed(), []);
    await openModels(r, 'Card');
    await r.choose(modelCell('Card', 'Model of the Reviewer'), 'GPT-5.5');
    assert.deepEqual(ringed(), ['agent:shop.reviewer']);
    const reviewer = crewFaces('Card')[1]!;
    assert.match(reviewer.getAttribute('aria-label')!, /Review · GPT-5\.5\. Model changed for this series/);
    assert.match(reviewer.querySelector('.ring-primary') ? 'ring' : '', /ring/);
  } finally { await r.unmount(); }
});

test('a long crew folds into +N rather than growing the row', async () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `shop.${n}`);
  const r = await mount({ ...crewed, crew: { ...CREW, pipelines: { ...CREW.pipelines, 'code-self': [{ step: 'code', kind: 'code', agents: many, agentType: 'coder' }] } } });
  try {
    assert.deepEqual(crewNames('Engine'), ['shop.a', 'shop.b', 'shop.c', '3 more: shop.d, shop.e, shop.f']);
    assert.equal(crewFaces('Engine')[3]!.textContent, '+3');
  } finally { await r.unmount(); }
});
