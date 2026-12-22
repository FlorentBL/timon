/**
 * Triggers page (TODO #216, redrawn): routines and triggers in one list,
 * grouped by what starts them with "needs a look" first, the filter, view and
 * sheet kept in the address, the former `?tab=` links still landing, and
 * `/routines` landing on the scheduled ones.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerRow, triggersDom } from './triggers-test-dom';

const routine = {
  id: 'rt-backup', name: 'Nightly backup', agent_name: 'ops', prompt: 'Back up the home', task_type: 'other',
  cron_expr: '30 3 * * *', enabled: 1, project: null, last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1,
};
const triggers = [
  // The routine's own trigger row: listed once, as the routine.
  triggerRow({ id: 'rt-backup', name: 'Nightly backup', source: 'schedule', created_by: 'routine', config: { cron: '30 3 * * *' } }),
  triggerRow({ id: 'tr-hook', name: 'Contact form', slug: 'contact', source: 'webhook', config: { auth: 'generic' }, has_secret: true, url: '/api/triggers/hooks/contact', actions: [{ type: 'todo', text: 'Contact: {email}' }] }),
  triggerRow({ id: 'tr-stripe', name: 'Failed payments', slug: 'stripe', source: 'webhook', config: { auth: 'standard' }, has_secret: true, url: '/api/triggers/hooks/stripe' }),
  triggerRow({ id: 'tr-event', name: 'Blocked task alert', source: 'event', config: { event: 'task_blocked' } }),
  triggerRow({ id: 'tr-plugin', name: 'Bridge messages', source: 'event', config: { event: 'webhook-bridge:message.received@1' }, unavailable: 'event_not_registered' }),
  triggerRow({ id: 'tr-plugin-off', name: 'Bridge, switched off', enabled: false, source: 'event', config: { event: 'webhook-bridge:message.received@1' }, unavailable: 'event_not_registered' }),
];

test('Triggers page: one list, filters, sheet and the old addresses', async (suite) => {
  const page = await triggersDom({
    url: '/triggers?tab=events',
    routines: () => [routine],
    triggers: () => triggers,
    deliveries: (id) => (id === 'tr-stripe' ? [{ id: 1, at: Date.now() - 60_000, status: 'rejected', reason: 'bad signature', delivery_key: null, excerpt: null, result: null }] : []),
  });
  const names = () => Array.from(document.querySelectorAll<HTMLElement>('[data-automation-name]')).map((el) => el.dataset.automationName);
  const groups = () => Array.from(document.querySelectorAll<HTMLElement>('[data-triggers-group]')).map((el) => el.dataset.triggersGroup);
  const filter = (value: string) => document.querySelector(`[data-triggers-filter="${value}"]`);

  try {
    await suite.test('a former ?tab= link lands on its source', async () => {
      await page.renderPage();
      assert.deepEqual(names(), ['Bridge messages', 'Blocked task alert', 'Bridge, switched off']);
      assert.equal(filter('event')?.getAttribute('aria-current'), 'page');
      assert.ok(page.calls.some((call) => call.url === '/api/ui/triggers'), 'every source in one request');
    });

    await suite.test('every automation once, what needs a look first, and the filter in the address', async () => {
      await page.click(filter('all'));
      assert.equal(window.location.search, '', '?tab= gives way to the filter');
      assert.deepEqual(groups(), ['attention', 'schedule', 'webhook', 'event']);
      assert.equal(names().filter((name) => name === 'Nightly backup').length, 1, 'a routine is listed once');
      const attention = document.querySelector('[data-triggers-group="attention"]')!;
      assert.match(attention.textContent ?? '', /Failed payments.*call refused/);
      assert.match(attention.textContent ?? '', /Bridge messages.*cannot fire/);
      assert.doesNotMatch(attention.textContent ?? '', /switched off/, 'a switched-off trigger that cannot fire asks nothing');
      assert.match(page.row('Nightly backup')?.textContent ?? '', /Every day at 3:30/);

      await page.click(filter('webhook'));
      assert.equal(window.location.search, '?filter=webhook');
      assert.deepEqual(names(), ['Failed payments', 'Contact form']);
      await page.click(filter('action:todo'));
      assert.deepEqual(names(), ['Contact form']);
      await page.click(filter('all'));
    });

    await suite.test('the search narrows on the name and the sentence', async () => {
      await page.fill('input[type="search"]', 'backup');
      assert.deepEqual(names(), ['Nightly backup']);
      await page.fill('input[type="search"]', 'nothing like it');
      assert.match(document.body.textContent ?? '', /Nothing matches/);
      await page.fill('input[type="search"]', '');
    });

    await suite.test('a sheet says when, if and then, and keeps its id in the address', async () => {
      await page.open('Contact form');
      assert.equal(new URLSearchParams(window.location.search).get('id'), 'tr-hook');
      const sheet = page.sheet()!;
      assert.match(sheet.querySelector('[data-trigger-url]')?.textContent ?? '', /^http:\/\/localhost\/api\/triggers\/hooks\/contact$/);
      assert.match(sheet.querySelector('[role="note"]')?.textContent ?? '', /listens on this machine only.*tunnel or a reverse proxy/);
      assert.match(sheet.textContent ?? '', /Contact: \{email\}/);

      await page.open('Bridge messages');
      assert.match(sheet.ownerDocument.querySelector('[data-automation-attention="unavailable"]')?.textContent ?? '',
        /switched off or uninstalled\. The trigger starts working again by itself when the plugin is back\./);
      assert.ok(!page.sheet()?.querySelector('[role="note"]'), 'the loopback note belongs to webhooks');
    });

    await suite.test('a link with ?id= opens the sheet, and the agenda view is kept too', async () => {
      await page.renderPage('/triggers?id=rt-backup');
      assert.equal(page.sheet()?.dataset.automationSheet, 'rt-backup');
      await page.click(document.querySelector('[data-triggers-view="agenda"]'));
      assert.equal(new URLSearchParams(window.location.search).get('view'), 'agenda');
      await page.click(page.button(/^All triggers$/));
      assert.match(document.body.textContent ?? '', /Upcoming runs/);
      assert.match(document.body.textContent ?? '', /Nightly backup/);
    });
  } finally {
    await page.close();
  }
});

test('without the triggers module, only the routines are read', async () => {
  const page = await triggersDom({ modules: { routines: true, triggers: false }, routines: () => [routine] });
  try {
    await page.renderPage('/triggers?filter=webhook');
    assert.equal(page.calls.some((call) => call.url.startsWith('/api/ui/triggers')), false);
    await page.click(document.querySelector('[data-triggers-filter="all"]'));
    assert.ok(page.row('Nightly backup'));
  } finally {
    await page.close();
  }
});

test('/routines lands on the scheduled triggers', async () => {
  const page = await triggersDom({});
  try {
    const { RoutinesRedirect } = await import('../plugins-client/triggers/redirect');
    const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
    const replaced: string[] = [];
    const router = {
      bfcacheId: 'test', back() {}, forward() {}, refresh() {}, prefetch() {},
      push(href: string) { replaced.push(`push:${href}`); },
      replace(href: string) { replaced.push(href); },
    };
    await page.render(page.React.createElement(AppRouterContext.Provider, { value: router }, page.React.createElement(RoutinesRedirect)));
    assert.deepEqual(replaced, ['/triggers?filter=schedule']);
  } finally {
    await page.close();
  }
});
