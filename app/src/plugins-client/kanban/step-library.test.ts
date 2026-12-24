/**
 * The step library, the "Steps" tab of `/kanban/pipelines`
 * (`step-library.tsx`): the built-in templates — read from the daemon's
 * `step-template-definition.ts` itself, loaded by path — then the account's
 * own; a built-in is read-only and duplicated to be changed; an own template
 * is edited with the pipeline inspector's fields, label above field, and
 * saved as a new version from the one it was read at; a field taken away is
 * reset, a refusal lands on its field, a delete refused names its pipelines.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { toast } from 'sonner';
import { waitUntil } from '../../lib/test-wait';
import { templateBody, templateChanged, type StepTemplateView } from './step-library-api';
import { changeTemplateAgentType, stepOfTemplate, switchExecutor, templateIssues, templateOfStep } from './step-library-model';

/** The daemon's built-in templates, as `GET /api/kanban/steps` answers them. */
async function builtins(): Promise<StepTemplateView[]> {
  const src = resolve(process.cwd(), '..', 'orchestrator', 'src');
  const mod = await import(pathToFileURL(resolve(src, 'step-template-definition.ts')).href) as {
    BUILTIN_STEP_TEMPLATES: ReadonlyArray<Omit<StepTemplateView, 'owner_user_id' | 'created_at' | 'updated_at'>>;
  };
  return mod.BUILTIN_STEP_TEMPLATES.map((tpl) => ({ ...structuredClone(tpl), owner_user_id: null, created_at: null, updated_at: null }));
}

const SECURITY: StepTemplateView = {
  id: 'security', name: 'Security review', version: 3, builtin: false, icon: 'bug', description: 'Looks for unsafe code.',
  executor: 'agent', kind: 'review', runner: { role: 'review' }, instructions: 'Look for injections.',
  output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
  proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], capabilities: ['none'],
  owner_user_id: 'u1', created_at: 1, updated_at: 2,
};

test('a template is its one step and back: the built-ins and an own template read unchanged', async () => {
  for (const tpl of [...await builtins(), SECURITY]) {
    const back = templateOfStep(stepOfTemplate(templateBody(tpl)), templateBody(tpl));
    assert.equal(templateChanged(tpl, back), false, `${tpl.id} reads back as it was`);
  }
  const step = stepOfTemplate(templateBody(SECURITY));
  assert.deepEqual([step.kind, step.role, step.terminal, step.on], ['review', 'review', true, {}]);

  // A person's step keeps the contract and its first verdict, never a runner or a model.
  const person = switchExecutor({ ...templateBody(SECURITY), backend: 'claude' }, 'human');
  assert.deepEqual([person.executor, person.kind, person.runner, person.backend, person.assignee, person.proof.length], ['human', undefined, undefined, undefined, 'owner', 1]);
  assert.equal(stepOfTemplate(person).kind, 'human');
  // Back to an agent: a coder's step, named by its agent type, never a kind.
  const agent = switchExecutor(person, 'agent');
  assert.deepEqual([agent.agentType, agent.kind, agent.runner, agent.repository, agent.passWhen, agent.proof],
    ['coder', undefined, undefined, 'writes_worktree', { rule: 'contract' }, []]);
  // Another agent type pre-fills its repository setting, pass rule and the field the rule reads.
  const merger = changeTemplateAgentType(agent, 'merger');
  assert.deepEqual([merger.agentType, merger.repository, merger.proof, merger.output.merged_sha],
    ['merger', 'merges_branch', [{ id: 'merged_sha', field: 'merged_sha' }], { type: 'git_sha', required: true }]);
  const reviewer = changeTemplateAgentType(agent, 'reviewer');
  assert.deepEqual([reviewer.repository, reviewer.passWhen, reviewer.proof],
    ['reads_worktree', { rule: 'decision', field: 'verdict', passing: ['pass'] }, [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]]);
  assert.ok(reviewer.output.verdict, 'the decision field comes with it');
  // A custom agent type touches no repository and passes on its contract.
  assert.deepEqual([changeTemplateAgentType(agent, 'writer').repository, changeTemplateAgentType(agent, 'writer').passWhen], ['none', { rule: 'contract' }]);
  // A template stored with a kind is converted: its kind and post go.
  const converted = changeTemplateAgentType(templateBody(SECURITY), 'reviewer');
  assert.deepEqual([converted.kind, converted.runner, converted.agentType, converted.repository, converted.proof],
    [undefined, undefined, 'reviewer', 'reads_worktree', [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }]]);
  // Read back as the store fills it, an agent-type template reads unchanged.
  assert.deepEqual(templateOfStep(stepOfTemplate(converted), converted), converted);

  // The API's refusals: the step's fields on the step, the runner as its post and agent, the name on the header.
  const placed = templateIssues([
    { path: ['runner', 'role'], message: 'only a doc step has the doc role' },
    { path: ['proof', 0, 'field'], message: 'no such field' },
    { path: ['name'], message: 'too long' },
    { path: [], message: 'invalid' },
  ]);
  assert.deepEqual(placed.step.map((i) => i.path), [['steps', 0, 'role'], ['steps', 0, 'proof', 0, 'field']]);
  assert.deepEqual(placed.header.map((i) => i.message), ['too long', 'invalid']);
});

