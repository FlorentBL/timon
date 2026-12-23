import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import test from 'node:test';

/**
 * A plugin consent card opens `/secrets?grant=<NAME>&plugin=<id>` (TODO #597).
 *
 * Mounts the real `SecretsClient` under the App Router contexts (same harness
 * as `missions-deep-link.test.ts`) and checks what the operator can actually
 * do there: the dialog names the effect and grants nothing until confirmed,
 * the grant it sends is `plugin:<id>` on the row shared with everyone, and a
 * plugin already granted gets no button. The daemon's refusal of a
 * non-superadmin is covered by `routes-auth.test.ts`.
 */
test('the consent card opens a dialog that grants the plugin by name, once confirmed', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/secrets', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'HTMLSelectElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);

  const shared = {
    id: 'sec-global', name: 'GH_TOKEN', mode: 'inject', configured: true, updated_at: 1,
    grants: [{ scope_kind: 'everyone', scope_ref: null }],
  };
  const projectRow = {
    id: 'sec-project', name: 'GH_TOKEN', mode: 'inject', configured: true, updated_at: 1,
    grants: [{ scope_kind: 'project', scope_ref: 'alpha' }],
  };
  const brokered = {
    id: 'sec-broker', name: 'API_KEY', mode: 'broker', configured: true, updated_at: 1,
    broker_spec: JSON.stringify({ type: 'http', hosts: ['api.example.com'], inject: { kind: 'header', name: 'Authorization', template: 'Bearer {{value}}' } }),
    grants: [{ scope_kind: 'plugin', scope_ref: 'acme' }],
  };
  const posts: { url: string; body: unknown }[] = [];
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ ...shared, grants: [...shared.grants, { scope_kind: 'plugin', scope_ref: 'acme' }] });
    }
    if (url.startsWith('/api/ui/secrets')) return Response.json({ secrets: [projectRow, shared, brokered] });
    if (url === '/api/ui/plugins') {
      return Response.json({ plugins: [
        { id: 'acme', label: 'Acme connector', source: 'third-party' },
        { id: '@timon/kanban', label: 'Kanban', source: 'bundled' },
      ] });
    }
    if (url === '/api/ui/projects') return Response.json({ projects: [{ slug: 'alpha' }] });
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'alpha.coder' }] });
    // A provider still waiting for its key is in the installed list only; an account instance in the catalogue only.
    if (url === '/api/ui/backends/manage') return Response.json({ backends: [{ id: 'opencode', label: 'OpenCode' }, { id: 'claude', label: 'Claude' }] });
    if (url === '/api/ui/backends/catalog') return Response.json({ backends: [{ id: 'claude', label: 'Claude' }, { id: 'claude@krz', label: 'Claude', instanceOf: 'claude' }] });
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { SecretsClient } = await import('../plugins-client/secrets-vault/secrets-page');

  const replaced: string[] = [];
  const pushed: string[] = [];
  const router = { back() {}, forward() {}, refresh() {}, prefetch() {}, push(href: string) { pushed.push(href); }, replace(href: string) { replaced.push(href); } };
  const root = createRoot(document.getElementById('root')!);
  const render = (search: string, props: { compact?: boolean } = {}) => React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/secrets' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) as never },
            React.createElement(SecretsClient as React.FC<{ compact?: boolean }>, props)))),
    );
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const marked = (name: string) => document.querySelector(`[data-plugin-grant="${name}"]`);
  const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
  const click = (el: Element) => React.act(async () => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  });

  try {
    await render('grant=GH_TOKEN&plugin=acme');
    await until(() => marked('effect') !== null, 'the dialog to name the effect of the grant');
    assert.match(dialogText(), /Plugin Acme connector/, 'the plugin is named "Plugin <name>"');
    assert.doesNotMatch(dialogText(), /agent:plugin|plugin:acme/, 'its address is not shown');
    assert.match(dialogText(), /GH_TOKEN/);
    assert.equal(posts.length, 0, 'opening the card grants nothing');

    await click(marked('confirm')!);
    await until(() => posts.length === 1 && replaced.includes('/secrets'), 'the grant to be sent and the URL cleared');
    assert.deepEqual(posts[0], {
      url: '/api/ui/secrets/sec-global/grants',
      body: { scope: 'plugin:acme' },
    }, 'the row shared with everyone is the one granted, to the plugin by name');

    // Already granted: said so, no button to grant twice.
    await render('grant=API_KEY&plugin=acme');
    await until(() => marked('already') !== null, 'the dialog to say the plugin already has it');
    assert.equal(marked('confirm'), null);

    // A name the vault does not hold: nothing to confirm.
    await render('grant=NOPE_TOKEN&plugin=acme');
    await until(() => marked('missing') !== null, 'the dialog to say there is no such secret');
    assert.equal(marked('confirm'), null);

    // A malformed request opens no dialog at all.
    await render('grant=lower&plugin=acme');
    await until(() => document.querySelector('[role="dialog"]') === null, 'no dialog for a malformed request');
    assert.equal(posts.length, 1, 'nothing else was granted');

    // The vault: one item per value, each saying who can use it in words.
    await render('');
    await until(() => document.body.textContent?.includes('API_KEY') === true, 'the list to show');
    const text = () => document.body.textContent ?? '';
    const items = () => Array.from(document.querySelectorAll('[data-secret-item]'));
    assert.equal(items().length, 3, 'one item per value: GH_TOKEN twice, API_KEY once');
    assert.match(text(), /All agents · except alpha/);
    assert.match(text(), /Project alpha/);
    assert.match(text(), /Plugin acme · without seeing the value/);
    assert.doesNotMatch(text(), /separate value|General value|Timon only/, 'the stored model never shows as such');

    // A new secret is created with no recipient, then its sheet opens.
    const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    await click(button('New')!);
    await until(() => document.querySelectorAll('[role="dialog"] input').length >= 2, 'the dialog to open');
    const fill = (el: Element, value: string) => React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const inputs = document.querySelectorAll('[role="dialog"] input');
    await fill(inputs[0]!, 'OPENCODE_KEY');
    await fill(inputs[1]!, 'sk-test');
    const before = posts.length;
    await click(button('Create')!);
    await until(() => posts.length === before + 1, 'the secret to be sent');
    assert.equal(posts.at(-1)?.url, '/api/ui/secrets');
    assert.deepEqual(posts.at(-1)?.body, { name: 'OPENCODE_KEY', mode: 'inject', note: null, grants: [], value: 'sk-test' });
    await until(() => pushed.includes('/secrets?secret=OPENCODE_KEY'), 'the sheet of the new secret to open');

    // The sheet of the shared value: the value, who can use it, and the rest under "Advanced".
    await render('secret=GH_TOKEN');
    await until(() => document.querySelector('[data-secret-advanced]') !== null, 'the sheet to open');
    const panel = () => document.querySelector('[data-secret-panel]')?.textContent ?? '';
    assert.match(panel(), /Who can use it/);
    assert.match(panel(), /All agents · except alpha/);
    assert.match(panel(), /Change access/);
    await click(button('+ Another value for a project, an agent or a plugin')!);
    await until(() => dialogText().includes('A separate value'), 'the own-value dialog to open');

    // In Settings the sheet takes the list's place inside the dialog: the page behind never moves.
    await React.act(async () => { root.render(null); });
    const [pushes, replaces] = [pushed.length, replaced.length];
    await render('settings=secrets&secret=API_KEY&grant=GH_TOKEN&plugin=acme', { compact: true });
    await until(() => items().length === 3, 'the list to show in Settings');
    assert.ok(!document.querySelector('[data-secret-advanced]'), 'the address of the page behind opens nothing here');
    assert.ok(!marked('effect'), 'nor does its consent card');
    await click(items().find((i) => i.textContent?.includes('API_KEY'))!);
    await until(() => document.querySelector('[data-secret-advanced]') !== null, 'the sheet to open in place');
    assert.match(panel(), /API_KEY/);
    const goBack = document.querySelector('[data-secret-back]')!;
    assert.equal(goBack.textContent, 'All secrets', 'the way back names the list');
    await click(goBack);
    await until(() => document.querySelector('[data-secret-advanced]') === null, 'the list to come back');
    assert.deepEqual([pushed.length, replaced.length], [pushes, replaces], 'opening and closing a sheet never navigates');

    // The full page is in no menu: Settings opens it on request, on the same secret from a sheet.
    await click(document.querySelector('[data-secrets-expand]')!);
    assert.equal(pushed.at(-1), '/secrets');
    await click(items().find((i) => i.textContent?.includes('API_KEY'))!);
    await until(() => document.querySelector('[data-secret-panel] [data-secrets-expand]') !== null, 'the sheet to offer the full page');
    await click(document.querySelector('[data-secret-panel] [data-secrets-expand]')!);
    assert.equal(pushed.at(-1), '/secrets?id=sec-broker');
  } finally {
    await React.act(async () => { root.unmount(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
