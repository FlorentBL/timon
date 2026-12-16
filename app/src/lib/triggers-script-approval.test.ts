/**
 * Triggers page (TODO #1051): a trigger whose script has no approval, or
 * changed since it, needs a look: its row says so, and its sheet's one main
 * action approves the files again through the session route.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { needsScriptApproval } from '../plugins-client/triggers/model';
import { triggerRow, triggersDom } from './triggers-test-dom';

test('only a script without approval, or changed since, asks for an action', () => {
  assert.equal(needsScriptApproval({ script_approval: 'unapproved' }), true);
  assert.equal(needsScriptApproval({ script_approval: 'changed' }), true);
  assert.equal(needsScriptApproval({ script_approval: 'approved' }), false);
  assert.equal(needsScriptApproval({ script_approval: null }), false);
  // An older daemon does not send the field: nothing is claimed.
  assert.equal(needsScriptApproval({}), false);
});

test('the row shows the state and the sheet re-approves the script', async (suite) => {
  const script = { type: 'script', command: '/usr/bin/node', args: ['watch.js'], cwd: '/projects/growth' };
  const base = { source: 'schedule', config: { cron: '*/5 * * * *' } };
  const triggers: Record<string, unknown>[] = [
    triggerRow({ ...base, id: 'tr-changed', name: 'Watcher', actions: [script], script_approval: 'changed' }),
    triggerRow({ ...base, id: 'tr-new', name: 'Legacy job', actions: [script], script_approval: 'unapproved' }),
    triggerRow({ ...base, id: 'tr-ok', name: 'Approved job', actions: [script], script_approval: 'approved' }),
    triggerRow({ ...base, id: 'tr-plain', name: 'Reminder', script_approval: null }),
  ];
  const approvals: string[] = [];
  const { answerConfirmsForTests } = await import('../components/confirm-dialog/confirm-dialog-context');
  let answer = true;
  answerConfirmsForTests(() => answer);
  const page = await triggersDom({
    modules: { routines: false, triggers: true },
    triggers: () => triggers,
    route: ({ url, method }) => {
      const approve = /^\/api\/ui\/triggers\/([^/]+)\/approve-script$/.exec(url);
      if (!approve || method !== 'POST') return undefined;
      approvals.push(approve[1]!);
      if (approve[1] === 'tr-new') return Response.json({ error: 'script watch.js: what it runs cannot be read' }, { status: 400 });
      const row = triggers.find((tr) => tr.id === approve[1])!;
      row.script_approval = 'approved';
      return Response.json({ trigger: row, approved: [] });
    },
  });
  const tag = (name: string) => page.row(name)?.querySelector('.text-destructive')?.textContent ?? null;
  const banner = () => page.sheet()?.querySelector('[data-automation-attention="script"]') ?? null;
  const reapprove = () => page.button(/^Re-approve$/, banner() ?? document.createElement('div'));

  try {
    await page.renderPage();

    await suite.test('the state appears only where a person has to act', async () => {
      assert.equal(tag('Watcher'), 'script to approve');
      assert.equal(tag('Legacy job'), 'script to approve');
      assert.equal(tag('Approved job'), null);
      assert.equal(tag('Reminder'), null);
      assert.match(document.querySelector('[data-triggers-group="attention"]')?.textContent ?? '', /Watcher.*Legacy job|Legacy job.*Watcher/);
      await page.open('Watcher');
      assert.match(banner()?.textContent ?? '', /Script changed since it was approved/);
      assert.ok(reapprove());
      await page.open('Approved job');
      assert.ok(!banner());
    });

    await suite.test('a cancelled confirmation sends nothing', async () => {
      await page.open('Watcher');
      answer = false;
      await page.click(reapprove());
      assert.deepEqual(approvals, []);
      answer = true;
    });

    await suite.test('Re-approve calls the route, then the sheet reads the new state', async () => {
      await page.click(reapprove());
      await page.settle();
      assert.deepEqual(approvals, ['tr-changed']);
      assert.ok(!banner());
      assert.equal(tag('Watcher'), null);
    });

    await suite.test('a refusal keeps the state and the action', async () => {
      await page.open('Legacy job');
      assert.match(banner()?.textContent ?? '', /Script not approved/);
      await page.click(reapprove());
      await page.settle();
      assert.deepEqual(approvals, ['tr-changed', 'tr-new']);
      assert.match(banner()?.textContent ?? '', /Script not approved/);
      assert.ok(reapprove());
    });
  } finally {
    answerConfirmsForTests(null);
    await page.close();
  }
});
