/**
 * The three surfaces of a plugin acting for an account: the request a card
 * opens (Allow and Refuse for its holder), the account's own list with its
 * revocation, and the plugin's rights, where a superadmin sees every account's
 * links and can end them all.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AccountLink } from '@/lib/plugin-account-links';

const ME = 'root-id';
const LINKS = '/api/ui/plugins/-/account-links';
const base: AccountLink = {
  id: '39a3c2a8-a550-43cb-bede-3de654aeaaf7', pluginId: 'relay-fixture', userId: ME, subject: 'desk-2 / ada',
  actions: ['questions.resolve', 'missions.kill'], status: 'pending', days: 7, reason: 'Stop from the other desk',
  requestedBy: ME, requestedAt: 10, acceptedBy: null, acceptedAt: null, expiresAt: Date.UTC(2026, 11, 20), revokedAt: null,
  reasonCode: null, remote: { machine: 'desk-2' }, limits: { spawnsPerHour: 20, sendsPerHour: 60, runningMissions: 3 },
};
const active: AccountLink = {
  ...base, id: '12fe6195-e9bc-4fa2-9073-6eb011a36ea6', subject: 'laptop', status: 'active', acceptedBy: ME, acceptedAt: 20,
  reason: null, remote: null, actions: ['missions.spawn'],
};
const bobs: AccountLink = { ...active, id: '6b1c4a51-1f0e-4f43-9d3b-2f1a7a0c9e11', userId: 'bob-id' };
const adas: AccountLink = { ...base, id: '0c9f5e2d-7a3b-4c1e-8f6d-5b4a3c2d1e0f', userId: 'ada-id' };

type Call = { url: string; method: string };

async function browser(context: TestContext, routes: (url: string, init?: RequestInit) => Response | undefined) {
  // Registered first so it runs first: React unmounts while the globals below still stand.
  let teardown: (() => Promise<void>) | null = null;
  context.after(async () => { await teardown?.(); });
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const React = await import('react');
  const window = dom.window as unknown as Record<string, unknown>;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const install = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  install('window', dom.window);
  install('self', dom.window);
  install('React', React);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'getComputedStyle']) {
    install(name, window[name]);
  }
  const calls: Call[] = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: ME, email: 'root@example.test', name: 'Root', is_superadmin: true } });
    if (url === '/api/ui/plugins') return Response.json({ plugins: [{ id: 'relay-fixture', label: 'Relay fixture', signed: true, source: 'third-party' }] });
    const answer = routes(url, init);
    if (answer) return answer;
    throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root')!);
  const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  teardown = async () => {
    await React.act(async () => {
      root.unmount();
      // Radix restores focus on the next timer after a dialog closes.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    dom.window.close();
  };
  return { React, root, calls, settle };
}

const buttonNamed = (scope: ParentNode, name: string) => Array.from(scope.querySelectorAll('button'))
  .find((button) => button.textContent === name || button.getAttribute('aria-label') === name);
const dialog = (marker: string) => document.querySelector<HTMLElement>(`[role="dialog"][${marker}]`);

test('a request card opens the core\'s dialog, where its holder allows it', async (context) => {
  const { React, root, calls, settle } = await browser(context, (url, init) => {
    if (url === LINKS) return Response.json({ links: [base, active] });
    if (url === `${LINKS}/${base.id}/accept` && init?.method === 'POST') {
      assert.equal(init.body, '{}', 'the holder changes nothing of the request');
      return Response.json({ link: { ...base, status: 'active' } });
    }
    return undefined;
  });
  const { PluginPermissionNotificationAction } = await import('./notification-action');
  await React.act(async () => root.render(React.createElement(PluginPermissionNotificationAction, {
    notification: { type: 'action_required', anchor: `plugin-account-link:${base.id}`, created_at: 1, dismissed_at: null },
  })));
  await React.act(async () => buttonNamed(document, 'Review')!.click());
  await settle();
  const review = dialog('data-account-link-dialog')!;
  assert.equal(review.getAttribute('data-account-link-dialog'), 'request');
  const text = review.textContent!;
  assert.match(text, /A plugin asks to act for you/);
  assert.match(text, /Relay fixture.*relay-fixture.*Signed/);
  assert.match(text, /desk-2 \/ ada.*From another machine: desk-2/);
  assert.match(text, /Answer your missions’ questions.*Stop your missions/);
  assert.match(text, /7 days from your answer/);
  assert.match(text, /20 starts and 60 messages per hour, 3 missions at once/);
  assert.match(text, /Stop from the other desk.*Written by the plugin/);
  assert.ok(review.querySelector('blockquote'), 'the plugin\'s sentence is a quote');
  assert.ok(buttonNamed(review, 'Refuse'));
  await React.act(async () => buttonNamed(review, 'Allow')!.click());
  assert.ok(calls.some(({ url, method }) => url === `${LINKS}/${base.id}/accept` && method === 'POST'));
  await settle();
  assert.equal(dialog('data-account-link-dialog'), null, 'the dialog closes once answered');
});

test('a request to leave messages names every agent it could write to', async (context) => {
  const { React, root, settle } = await browser(context, () => undefined);
  const { AccountLinkDialog } = await import('./account-link-dialog');
  const link: AccountLink = { ...base, remote: null, actions: ['messages.send'], agents: ['acme.billing', 'acme.support'] };
  await React.act(async () => root.render(React.createElement(AccountLinkDialog, { target: { link }, onClose() {} })));
  await settle();
  const review = dialog('data-account-link-dialog')!;
  assert.match(review.textContent!, /It could.*Leave messages for your agents.*Agents.*acme\.billing.*acme\.support/);
  assert.ok(buttonNamed(review, 'Allow'));
});

test('a request that is not the reader\'s, or no longer waiting, offers no answer', async (context) => {
  const { React, root, settle } = await browser(context, (url) => (url === LINKS ? Response.json({ links: [active] }) : undefined));
  const { AccountLinkDialog } = await import('./account-link-dialog');
  await React.act(async () => root.render(React.createElement(AccountLinkDialog, { target: { linkId: base.id }, onClose() {} })));
  await settle();
  const review = dialog('data-account-link-dialog')!;
  assert.match(review.textContent!, /This request is no longer waiting for your answer/);
  assert.equal(buttonNamed(review, 'Allow'), undefined);

  await React.act(async () => root.render(React.createElement(AccountLinkDialog, {
    target: { link: adas, holder: 'Ada' }, onClose() {},
  })));
  await settle();
  const other = dialog('data-account-link-dialog')!;
  assert.match(other.textContent!, /Account.*Ada/);
  assert.equal(buttonNamed(other, 'Allow'), undefined, 'an administrator never answers for someone else');
  assert.ok(buttonNamed(other, 'Withdraw the request'), 'but may withdraw it');
});

test('the account lists the plugins acting for it, and revokes one from its row', async (context) => {
  let links = [active, base];
  const { React, root, calls, settle } = await browser(context, (url, init) => {
    if (url === LINKS) return Response.json({ links });
    if (url === `${LINKS}/${active.id}/revoke` && init?.method === 'POST') {
      links = [base, { ...active, status: 'revoked', revokedAt: 30, reasonCode: 'holder' }];
      return Response.json({ revoked: true, link: links[1] });
    }
    return undefined;
  });
  const { AccountLinksSettings } = await import('./account-links-list');
  await React.act(async () => root.render(React.createElement(AccountLinksSettings)));
  await settle();
  const pane = document.querySelector<HTMLElement>('[data-account-links-settings]')!;
  assert.ok(pane.querySelector('section[aria-label="Authorizations"]'));
  const rows = () => Array.from(pane.querySelectorAll<HTMLElement>('[data-account-link-row]'));
  assert.deepEqual(rows().map((row) => row.dataset.status), ['pending', 'active'], 'the request to answer first');
  assert.match(rows()[0]!.textContent!, /Relay fixture.*desk-2 \/ ada.*Waiting for an answer/);
  assert.ok(buttonNamed(rows()[0]!, 'Review the request of Relay fixture'), 'a request waiting is answered in its dialog');
  assert.match(rows()[1]!.textContent!, /Active until.*Start missions in your name/);

  await React.act(async () => buttonNamed(rows()[1]!, 'Revoke Relay fixture')!.click());
  await settle();
  assert.ok(calls.some(({ url, method }) => url === `${LINKS}/${active.id}/revoke` && method === 'POST'));
  assert.equal(rows()[1]!.dataset.status, 'revoked');
  assert.match(rows()[1]!.textContent!, /Ended on .*revoked by its holder/);
  assert.equal(buttonNamed(rows()[1]!, 'Revoke Relay fixture'), undefined, 'an ended link has no action');
});

test('the plugin\'s rights count its links; the dialog behind lists every account and revokes them all', async (context) => {
  let links = [bobs, adas];
  const revoked: string[] = [];
  const { React, root, settle } = await browser(context, (url, init) => {
    if (url === '/api/ui/plugins/-/rights/relay-fixture') return Response.json({ rights: [] });
    if (url === `${LINKS}?scope=all&plugin=relay-fixture`) return Response.json({ links });
    if (url === '/api/ui/users/directory') return Response.json({ users: [{ id: 'bob-id', name: 'Bob' }, { id: 'ada-id', name: 'Ada' }] });
    const match = /\/account-links\/([^/]+)\/revoke$/.exec(url);
    if (match && init?.method === 'POST') {
      revoked.push(match[1]!);
      links = links.map((link) => (link.id === match[1] ? { ...link, status: 'revoked', revokedAt: 40, reasonCode: 'superadmin' } : link));
      return Response.json({ revoked: true });
    }
    return undefined;
  });
  const { PluginRightsSection } = await import('./rights-section');
  await React.act(async () => root.render(React.createElement(PluginRightsSection, {
    plugin: { id: 'relay-fixture', label: 'Relay fixture', signed: true, source: 'third-party' },
  })));
  await settle();
  const line = document.querySelector<HTMLElement>('[data-account-links-right]')!;
  assert.ok(line, 'shown even when the plugin holds no other right');
  assert.match(line.textContent!, /Acts for accounts.*1 active · 1 waiting/);

  await React.act(async () => buttonNamed(line, 'Show')!.click());
  await settle();
  const sheet = dialog('data-plugin-account-links')!;
  assert.match(sheet.textContent!, /Relay fixture acts for these accounts/);
  const rows = Array.from(sheet.querySelectorAll<HTMLElement>('[data-account-link-row]'));
  assert.deepEqual(rows.map((row) => row.textContent!.match(/^(Bob|Ada)/)?.[0]), ['Ada', 'Bob']);
  assert.ok(buttonNamed(sheet, 'Revoke Bob'));
  assert.ok(buttonNamed(sheet, 'Withdraw the request of Ada'), 'a superadmin withdraws another account\'s request');
  assert.equal(buttonNamed(sheet, 'Review the request of Ada'), undefined, 'but never answers it');

  await React.act(async () => buttonNamed(sheet, 'Revoke all')!.click());
  await settle();
  assert.deepEqual(revoked.sort(), [adas.id, bobs.id].sort());
  assert.match(line.textContent!, /No link in force/);
  assert.equal(buttonNamed(sheet, 'Revoke all'), undefined);
});