type Sent = { url: string; method: string; body: unknown };

async function mount(options: { can?: boolean; respond?: (sent: Sent) => Response | undefined; url?: string; page?: boolean } = {}) {
  const served = [...await builtins(), SECURITY];
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: options.url ?? 'http://localhost/kanban/pipelines?tab=steps', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'SVGElement',
    'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'DocumentFragment',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLAnchorElement', 'InputEvent'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const sent: Sent[] = [];
  install('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const call: Sent = { url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    sent.push(call);
    const own = options.respond?.(call);
    if (own) return own;
    if (url === '/api/ui/auth/me') return Response.json({ user: null, needsSetup: false, can: { 'kanban-pipelines:manage': options.can ?? true } });
    if (url === '/api/ui/kanban/steps') return Response.json({ templates: served });
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'acme.reviewer', project: 'acme' }] });
    return Response.json({}, { status: 404 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  await (await import('@/hooks/use-me')).refreshMe();
  const { StepLibrary } = await import('./step-library');
  const { KanbanPipelinesPage } = await import('./pipelines-page');
  const router = { bfcacheId: 'test', back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace() {} };
  const root = createRoot(document.getElementById('root')!);
  const render = async () => {
    await React.act(async () => {
      root.render(React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(options.page ? KanbanPipelinesPage : StepLibrary)));
    });
  };
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const click = async (el: Element | null) => {
    assert.ok(el, 'the element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
  };
  const type = async (el: Element | null, value: string) => {
    assert.ok(el, 'the field to type in');
    const field = el as HTMLInputElement;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
      field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    await new Promise((r) => setTimeout(r, 0));
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { render, until, click, type, unmount, sent };
}

const items = () => Array.from(document.querySelectorAll('[data-template-item]')).map((el) => el.getAttribute('data-template-item'));
const editorOf = () => document.querySelector<HTMLElement>('[data-template-editor]');

test('the library lists the built-ins then the account\'s own; a built-in is read-only and duplicated to be changed', async () => {
  const m = await mount({
    respond: ({ url, method }) => (url === '/api/ui/kanban/steps/review/duplicate' && method === 'POST'
      ? Response.json({ template: { ...SECURITY, id: 'review-copy', name: 'Review (copy)', version: 1, icon: undefined } }, { status: 201 })
      : undefined),
  });
  try {
    await m.render();
    await m.until(() => items().length === 5, 'the library');
    assert.deepEqual(items(), ['code', 'review', 'merge', 'doc', 'security']);
    await m.click(document.querySelector('[data-template-item="review"]'));
    await m.until(() => editorOf()?.getAttribute('data-template-editor') === 'review', 'the review template');
    assert.ok(document.querySelector('[data-template-readonly]'), 'a built-in reads only');
    assert.ok(!document.querySelector('[data-template-name]'));
    assert.match(editorOf()!.textContent ?? '', /An agent reads the branch and passes it or requests changes\./);
    assert.match(editorOf()!.textContent ?? '', /verdict is pass/);
    await m.click(document.querySelector('[data-template-duplicate]'));
    await m.until(() => editorOf()?.getAttribute('data-template-editor') === 'review-copy', 'the copy, selected');
    assert.ok(document.querySelector('[data-template-name]'), 'the copy is editable');
    assert.deepEqual(items(), ['code', 'review', 'merge', 'doc', 'review-copy', 'security']);
  } finally {
    await m.unmount();
  }
});

test('a new step run by a person: its form previewed from the contract, created through POST', async () => {
  let created: Record<string, unknown> | null = null;
  const m = await mount({
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/steps' && method === 'POST') {
        created = body as Record<string, unknown>;
        return Response.json({ template: { ...SECURITY, ...created, id: 'legal', version: 1, capabilities: ['none'] } }, { status: 201 });
      }
      return undefined;
    },
  });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-template-create]'), 'the new button');
    await m.click(document.querySelector('[data-template-create]'));
    await m.until(() => editorOf()?.getAttribute('data-template-editor') === ':new', 'the new template');
    await m.type(document.querySelector('[data-template-name]'), 'Legal sign-off');
    // No kind to choose: the runner picker lists the agent types, then a person.
    assert.ok(!document.querySelector('[data-template-kind], [data-edit-kind-select]'));
    assert.equal((document.querySelector('[data-edit-agent-type]') as HTMLSelectElement).value, 'coder');
    assert.ok(document.querySelector('[data-agent-types-link][href="/agents"]'), 'agent types are managed in the roles page');
    assert.equal((document.querySelector('[data-edit-repository]') as HTMLSelectElement).value, 'writes_worktree');
    assert.equal((document.querySelector('[data-edit-pass-when]') as HTMLSelectElement).value, 'contract');
    await m.type(document.querySelector('[data-edit-agent-type]'), ':person');
    await m.until(() => !!document.querySelector('[data-edit-assignee-choice]'), 'who answers');
    assert.ok(!document.querySelector('[data-edit-agent]'), 'no agent, no model');
    await m.type(document.querySelector('[data-edit-instructions]'), 'Check the licence of every new dependency.');
    // A decision field, and its verdict proof: the preview says which value passes.
    await m.click(document.querySelector('[data-edit-field-add]'));
    await m.type(document.querySelector('[data-output-field="field"] [data-edit-field-type]'), 'enum');
    await m.click(document.querySelector('[data-proof-add="review_verdict"]'));
    await m.until(() => !!document.querySelector('[data-human-preview] [data-human-choice="yes"]'), 'the preview');
    assert.equal(document.querySelector('[data-human-preview] [data-human-choice="yes"]')?.getAttribute('data-human-passes'), 'true');
    assert.ok(!document.querySelector('[data-proof-add]'), 'one verdict at most');
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => created !== null, 'the create');
    assert.deepEqual(created, {
      name: 'Legal sign-off', description: '', executor: 'human', instructions: 'Check the licence of every new dependency.',
      output: { summary: { type: 'markdown', required: false }, field: { type: 'enum', values: ['yes', 'no'], required: true } },
      proof: [{ id: 'review_verdict', field: 'field', equals: 'yes' }], assignee: 'owner',
    });
    await m.until(() => editorOf()?.getAttribute('data-template-editor') === 'legal', 'the stored template selected');
  } finally {
    await m.unmount();
  }
});

