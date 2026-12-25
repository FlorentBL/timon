import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { actionText, moduleName, readinessFrom, reasonText } from './machine-readiness';

test('what works: the settings group reads the daemon route and shows the three groups', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('document', dom.window.document);
  install('navigator', dom.window.navigator);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const asked: string[] = [];
  install('fetch', async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ readiness: [
      { id: '@timon/missions', state: 'ok', reasons: [] },
      { id: '@timon/kanban', state: 'limited', reasons: [{ code: 'reduced-git', text: 'x', action: { code: 'run', text: 'brew install git', command: 'brew install git' } }] },
      { id: '@timon/orchestrator-self', state: 'off', reasons: [{ code: 'missing-systemd', text: 'x', action: { code: 'nothing', text: 'x', command: null } }] },
    ] }), { status: 200 });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { MachineReadiness } = await import('../components/settings/machine-readiness');
  const root = createRoot(document.getElementById('root')!);
  try {
    await React.act(async () => { root.render(React.createElement(MachineReadiness)); });
    assert.deepEqual(asked, ['/api/ui/doctor']);
    assert.deepEqual(Array.from(document.querySelectorAll('h4'), (h) => h.textContent), ['Works', 'Works with limits', 'Not available']);
    const text = document.body.textContent ?? '';
    for (const part of ['Missions', 'brew install git', 'Nothing to do on this machine.']) assert.ok(text.includes(part), part);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('what works: an older daemon gives no list, a newer module or reason keeps the daemon\'s words', () => {
  assert.equal(readinessFrom({ ok: true }), null);
  assert.equal(readinessFrom(null), null);
  assert.equal(moduleName('@timon/git'), 'Git');
  assert.equal(moduleName('@timon/unknown'), '@timon/unknown');
  assert.equal(reasonText({ code: 'depends', text: 'x', params: { module: '@timon/git' }, action: null }), 'It needs Git, which is not available.');
  assert.equal(reasonText({ code: 'blocker', text: 'a diagnostic nobody knows', action: null }), 'a diagnostic nobody knows');
  assert.equal(
    reasonText({ code: 'isolation-unfenced', text: 'x', params: { detail: 'no Landlock' }, action: null }),
    'Missions are not isolated and can read Timon’s private files: no Landlock',
  );
  // Every code the daemon writes a literal for has its words here, in both languages.
  const source = readFileSync(new URL('../../../orchestrator/src/readiness.ts', import.meta.url), 'utf8');
  const codes = [...source.matchAll(/(?:code: |say\(|sentence\()'([a-z-]+)'|'(isolation-[a-z]+)'/g)].map((m) => m[1] ?? m[2]!);
  const mapped = readFileSync(new URL('./machine-readiness.ts', import.meta.url), 'utf8');
  const unmapped = codes.filter((code) => !['run', 'as-given', 'blocker'].includes(code) && !new RegExp(`(^|[\\s{])'?${code}'?:`, 'm').test(mapped));
  assert.deepEqual(unmapped, []);
  assert.ok(codes.length > 20, 'the daemon codes are read');
  const keys = (tag: string) => {
    const file = JSON.parse(readFileSync(new URL(`../locales/${tag}/machineReadiness.json`, import.meta.url), 'utf8')).machineReadiness;
    return [...Object.keys(file.reason), ...Object.keys(file.action)];
  };
  assert.deepEqual(keys('fr'), keys('en'));
  for (const [, key] of mapped.matchAll(/^\s+'?[a-z-]+'?: '([a-zA-Z]+)',$/gm)) {
    // Module names have their own section.
    if (!/^(missions|kanban|git|kanbanCode|resourcesGuard|grepai|dockerSupervision|terminalNative|terminalWeb|browser|orchestratorSelf)$/.test(key!)) {
      assert.ok(keys('en').includes(key!), key);
    }
  }
  assert.equal(actionText({ code: 'install-manually', text: 'x', params: { name: 'git' }, command: null }), "Install git with your system's tools.");
  assert.equal(actionText({ code: 'as-given', text: 'open the Timon app', command: null }), 'open the Timon app');
});
