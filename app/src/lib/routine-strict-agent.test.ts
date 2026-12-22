/**
 * The routine editor sets `strict_agent` (only the agent it names runs its
 * tasks) and shows the daemon's refusal as a sentence beside Save, not a bare
 * status nor a toast that goes away.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { triggerRow, triggersDom } from './triggers-test-dom';

const routine = {
  id: 'rt-plan', name: 'Nightly plan', agent_name: 'acme.dev', prompt: 'Plan the night', task_type: 'chore',
  cron_expr: '0 1 * * *', enabled: 1, project: null, strict_agent: 0,
  last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1,
};

test('the routine editor sends strict_agent and words its refusal', async () => {
  const puts: Record<string, unknown>[] = [];
  const page = await triggersDom({
    routines: () => [routine],
    triggers: () => [triggerRow({ id: 'rt-plan', name: 'Nightly plan', source: 'schedule', created_by: 'routine', config: { cron: '0 1 * * *' } })],
    agents: [{ name: 'acme.dev' }, { name: 'acme.main' }],
    route: ({ url, method, body }) => {
      if (url !== '/api/ui/routines/rt-plan' || method !== 'PUT') return undefined;
      const sent = body as Record<string, unknown>;
      puts.push(sent);
      if (sent.strict_agent === true && sent.agent_name === 'acme.dev') {
        const detail = 'This task must run on acme.dev (strict agent), but it holds the coder role: it is not handed to another agent.';
        return Response.json({ error: detail, code: 'routine_strict_agent_refused', params: { detail } }, { status: 400 });
      }
      return Response.json({ routine: { ...routine, ...sent, strict_agent: sent.strict_agent ? 1 : 0 } });
    },
  });
  try {
    await page.renderPage();
    await page.open('Nightly plan');
    await page.click(document.querySelector('[data-automation-edit]'));
    const strict = document.querySelector<HTMLInputElement>('[data-routine-strict]');
    assert.ok(strict, 'the switch sits in the editor');
    assert.equal(strict.checked, false, 'read from the routine');
    assert.match(strict.closest('label')?.textContent ?? '', /Only this agent runs its tasks/);

    await page.click(strict);
    await page.click(document.querySelector('[data-routine-save]'));
    assert.equal(puts.at(-1)?.strict_agent, true);
    const alert = document.querySelector('[data-routine-dialog] [role="alert"]')?.textContent ?? '';
    assert.match(alert, /^This agent can't run the routine's tasks\. Pick another agent, or untick "Only this agent runs its tasks"\./);
    assert.match(alert, /holds the coder role/);
    assert.ok(document.querySelector('[data-routine-dialog]'), 'the editor stays open to fix it');

    await page.fill('#routine-agent', 'acme.main');
    await page.click(document.querySelector('[data-routine-save]'));
    assert.deepEqual([puts.at(-1)?.agent_name, puts.at(-1)?.strict_agent], ['acme.main', true]);
    assert.ok(!document.querySelector('[data-routine-dialog]'), 'saved and closed');
  } finally {
    await page.close();
  }
});

// A strict agent the type does not route runs its tasks whatever their type:
// the menu goes while the switch is on, and its value is kept and saved.
const roster = [{ name: 'acme.main', role: 'orchestrator' }, { name: 'acme.dev', role: 'coder' }];

test('the routine editor hides the task type for a strict orchestrator and keeps its value', async () => {
  const puts: Record<string, unknown>[] = [];
  const reviewRoutine = { ...routine, agent_name: 'acme.main', task_type: 'review' };
  const page = await triggersDom({
    routines: () => [reviewRoutine],
    triggers: () => [triggerRow({ id: 'rt-plan', name: 'Nightly plan', source: 'schedule', created_by: 'routine', config: { cron: '0 1 * * *' } })],
    agents: roster,
    route: ({ url, method, body }) => {
      if (url !== '/api/ui/routines/rt-plan' || method !== 'PUT') return undefined;
      puts.push(body as Record<string, unknown>);
      return Response.json({ routine: { ...reviewRoutine, ...(body as object) } });
    },
  });
  const type = () => document.querySelector<HTMLSelectElement>('#routine-type');
  try {
    await page.renderPage();
    await page.open('Nightly plan');
    await page.click(document.querySelector('[data-automation-edit]'));
    assert.equal(type()?.value, 'review', 'shown with the switch off');

    const strict = () => document.querySelector<HTMLInputElement>('[data-routine-strict]');
    await page.click(strict());
    assert.equal(type(), null, 'hidden for a strict orchestrator');

    await page.fill('#routine-agent', 'acme.dev');
    assert.equal(type()?.value, 'review', 'a strict coder is matched against the type: it stays a choice');
    await page.fill('#routine-agent', 'acme.main');
    assert.equal(type(), null);

    await page.click(strict());
    assert.equal(type()?.value, 'review', 'back with the switch off, unchanged');
    await page.click(strict());
    await page.click(document.querySelector('[data-routine-save]'));
    assert.deepEqual([puts.at(-1)?.task_type, puts.at(-1)?.strict_agent], ['review', true], 'the kept type is saved, never another');
  } finally {
    await page.close();
  }
});

test('the trigger editor hides a task action\'s type for a strict orchestrator and keeps its value', async () => {
  const patches: Record<string, unknown>[] = [];
  const existing = triggerRow({
    id: 'tr-0', name: 'Morning review', source: 'schedule', config: { cron: '0 8 * * *' },
    actions: [{ type: 'task', agent: 'acme.main', prompt: 'Review the night', task_type: 'review' }],
  });
  const page = await triggersDom({
    triggers: () => [existing],
    agents: roster,
    route: ({ url, method, body }) => {
      if (url !== '/api/ui/triggers/tr-0' || method !== 'PATCH') return undefined;
      patches.push(body as Record<string, unknown>);
      return Response.json({ trigger: { ...existing, ...(body as object) } });
    },
  });
  const type = () => document.querySelector<HTMLSelectElement>('#trigger-action-0-type');
  const strict = () => document.querySelector<HTMLInputElement>('[data-testid="trigger-action-strict"]');
  try {
    await page.renderPage();
    await page.open('Morning review');
    await page.click(page.sheet()?.querySelector('[data-automation-edit]'));
    assert.equal(type()?.value, 'review');

    await page.click(strict());
    assert.equal(type(), null, 'hidden for a strict orchestrator');
    await page.fill('#trigger-action-0-agent', 'acme.dev');
    assert.equal(type()?.value, 'review', 'a strict coder keeps the choice');
    await page.fill('#trigger-action-0-agent', 'acme.main');
    assert.equal(type(), null);
    await page.click(strict());
    assert.equal(type()?.value, 'review', 'back with the switch off');
    await page.click(strict());

    await page.click(document.querySelector('[data-trigger-save]'));
    const action = (patches.at(-1)?.actions as Record<string, unknown>[] | undefined)?.[0];
    assert.deepEqual([action?.task_type, action?.strict_agent], ['review', true]);
  } finally {
    await page.close();
  }
});