test('an own template is saved as a new version from the one read; a field taken away is reset, a refusal lands on its field', async () => {
  const patches: Record<string, unknown>[] = [];
  const m = await mount({
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/steps/security' && method === 'PATCH') {
        patches.push(body as Record<string, unknown>);
        if (patches.length === 1) {
          return Response.json({ error: 'invalid step template', issues: [{ path: ['runner', 'role'], message: 'only a doc step has the doc role' }] }, { status: 400 });
        }
        return Response.json({ template: { ...SECURITY, version: 4, icon: undefined, instructions: 'Look for injections and secrets.' } });
      }
      if (url === '/api/ui/kanban/steps/security' && method === 'DELETE') {
        return Response.json({ error: 'step template "security" is used by pipeline "careful": change them first' }, { status: 409 });
      }
      return undefined;
    },
  });
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  answerConfirmsForTests(() => true);
  try {
    await m.render();
    await m.until(() => items().includes('security'), 'the library');
    await m.click(document.querySelector('[data-template-item="security"]'));
    await m.until(() => !!document.querySelector('[data-template-fields]'), 'the inspector\'s fields');
    // Label above field, as in the pipeline inspector.
    assert.ok(document.querySelector('[data-edit-runner] [data-labelled]'));
    // Stored with a kind and a post: said, with the way to its agent type.
    assert.equal((document.querySelector('[data-edit-agent-type]') as HTMLSelectElement).value, 'reviewer');
    assert.ok(document.querySelector('[data-legacy-runner="post"] [data-legacy-convert]'));
    await m.type(document.querySelector('[data-edit-instructions]'), 'Look for injections and secrets.');
    // The icon picker previews each icon beside its name.
    await m.click(document.querySelector('[data-template-icon]'));
    await m.until(() => !!document.querySelector('[data-template-icon-option="rocket"] svg'), 'the icons, each drawn');
    assert.equal(document.querySelector('[data-template-icon-option="bug"]')?.getAttribute('aria-selected'), 'true');
    await m.click(document.querySelector('[data-template-icon-option="default"]'));
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => patches.length === 1, 'the first save');
    assert.equal(patches[0]!.version, 3, 'from the version read');
    assert.deepEqual(patches[0]!.reset, ['icon'], 'the icon taken away goes back to its default');
    assert.equal(patches[0]!.instructions, 'Look for injections and secrets.');
    await m.until(() => /only a doc step has the doc role/.test(document.querySelector('[data-edit-runner]')?.textContent ?? ''), 'the refusal on the runner field');
    assert.match(document.querySelector('[data-template-refused]')?.textContent ?? '', /1 problem/);
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => patches.length === 2 && /Version 4/.test(document.querySelector('[data-template-header]')?.textContent ?? ''), 'saved as version 4');

    // A template a pipeline uses is not deleted: the daemon says which pipeline.
    await m.click(document.querySelector('[data-template-delete]'));
    await m.until(() => !!document.querySelector('[data-template-error]'), 'the refusal');
    assert.match(document.querySelector('[data-template-error]')!.textContent ?? '', /used by pipeline "careful"/);
    assert.ok(items().includes('security'));
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('an agent\'s change opened in the library: asks before replacing a draft, saved from the version it was proposed against', async () => {
  const patches: Record<string, unknown>[] = [];
  const m = await mount({
    respond: ({ url, method, body }) => {
      if (url !== '/api/ui/kanban/steps/security' || method !== 'PATCH') return undefined;
      patches.push(body as Record<string, unknown>);
      return Response.json({ error: 'step template "security" is at version 3, not 2: reload it' }, { status: 409 });
    },
  });
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const { handOff } = await import('./proposal-handoff');
  const asked: string[] = [];
  let answer = false;
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  const instructions = () => (document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement | null)?.value;
  const propose = () => import('react').then((React) => React.act(async () => {
    handOff({ target: 'step', id: 'security', version: 2, body: { ...templateBody(SECURITY), instructions: 'The agent\'s instructions.' } });
  }));
  try {
    await m.render();
    await m.until(() => items().includes('security'), 'the library');
    await m.click(document.querySelector('[data-template-item="security"]'));
    await m.until(() => !!document.querySelector('[data-edit-instructions]'), 'the fields');
    await m.type(document.querySelector('[data-edit-instructions]'), 'My own instructions.');

    // A draft here: asked; refused, it stays.
    await propose();
    await m.until(() => asked.length === 1, 'the question');
    assert.deepEqual(asked, ['Replace your unsaved changes with the proposal?']);
    await m.until(() => true, 'the answer applied');
    assert.equal(instructions(), 'My own instructions.');

    // Agreed: the proposal is the draft, saved from version 2, not the listed 3.
    answer = true;
    await propose();
    await m.until(() => instructions() === 'The agent\'s instructions.', 'the proposal as the draft');
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => patches.length === 1, 'the save');
    assert.equal(patches[0]!.version, 2, 'a newer stored version answers a conflict instead of being overwritten');
    assert.equal(patches[0]!.instructions, 'The agent\'s instructions.');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});

