/**
 * Sharing this computer with a machine (Settings → Machines): the switch, the agents and their applications
 * with a mode each, and the request card of an agent the policy refused (Allow / Refuse).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseConsentRequests, parseSharingPolicy, withAgentAllApps, withAgentApps, withoutAgent, type SharingPolicy } from '@/lib/machines/computer-sharing';

async function withDom<T>(run: (ctx: { React: typeof import('react'); root: import('react-dom/client').Root; doc: Document }) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'DocumentFragment', 'ShadowRoot', 'Element', 'SVGElement', 'MutationObserver', 'HTMLInputElement', 'CustomEvent', 'FocusEvent', 'NodeFilter', 'PointerEvent', 'HTMLButtonElement']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('self', dom.window);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    return await run({ React, root, doc: dom.window.document });
  } finally {
    await React.act(async () => root.unmount());
    // Radix's focus scope dispatches its unmount event on a timer: it must still find jsdom's globals.
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc); else delete (globalThis as Record<string, unknown>)[key];
    }
  }
}



test('parseSharingPolicy reads the daemon answer and shares nothing on anything else', () => {
  assert.deepEqual(parseSharingPolicy({ policy: { share: true, agents: [{ agent: 'bot', apps: [{ app: 'Notes', mode: 'background' }, 'Mail'] }, { agent: '' }, 3] } }),
    { share: true, agents: [{ agent: 'bot', apps: [{ app: 'Notes', mode: 'background' }, { app: 'Mail', mode: 'foreground' }] }] });
  assert.deepEqual(parseSharingPolicy(null), { share: false, agents: [] });
  assert.deepEqual(parseSharingPolicy({ policy: { share: 'yes' } }), { share: false, agents: [] });
  assert.deepEqual(parseConsentRequests({ requests: [{ id: 'r1', agent: 'bot', apps: [{ app: 'Notes', mode: 'foreground' }], at: 5 }, { id: 2 }] }),
    [{ id: 'r1', agent: 'bot', apps: [{ app: 'Notes', mode: 'foreground' }], at: 5 }]);
});

test('withAgentApps adds or replaces one agent, withoutAgent drops it, the rest is untouched', () => {
  const base: SharingPolicy = { share: true, agents: [{ agent: 'a', apps: [] }] };
  assert.deepEqual(withAgentApps(base, 'b', []).agents.map((e) => e.agent), ['a', 'b']);
  assert.deepEqual(withAgentApps(base, 'a', [{ app: 'Notes', mode: 'background' }]).agents, [{ agent: 'a', apps: [{ app: 'Notes', mode: 'background' }] }]);
  assert.deepEqual(withoutAgent(base, 'a'), { share: true, agents: [] });
});

test('"All applications" is read from the daemon, defaults when the exclusions are absent, and survives an application edit', () => {
  const read = parseSharingPolicy({ policy: { share: true, agents: [
    { agent: 'a', apps: [], allApps: true, excludedApps: ['Vault', ' vault ', ''] },
    { agent: 'b', apps: [], allApps: true },
    { agent: 'c', apps: [], allApps: 'yes', excludedApps: ['x'] },
  ] } });
  assert.deepEqual(read.agents[0], { agent: 'a', apps: [], allApps: true, excludedApps: ['Vault'] });
  assert.ok(read.agents[1]!.excludedApps!.includes('Terminal'));
  assert.deepEqual(read.agents[2], { agent: 'c', apps: [] });
  assert.equal(withAgentApps(read, 'a', [{ app: 'Notes', mode: 'background' }]).agents[0]!.allApps, true);
  const off = withAgentAllApps(read, 'a', { on: false });
  assert.deepEqual(off.agents[0], { agent: 'a', apps: [] });
  assert.deepEqual(withAgentAllApps(off, 'a', { on: true, excluded: ['Mail'] }).agents[0], { agent: 'a', apps: [], allApps: true, excludedApps: ['Mail'] });
});

const policy: SharingPolicy = { share: true, agents: [{ agent: 'bot', apps: [{ app: 'Notes', mode: 'foreground' }] }] };

async function mount(React: typeof import('react'), root: import('react-dom/client').Root, props: Record<string, unknown>) {
  const { ComputerSharingView } = await import('./computer-sharing');
  await React.act(async () => {
    root.render(React.createElement(ComputerSharingView, {
      machineName: 'VPS', policy, requests: [], busy: false, onShare: () => {}, onPolicy: () => {}, onAnswer: () => {}, ...props,
    } as Parameters<typeof ComputerSharingView>[0]));
  });
}

test('the switch is named after the machine and reports the new state', async () => {
  await withDom(async ({ React, root, doc }) => {
    const shared: boolean[] = [];
    await mount(React, root, { policy: { share: false, agents: [] }, onShare: (v: boolean) => shared.push(v) });
    assert.match(doc.body.textContent ?? '', /Share the computer use of this computer with VPS/);
    assert.ok(!doc.querySelector('[data-computer-sharing-agent]'), 'no agent list while sharing is off and nobody is listed');
    await React.act(async () => { (doc.querySelector('[data-computer-sharing-switch]') as HTMLElement).click(); });
    assert.deepEqual(shared, [true]);
  });
});

test('agents and their applications are listed, a mode is changed, an agent is added', async () => {
  await withDom(async ({ React, root, doc }) => {
    const saved: SharingPolicy[] = [];
    await mount(React, root, { onPolicy: (next: SharingPolicy) => saved.push(next) });
    assert.equal(doc.querySelectorAll('[data-computer-sharing-agent]').length, 1);
    assert.match(doc.querySelector('[data-computer-sharing-app]')!.textContent ?? '', /Notes/);
    const select = doc.querySelector('[data-computer-sharing-app] select') as HTMLSelectElement;
    const win = doc.defaultView as unknown as { Event: typeof Event; HTMLSelectElement: typeof HTMLSelectElement };
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')!.set!.call(select, 'background');
      select.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.deepEqual(saved.at(-1)!.agents[0]!.apps, [{ app: 'Notes', mode: 'background' }]);
  });
});

test('a request card names the agent, the machine and the application; Allow and Refuse answer it', async () => {
  await withDom(async ({ React, root, doc }) => {
    const answers: string[] = [];
    await mount(React, root, {
      requests: [{ id: 'r1', agent: 'intruder', apps: [{ app: 'Safari', mode: 'background' }], at: 1 }],
      onAnswer: (request: { id: string }, decision: string) => answers.push(`${request.id}:${decision}`),
    });
    assert.match(doc.querySelector('[data-computer-request]')!.textContent ?? '', /intruder on VPS asks to control Safari \(background\)/);
    await React.act(async () => { (doc.querySelector('[data-computer-request-allow]') as HTMLElement).click(); });
    await React.act(async () => { (doc.querySelector('[data-computer-request-refuse]') as HTMLElement).click(); });
    assert.deepEqual(answers, ['r1:allow', 'r1:refuse']);
  });
});

test('an "All applications" request says so on the card, and a confirmed agent keeps it through an edit', async () => {
  await withDom(async ({ React, root, doc }) => {
    await mount(React, root, { requests: [{ id: 'r2', agent: 'bot', apps: [], allApps: true, at: 1 }] });
    assert.match(doc.querySelector('[data-computer-request]')!.textContent ?? '', /bot on VPS asks to control all applications/);
    assert.ok(doc.querySelector('[data-computer-request-allow]'));
  });
  const raw = { policy: { share: true, agents: [{ agent: 'bot', apps: [], allApps: true }] } };
  const parsed = parseSharingPolicy(raw);
  assert.equal(parsed.agents[0]!.allApps, true);
  assert.equal(withAgentApps(parsed, 'bot', [{ app: 'Notes', mode: 'foreground' }]).agents[0]!.allApps, true);
  assert.equal(parseConsentRequests({ requests: [{ id: 'r', agent: 'bot', allApps: true }] })[0]!.allApps, true);
});

test('each agent has an "All applications" switch with a short warning and its exclusions, edited in a dialog', async () => {
  await withDom(async ({ React, root, doc }) => {
    const saved: SharingPolicy[] = [];
    await mount(React, root, { onPolicy: (next: SharingPolicy) => saved.push(next) });
    assert.equal(doc.querySelector('[data-computer-sharing-all-apps]')?.getAttribute('data-computer-sharing-all-apps'), 'off');
    assert.ok(!doc.querySelector('[data-computer-sharing-excluded-edit]'));
    await React.act(async () => { (doc.querySelector('[data-computer-sharing-all-apps-switch]') as HTMLElement).click(); });
    const on = saved.at(-1)!.agents[0]!;
    assert.equal(on.allApps, true);
    assert.ok(on.excludedApps!.includes('Terminal'));
    assert.deepEqual(on.apps, [{ app: 'Notes', mode: 'foreground' }]);

    const wide: SharingPolicy = { share: true, agents: [{ agent: 'bot', apps: [], allApps: true, excludedApps: ['Vault'] }] };
    await mount(React, root, { policy: wide, onPolicy: (next: SharingPolicy) => saved.push(next) });
    assert.equal(doc.querySelector('[data-computer-sharing-all-apps]')?.getAttribute('data-computer-sharing-all-apps'), 'on');
    assert.match(doc.querySelector('[data-computer-sharing-all-apps]')!.textContent ?? '', /trust/);
    assert.match(doc.querySelector('[data-computer-sharing-excluded-count]')!.textContent ?? '', /1/);
    await React.act(async () => { (doc.querySelector('[data-computer-sharing-excluded-edit]') as HTMLElement).click(); });
    assert.ok(doc.querySelector('[data-computer-use-excluded-dialog]'), 'the exclusions open in a dialog');
  });
});
