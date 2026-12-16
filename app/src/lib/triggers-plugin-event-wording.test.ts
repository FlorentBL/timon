/**
 * The wording of the trigger editor for a plugin event: its data is
 * `{ event, id, payload }`, so paths and placeholders read `payload.<field>`,
 * and a plugin that lists no fields says so. Built-in events and webhooks keep
 * their own examples. Whether such a trigger can fire is the page's, in
 * `triggers-page.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { triggersDom } from './triggers-test-dom';

test('the trigger editor words a plugin event with payload paths, with and without listed fields', async (suite) => {
  let fields: string[] | null = null;
  const page = await triggersDom({
    route: ({ url }) => {
      if (url === '/api/ui/triggers/business-events') {
        return Response.json({ events: [{ event: 'webhook-bridge:message.received@1', plugin: 'webhook-bridge', name: 'message.received', version: 1, fields }] });
      }
      if (url === '/api/ui/plugins') return Response.json({ plugins: [{ id: 'webhook-bridge', label: 'Signed webhook bridge' }] });
      return undefined;
    },
  });
  const { TriggerEditor } = await import('../plugins-client/triggers/trigger-editor');
  const { TestDialog } = await import('../plugins-client/triggers/test-and-journal');
  const { React } = page;
  const placeholder = (selector: string) => document.querySelector<HTMLInputElement>(selector)?.placeholder;
  const walk = async (event: string) => {
    await page.render(React.createElement(TriggerEditor, { source: 'event', trigger: null, agents: [], onClose: () => {}, onSaved: () => {} }));
    if (event) await page.fill('#trigger-event', event);
  };
  // One page: the conditions mode shows the path rows under "If".
  const conditions = async () => {
    await page.click(Array.from(document.querySelectorAll('label')).find((l) => /^Conditions/.test(l.textContent ?? ''))?.querySelector('input'));
  };
  const plugin = 'webhook-bridge:message.received@1';
  const base = {
    slug: null, source: 'event', filter: null, actions: [{ type: 'notify', title: 'x' }], created_by: 'user', creator_agent: null,
    has_secret: false, url: null, last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1,
  };

  try {
    await suite.test('a plugin event names its plugin once selected, and keeps the list grouped', async () => {
      await walk(plugin);
      const select = document.querySelector<HTMLSelectElement>('#trigger-event')!;
      assert.equal(select.selectedOptions[0]?.textContent, 'Signed webhook bridge · message.received@1');
      assert.equal(select.querySelector('optgroup')?.label, 'Signed webhook bridge');
    });

    await suite.test('without listed fields: payload.id examples and one sentence about payload', async () => {
      fields = null;
      await walk(plugin);
      assert.equal(placeholder('#trigger-coalesce-key'), 'payload.id');
      await conditions();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'payload.id');
      assert.match(page.dialogText(), /Dotted paths into the event data: payload\.id/);
      assert.match(page.dialogText(), /Insert a value of the event with \{payload\.id\}: the values sit under payload\./);
      assert.match(page.dialogText(), /This plugin does not list its fields: look for them under payload, for example \{payload\.id\}\./);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {payload.id}');
      assert.doesNotMatch(page.dialogText(), /issue\.title/);
    });

    await suite.test('with listed fields: a known field as the example, no unlisted sentence', async () => {
      fields = ['title', 'number'];
      await walk(plugin);
      assert.equal(placeholder('#trigger-coalesce-key'), 'payload.title');
      await conditions();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'payload.title');
      assert.match(page.dialogText(), /Insert a value of the event with \{payload\.title\}/);
      assert.doesNotMatch(page.dialogText(), /does not list its fields/);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {payload.title}');
    });

    await suite.test('a built-in event keeps its wording', async () => {
      await walk('');
      assert.equal(placeholder('#trigger-coalesce-key'), 'pull_request.number');
      await conditions();
      assert.equal(placeholder('[data-testid="filter-condition"] input'), 'action');
      assert.match(page.dialogText(), /Dotted paths into the payload: issue\.title/);
      assert.match(page.dialogText(), /Insert a value of the payload with \{field\.path\}, e\.g\. \{issue\.title\}\./);
      assert.equal(placeholder('#trigger-action-0-text'), 'Bug: {issue.title}');
    });

    await suite.test('the example dialog of a plugin event starts from that event payload', async () => {
      const trigger = { ...base, id: 'b', name: 'Blocked', enabled: true, config: { event: plugin } };
      for (const [list, sample] of [[null, JSON.stringify({ id: '…' }, null, 2)], [['title', 'number'], JSON.stringify({ title: '…', number: '…' }, null, 2)]] as const) {
        fields = list ? [...list] : null;
        await page.render(React.createElement(TestDialog, { trigger: trigger as never, onClose: () => {} }));
        assert.equal(document.querySelector<HTMLTextAreaElement>('#trigger-test-payload')?.placeholder, sample);
        assert.match(page.dialogText(), /Event payload \(JSON, pasted\)/);
        assert.match(page.dialogText(), new RegExp(`This JSON is the event's payload: .payload\.${list ? 'title' : 'id'}. in the actions`));
      }
      await page.render(React.createElement(TestDialog, { trigger: { ...trigger, config: { event: 'task_done' } } as never, onClose: () => {} }));
      assert.match(document.querySelector<HTMLTextAreaElement>('#trigger-test-payload')?.placeholder ?? '', /"issue": \{ "title": "Crash on start" \}/);
      assert.doesNotMatch(page.dialogText(), /event's payload/);
    });
  } finally {
    await page.close();
  }
});