test('an agent\'s change of a template since deleted and created again is not opened in the library', async (t) => {
  const toasts = t.mock.method(toast, 'error', () => '');
  const m = await mount();
  const { handOff } = await import('./proposal-handoff');
  const instructions = () => (document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement | null)?.value;
  try {
    await m.render();
    await m.until(() => items().includes('security'), 'the library');
    await m.click(document.querySelector('[data-template-item="security"]'));
    await m.until(() => !!document.querySelector('[data-edit-instructions]'), 'the fields');
    // The listed one was created at 1: the change was made from another record.
    await import('react').then((React) => React.act(async () => {
      handOff({ target: 'step', id: 'security', version: 3, baseCreatedAt: 99, body: { ...templateBody(SECURITY), instructions: 'Over a replacement.' } });
    }));
    await m.until(() => toasts.mock.callCount() === 1, 'the refusal');
    assert.match(String(toasts.mock.calls[0]!.arguments[0]), /deleted and created again/);
    assert.notEqual(instructions(), 'Over a replacement.');
  } finally {
    await m.unmount();
  }
});

test('a change opened in the library saves naming the template it was proposed against; a plain save names none', async () => {
  const patches: Record<string, unknown>[] = [];
  const m = await mount({
    respond: ({ url, method, body }) => {
      if (url !== '/api/ui/kanban/steps/security' || method !== 'PATCH') return undefined;
      patches.push(body as Record<string, unknown>);
      // The daemon's answer once the template was deleted and created again under its id.
      if ((body as { expectedCreatedAt?: number }).expectedCreatedAt !== undefined) {
        return Response.json({ error: 'step template "security" was deleted and created again since: reload it' }, { status: 409 });
      }
      return Response.json({ template: { ...SECURITY, version: 4, instructions: 'Plain save.' } });
    },
  });
  const { handOff } = await import('./proposal-handoff');
  try {
    await m.render();
    await m.until(() => items().includes('security'), 'the library');
    await m.click(document.querySelector('[data-template-item="security"]'));
    await m.until(() => !!document.querySelector('[data-edit-instructions]'), 'the fields');
    await import('react').then((React) => React.act(async () => {
      handOff({ target: 'step', id: 'security', version: 3, baseCreatedAt: 1, body: { ...templateBody(SECURITY), instructions: 'The agent\'s instructions.' } });
    }));
    await m.until(() => (document.querySelector('[data-edit-instructions]') as HTMLTextAreaElement | null)?.value === 'The agent\'s instructions.', 'the draft');
    // Edited further, the draft still names the template it was proposed against.
    await m.type(document.querySelector('[data-edit-instructions]'), 'The agent\'s instructions, edited.');
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => patches.length === 1, 'the save');
    assert.equal(patches[0]!.expectedCreatedAt, 1);
    await m.until(() => !!document.querySelector('[data-template-conflict]'), 'the conflict');
  } finally {
    await m.unmount();
  }

  // A save of the person's own names no record.
  const plain = await mount({
    respond: ({ url, method, body }) => {
      if (url !== '/api/ui/kanban/steps/security' || method !== 'PATCH') return undefined;
      patches.push(body as Record<string, unknown>);
      return Response.json({ template: { ...SECURITY, version: 4, instructions: 'Plain save.' } });
    },
  });
  try {
    await plain.render();
    await plain.until(() => items().includes('security'), 'the library');
    await plain.click(document.querySelector('[data-template-item="security"]'));
    await plain.until(() => !!document.querySelector('[data-edit-instructions]'), 'the fields');
    await plain.type(document.querySelector('[data-edit-instructions]'), 'Plain save.');
    await plain.click(document.querySelector('[data-template-save]'));
    await plain.until(() => patches.length === 2, 'the plain save');
    assert.equal('expectedCreatedAt' in patches[1]!, false);
  } finally {
    await plain.unmount();
  }
});

