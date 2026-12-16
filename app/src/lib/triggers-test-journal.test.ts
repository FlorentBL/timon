/**
 * Triggers page (TODO #216): from a webhook's sheet, "test" with a pasted
 * payload — a dry run unless asked otherwise — then its latest runs and the
 * full journal of its calls.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerRow, triggersDom } from './triggers-test-dom';

test('test a webhook, then read its runs and the journal', async (suite) => {
  const tests: Record<string, unknown>[] = [];
  const deliveries = [
    { id: 4, at: 4000, status: 'duplicate', reason: null, delivery_key: 'd-1', excerpt: null, result: null },
    { id: 3, at: 3000, status: 'error', reason: '1 action(s) failed', delivery_key: null, excerpt: '{"content":"x"}', result: [{ type: 'todo', ok: false, error: 'project unknown' }] },
    { id: 2, at: 2000, status: 'ignored', reason: 'filter', delivery_key: null, excerpt: '{}', result: null },
    { id: 1, at: 1000, status: 'received', reason: null, delivery_key: 'd-1', excerpt: '{"content":"crash"}', result: [{ type: 'todo', ok: true, id: 42 }] },
  ];
  const page = await triggersDom({
    url: '/triggers?id=tr-1',
    modules: { routines: false, triggers: true },
    triggers: () => [triggerRow({
      id: 'tr-1', name: 'Discord bugs', slug: 'discord-bugs', source: 'webhook', config: { auth: 'generic' },
      actions: [{ type: 'todo', text: 'Bug: {content}' }], has_secret: true, url: '/api/triggers/hooks/discord-bugs',
    })],
    deliveries: () => deliveries,
    route: ({ url, method, body }) => {
      if (url !== '/api/ui/triggers/tr-1/test' || method !== 'POST') return undefined;
      const sent = body as Record<string, unknown>;
      tests.push(sent);
      return sent.execute
        ? Response.json({ status: 'received', outcomes: [{ type: 'todo', ok: true, id: 43 }] })
        : Response.json({ status: 'dry_run', outcomes: [{ type: 'todo', ok: true, id: null, preview: { text: 'Bug: crash' } }] });
    },
  });
  const result = () => document.querySelector('[data-testid="trigger-test-result"]')?.textContent ?? '';

  try {
    await page.renderPage();

    await suite.test('a pasted payload is a dry run by default', async () => {
      await page.click(page.sheet()?.querySelector('[data-automation-test]'));
      await page.fill('#trigger-test-payload', '{"content": "crash"}');
      await page.fill('#trigger-test-headers', '{"X-Event": "message"}');
      await page.click(page.button(/^Send the example$/));
      assert.deepEqual(tests, [{ payload: { content: 'crash' }, headers: { 'X-Event': 'message' } }]);
      assert.match(result(), /dry run/);
      assert.match(result(), /Bug: crash/);
    });

    await suite.test('invalid JSON is caught before the daemon is asked', async () => {
      await page.fill('#trigger-test-payload', '{oops');
      await page.click(page.button(/^Send the example$/));
      assert.equal(tests.length, 1);
      assert.match(document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? '', /not valid JSON/);
    });

    await suite.test('running the actions for real is an explicit choice', async () => {
      await page.fill('#trigger-test-payload', '{"content": "crash"}');
      const execute = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
        .find((box) => /Really run the actions/.test(box.parentElement?.textContent ?? ''));
      await page.click(execute);
      await page.click(page.button(/^Send the example$/));
      assert.equal(tests[1]?.execute, true);
      assert.match(result(), /received/);
      assert.match(result(), /created \(43\)/);
      await page.click(document.querySelector('[role="dialog"] button[aria-label="Close"]'));
    });

    await suite.test('the sheet lists the latest runs', async () => {
      const runs = page.sheet()?.querySelector('[data-trigger-runs]');
      assert.ok(runs, 'latest runs');
      assert.equal(runs.querySelectorAll(':scope > li').length, 4);
      assert.match(runs.textContent ?? '', /project unknown|1 action\(s\) failed/);
    });

    await suite.test('the journal shows received, ignored, error and duplicate calls', async () => {
      await page.click(page.sheet()?.querySelector('[data-trigger-journal]'));
      assert.ok(page.calls.some((call) => call.url === '/api/ui/triggers/tr-1/deliveries?limit=50'));
      const journal = document.querySelector('[data-testid="trigger-journal"]');
      assert.ok(journal);
      const statuses = Array.from(journal.querySelectorAll(':scope > li')).map((li) => li.querySelector('span')?.textContent);
      assert.deepEqual(statuses, ['duplicate', 'error', 'ignored', 'received']);
      assert.match(journal.textContent ?? '', /project unknown/);
      assert.match(journal.textContent ?? '', /created \(42\)/);
    });
  } finally {
    await page.close();
  }
});
