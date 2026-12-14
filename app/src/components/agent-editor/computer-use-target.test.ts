/**
 * The "Control" choice of the agent's computer-use card: this computer or a host that shares its screen, with
 * its online state, and the prerequisites card of the chosen one (no button acts on another computer).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseComputerHosts, type ComputerHost } from '@/lib/computer-use';

async function withDom<T>(run: (ctx: { React: typeof import('react'); root: import('react-dom/client').Root; doc: Document }) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'DocumentFragment', 'ShadowRoot', 'Element', 'SVGElement', 'MutationObserver', 'HTMLInputElement', 'CustomEvent', 'FocusEvent']) {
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
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc); else delete (globalThis as Record<string, unknown>)[key];
    }
  }
}


const statusOf = (over: Record<string, unknown> = {}) => ({ available: true, platform: 'darwin', checks: { desktop: 'ok', accessibility: 'missing', screen: 'ok' }, stopped: false, ...over });

test('parseComputerHosts reads the status of an online host and nothing of an offline one', () => {
  const hosts = parseComputerHosts({ hosts: [
    { id: 'd1', name: 'Mac', platform: 'darwin', online: true, status: statusOf({ stopped: true }), lastSeen: 1 },
    { id: 'd2', name: 'NAS', platform: 'linux', online: false, status: statusOf(), lastSeen: 1 },
    { id: 3, name: 'bad' }, 'junk',
  ] });
  assert.deepEqual(hosts.map((h) => [h.id, h.online, h.stopped, h.setup?.checks.accessibility ?? null]), [['d1', true, true, 'missing'], ['d2', false, false, null]]);
  assert.deepEqual(parseComputerHosts(null), []);
  assert.deepEqual(parseComputerHosts({ hosts: 'x' }), []);
});

const hosts = (): ComputerHost[] => parseComputerHosts({ hosts: [
  { id: 'd1', name: 'Mac', platform: 'darwin', online: true, status: statusOf(), lastSeen: 1 },
  { id: 'd2', name: 'NAS', platform: 'linux', online: false, status: null, lastSeen: 1 },
] });

async function mount(machine: string, list: ComputerHost[] | null) {
  const { ComputerUseTarget } = await import('./computer-use-target');
  return { ComputerUseTarget, machine, load: async () => list };
}

test('this computer: the local setup card, no host card', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('', hosts());
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: '', onChange: () => {}, load })); });
    assert.match(doc.querySelector('[data-computer-use-target]')!.textContent ?? '', /This computer/);
    assert.match(doc.body.textContent ?? '', /Setup on this computer/);
    assert.ok(!doc.querySelector('[data-computer-target-offline]'));
  });
});

test('a connected host: its own prerequisites, and no Allow or Restart button', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('d1', hosts());
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: 'd1', onChange: () => {}, load })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const text = doc.body.textContent ?? '';
    assert.match(text, /Mac · online/);
    assert.match(text, /Setup on Mac/);
    assert.ok(doc.querySelectorAll('[data-computer-check-state]').length > 0);
    assert.ok(!doc.querySelector('[data-computer-use-allow]'));
    assert.ok(!doc.querySelector('[data-computer-use-restart]'));
    assert.ok(!doc.querySelector('[data-computer-target-offline]'));
  });
});

test('an offline host, or one never announced, says to open Timon on it', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('d2', hosts());
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: 'd2', onChange: () => {}, load })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.match(doc.querySelector('[data-computer-target-offline]')!.textContent ?? '', /The computer NAS is not connected: open Timon on it and turn on sharing with this machine\./);
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: 'ghost', onChange: () => {}, load })); });
    assert.match(doc.querySelector('[data-computer-target-offline]')!.textContent ?? '', /has not announced itself/);
  });
});

const down = async () => ({ reachable: false, platform: '', available: false, checks: { desktop: 'missing' as const }, needsRestart: false });
const up = async () => ({ reachable: true, platform: 'darwin', available: true, checks: { desktop: 'ok' as const }, needsRestart: false });

test('no desktop on this machine: the notice names it and suggests the sharing computer in one click', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('', hosts());
    const picked: string[] = [];
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: '', onChange: (next: string) => picked.push(next), load, loadSetup: down, loadThisMachine: async () => 'vps-1' })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const notice = doc.querySelector('[data-computer-target-noscreen]')!;
    assert.match(notice.textContent ?? '', /This machine \(vps-1\) has no Timon screen/);
    assert.match(notice.textContent ?? '', /turn on sharing with vps-1/);
    const button = doc.querySelector('[data-computer-target-suggest]') as HTMLButtonElement;
    assert.match(button.textContent ?? '', /Control Mac/);
    await React.act(async () => { button.click(); });
    assert.deepEqual(picked, ['d1']);
  });
});

test('no desktop and nobody shares: the notice, without a suggestion', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('', []);
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: '', onChange: () => {}, load, loadSetup: down, loadThisMachine: async () => 'vps-1' })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.ok(doc.querySelector('[data-computer-target-noscreen]'));
    assert.ok(!doc.querySelector('[data-computer-target-suggest]'));
  });
});

test('a desktop on this machine, or another target: no notice', async () => {
  await withDom(async ({ React, root, doc }) => {
    const { ComputerUseTarget, load } = await mount('', hosts());
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: '', onChange: () => {}, load, loadSetup: up, loadThisMachine: async () => 'mac' })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.ok(!doc.querySelector('[data-computer-target-noscreen]'));
    await React.act(async () => { root.render(React.createElement(ComputerUseTarget, { machine: 'd1', onChange: () => {}, load, loadSetup: down, loadThisMachine: async () => 'vps-1' })); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.ok(!doc.querySelector('[data-computer-target-noscreen]'));
  });
});