test('the page opens on the tab its address names, and the tabs switch between pipelines and steps', async () => {
  const m = await mount({ page: true });
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-step-library]'), 'the steps tab');
    assert.equal(document.querySelector('[data-pipelines-tab="steps"]')?.getAttribute('aria-selected'), 'true');
    // Two tabs at the same level, each saying in one line what it holds.
    assert.deepEqual(Array.from(document.querySelectorAll('[role="tab"]')).map((el) => el.textContent), ['Pipelines', 'Steps']);
    assert.match(document.querySelector('[data-pipelines-tab-hint="steps"]')?.textContent ?? '', /step types you build pipelines from/);
    await m.click(document.querySelector('[data-pipelines-tab="pipelines"]'));
    await m.until(() => !document.querySelector('[data-step-library]'), 'the pipelines tab');
    assert.match(document.querySelector('[data-pipelines-tab-hint="pipelines"]')?.textContent ?? '', /chains of steps a job follows/);
    assert.equal(window.location.search, '');
    await m.click(document.querySelector('[data-pipelines-tab="steps"]'));
    assert.equal(window.location.search, '?tab=steps');
  } finally {
    await m.unmount();
  }
});

test('the canvas "+" lists the templates by icon and creates a new step type: Cancel comes back unchanged, Save inserts it there', async () => {
  const line = {
    id: 'mine', name: 'Mine', version: 1, builtin: false, owner_user_id: 'u1', created_at: 1, updated_at: 1,
    steps: [
      { id: 'code', kind: 'code', role: 'code', instructions: '', output: {}, proof: [], on: { pass: 'review' }, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon' },
      { id: 'review', kind: 'review', role: 'review', instructions: '', output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }], on: { fail: 'code' }, maxIterations: 3, terminal: true, scope: 'part', createdBy: 'daemon' },
    ],
  };
  let created: Record<string, unknown> | null = null;
  const m = await mount({
    page: true,
    url: 'http://localhost/kanban/pipelines',
    respond: ({ url, method, body }) => {
      if (url === '/api/ui/kanban/pipelines' && method === 'GET') return Response.json({ pipelines: [line] });
      if (url === '/api/ui/kanban/steps' && method === 'POST') {
        created = body as Record<string, unknown>;
        return Response.json({ template: { ...created, id: 'writer', version: 1, builtin: false, capabilities: ['none'], owner_user_id: 'u1', created_at: 5, updated_at: 5 } },
          { status: 201 });
      }
      return undefined;
    },
  });
  const plus = () => document.querySelector('[data-insert-after="code"]');
  const stack = () => Array.from(document.querySelectorAll('[data-part-stack] [data-step-card]')).map((el) => el.getAttribute('data-step-card'));
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-pipeline-item="mine"]'), 'the pipelines');
    await m.click(document.querySelector('[data-pipeline-item="mine"]'));
    await m.until(() => !!plus(), 'the "+" after the code step');
    await m.click(plus());
    await m.until(() => !!document.querySelector('[data-insert-new-type]'), 'the menu');
    // Each template by its icon and name; the menu ends with "Create a new step type…".
    assert.ok(document.querySelector('[data-insert-kind="review"] svg'));
    assert.match(document.querySelector('[data-insert-new-type]')!.textContent ?? '', /Create a new step type…/);

    // Cancel: back to the pipeline, unchanged.
    await m.click(document.querySelector('[data-insert-new-type]'));
    await m.until(() => editorOf()?.getAttribute('data-template-editor') === ':new', 'a fresh draft in the Steps tab');
    assert.ok(document.querySelector('[data-template-new-type]'), 'says where saving puts it');
    await m.click(document.querySelector('[data-template-cancel-new-type]'));
    await m.until(() => !document.querySelector('[data-step-library]') && stack().length === 2, 'the pipeline again');
    assert.deepEqual(stack(), ['code', 'review']);
    assert.ok(!document.querySelector('[data-unsaved-dot]'));

    // Save: back to the pipeline with the new step at that "+".
    await m.click(plus());
    await m.until(() => !!document.querySelector('[data-insert-new-type]'), 'the menu again');
    await m.click(document.querySelector('[data-insert-new-type]'));
    await m.until(() => !!document.querySelector('[data-template-name]'), 'the draft again');
    await m.type(document.querySelector('[data-template-name]'), 'Write the article');
    await m.type(document.querySelector('[data-edit-agent-type]'), 'research');
    await m.click(document.querySelector('[data-template-save]'));
    await m.until(() => created !== null, 'the template created');
    assert.deepEqual([created!.agentType, created!.repository, created!.kind], ['research', 'none', undefined]);
    await m.until(() => stack().length === 3, 'the step inserted');
    assert.deepEqual(stack(), ['code', 'writer', 'review']);
    assert.equal(document.querySelector('[data-step-card="writer"]')?.getAttribute('data-step-kind'), 'chore');
    assert.ok(document.querySelector('[data-pipeline-item="mine"] [data-unsaved-dot]'), 'in the pipeline\'s draft, to save');
    assert.equal(document.querySelector('[data-pipeline-inspector]')?.getAttribute('data-pipeline-inspector'), 'writer', 'selected');
  } finally {
    await m.unmount();
  }
});

