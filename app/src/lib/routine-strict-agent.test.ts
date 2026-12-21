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
    assert.match(alert, /^This agent can't run the routine's tasks on its own\. Pick another agent, or let the project reassign them\./);
    assert.match(alert, /holds the coder role/);
    assert.ok(document.querySelector('[data-routine-dialog]'), 'the editor stays open to fix it');

    await page.fill('#routine-agent', 'acme.main');
    await page.click(document.querySelector('[data-routine-save]'));
    assert.deepEqual([puts.at(-1)?.agent_name, puts.at(-1)?.strict_agent], ['acme.main', true]);
    assert.equal(document.querySelector('[data-routine-dialog]'), null, 'saved and closed');
  } finally {
    await page.close();
  }
});
