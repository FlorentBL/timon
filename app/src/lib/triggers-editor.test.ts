/**
 * Trigger editor (TODO #216): a webhook created on one page — When, If, Then —
 * from the page's "New" menu, and its secret shown once, masked, never in the
 * page.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerRow, triggersDom } from './triggers-test-dom';

const SECRET = 'f'.repeat(24) + 'secret-value-0123456789';

test('a webhook is created on one page and its secret never reaches the page', async (suite) => {
  const copied: string[] = [];
  const posts: unknown[] = [];
  const patches: { url: string; body: unknown }[] = [];
  // Made outside the page (CLI, MCP): values the simple form cannot hold.
  const existing = triggerRow({
    id: 'tr-0', name: 'GitLab issues', slug: 'gitlab-issues', source: 'webhook',
    config: { auth: 'gitlab', rate_limit: 12, coalesce: { key: 'issue.id', quiet_ms: 1500, max_ms: 10_000 } },
    filter: { all: [
      { op: 'equals', path: 'assignee', value: null },
      { op: 'in', path: 'labels', values: ['a,b', ' c ', ''] },
    ] },
    actions: [{ type: 'todo', text: 'Issue: {issue.title}' }],
    created_by: 'agent', creator_agent: 'coder', has_secret: true, url: '/api/triggers/hooks/gitlab-issues', created_at: 0, updated_at: 0,
  });
  let triggers: Record<string, unknown>[] = [existing];
  const page = await triggersDom({
    modules: { routines: false, triggers: true },
    agents: [{ name: 'coder' }],
    clipboard: copied,
    triggers: () => triggers,
    route: ({ url, method, body }) => {
      if (url === '/api/ui/triggers' && method === 'POST') {
        const sent = body as Record<string, unknown>;
        posts.push(sent);
        const trigger = triggerRow({
          id: 'tr-1', name: sent.name, slug: sent.slug, source: 'webhook', config: sent.config, filter: sent.filter, actions: sent.actions,
          has_secret: true, url: `/api/triggers/hooks/${String(sent.slug)}`,
        });
        triggers = [...triggers, trigger];
        return Response.json({ trigger, secret: SECRET }, { status: 201 });
      }
      if (url === '/api/ui/triggers/tr-0' && method === 'PATCH') {
        patches.push({ url, body });
        return Response.json({ trigger: { ...existing, ...(body as object) } });
      }
      return undefined;
    },
  });
  const { button, click, fill } = page;
  const alert = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent ?? null;
  const save = () => document.querySelector('[data-trigger-save]');

  try {
    await page.renderPage();

    await suite.test('the New menu opens the editor, and the name is required', async () => {
      const trigger = document.querySelector('[data-triggers-new]')!;
      // Radix opens its menu on pointer down, not on click.
      await page.React.act(async () => {
        trigger.dispatchEvent(new page.dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      });
      await page.settle();
      await click(document.querySelector('[data-triggers-new-kind="webhook"]'));
      assert.match(document.querySelector('[data-testid="trigger-editor-title"]')?.textContent ?? '', /New webhook trigger/);
      assert.deepEqual(Array.from(document.querySelectorAll<HTMLElement>('[data-trigger-section]')).map((el) => el.dataset.triggerSection), ['source', 'filter', 'action']);
      await click(save());
      assert.equal(alert(), 'Give the trigger a name.');
    });

    await suite.test('When: the name gives the route its name', async () => {
      await fill('#trigger-name', 'Discord bugs');
      assert.equal(alert(), null, 'typing again clears the problem');
      assert.equal(document.querySelector<HTMLInputElement>('#trigger-slug')?.value, 'discord-bugs');
      assert.match(document.querySelector('#trigger-slug + code')?.textContent ?? '', /^http:\/\/localhost\/api\/triggers\/hooks\/discord-bugs$/);
      await fill('#trigger-auth', 'generic');
    });

    await suite.test('If: conditions on the payload', async () => {
      await click(Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]')).find((r) => r.parentElement?.textContent === 'Conditions'));
      await fill('[aria-label="Path of condition 1"]', 'channel');
      await fill('[aria-label="Value of condition 1"]', 'bugs');
    });

    await suite.test('Then: a TO DO idea from a template', async () => {
      await click(save());
      assert.equal(alert(), 'Action 1: the idea needs a text.');
      await fill('#trigger-action-0-text', 'Bug: {content}');
      await click(save());
      assert.deepEqual(posts, [{
        source: 'webhook', name: 'Discord bugs', enabled: true, slug: 'discord-bugs', config: { auth: 'generic' },
        filter: { op: 'equals', path: 'channel', value: 'bugs' },
        actions: [{ type: 'todo', text: 'Bug: {content}' }],
      }]);
    });

    await suite.test('the secret is shown once, masked, and only copied', async () => {
      assert.match(document.querySelector('[data-testid="trigger-secret-title"]')?.textContent ?? '', /Webhook secret/);
      assert.equal(document.body.innerHTML.includes(SECRET), false, 'the secret is never rendered');
      await click(button(/Copy the secret/));
      assert.deepEqual(copied, [SECRET]);
      await click(button(/I copied it/));
      assert.ok(!document.querySelector('[data-testid="trigger-secret-title"]'));
      assert.equal(document.body.innerHTML.includes(SECRET), false);
      assert.equal(page.sheet()?.dataset.automationSheet, 'tr-1', 'the new trigger opens');
    });

    await suite.test('renaming a trigger made elsewhere keeps its filter and coalescing exactly', async () => {
      await page.open('GitLab issues');
      await click(page.sheet()?.querySelector('[data-automation-edit]'));
      assert.match(document.querySelector('[data-testid="trigger-editor-title"]')?.textContent ?? '', /Edit webhook trigger/);
      assert.equal(document.querySelector<HTMLInputElement>('#trigger-coalesce-quiet')?.value, '1.5');
      assert.equal(document.querySelector<HTMLInputElement>('#trigger-coalesce-max')?.value, '10');
      assert.ok(document.querySelector('#trigger-filter-json'), 'a filter the conditions cannot hold opens as JSON');
      await fill('#trigger-name', 'GitLab issues (team)');
      await click(save());
      assert.deepEqual(patches, [{
        url: '/api/ui/triggers/tr-0',
        body: {
          name: 'GitLab issues (team)', enabled: true, slug: 'gitlab-issues',
          config: existing.config, filter: existing.filter,
          actions: [{ type: 'todo', text: 'Issue: {issue.title}' }],
        },
      }]);
    });
  } finally {
    await page.close();
  }
});