test('a step template not yet saved asks before the pipelines tab drops it; cancelling keeps the tab and the draft', async () => {
  const m = await mount({ page: true });
  const { answerConfirmsForTests } = await import('@/components/confirm-dialog/confirm-dialog-context');
  const asked: string[] = [];
  let answer = false;
  answerConfirmsForTests((request) => { asked.push(request.title); return answer; });
  const pipelinesTab = () => document.querySelector('[data-pipelines-tab="pipelines"]');
  const settle = () => m.until(() => true, 'the dialog answered');
  try {
    await m.render();
    await m.until(() => !!document.querySelector('[data-template-create]'), 'the library');

    // Clean: the tab switches at once, nothing asked.
    await m.click(pipelinesTab());
    await m.until(() => !document.querySelector('[data-step-library]'), 'the pipelines tab');
    assert.deepEqual(asked, []);
    await m.click(document.querySelector('[data-pipelines-tab="steps"]'));
    await m.until(() => !!document.querySelector('[data-template-create]'), 'the library again');

    // A draft: the tab asks; cancelled, the steps tab and the draft stay.
    await m.click(document.querySelector('[data-template-create]'));
    await m.until(() => !!document.querySelector('[data-template-name]'), 'the new template');
    await m.type(document.querySelector('[data-template-name]'), 'Legal sign-off');
    await m.click(pipelinesTab());
    await settle();
    assert.deepEqual(asked, ['Leave with unsaved changes?'], 'the confirmation a link out asks');
    assert.ok(document.querySelector('[data-step-library]'), 'still on the steps tab');
    assert.equal(window.location.search, '?tab=steps');
    assert.equal(document.querySelector<HTMLInputElement>('[data-template-name]')?.value, 'Legal sign-off');

    // Confirmed: the pipelines tab opens and the draft is gone.
    answer = true;
    await m.click(pipelinesTab());
    await m.until(() => !document.querySelector('[data-step-library]'), 'the pipelines tab after the confirmation');
    assert.equal(asked.length, 2);
    assert.equal(window.location.search, '');
    await m.click(document.querySelector('[data-pipelines-tab="steps"]'));
    await m.until(() => !!document.querySelector('[data-template-create]'), 'the library once more');
    assert.ok(!document.querySelector('[data-template-item=":new"]'));
    assert.notEqual(editorOf()?.getAttribute('data-template-editor'), ':new', 'the draft was dropped');
  } finally {
    answerConfirmsForTests(null);
    await m.unmount();
  }
});
