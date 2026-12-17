/**
 * The Agents canvas figures are the same whether the daemon sums the page
 * (`agent_totals`) or, older, sends its rows: same events, cost, tokens and
 * last mission per agent, and zero for an agent without missions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { canvasAgentTotals } from './canvas-totals';

const rows = [
  { id: 'a1b2c3d4-sable-new', agent_name: 'sable', status: 'running', event_count: 4, total_cost_usd: 0.5, tokens_in: 100, tokens_out: 20 },
  { id: 'e5f6a7b8-prune', agent_name: 'prune', status: 'completed', event_count: null, total_cost_usd: null, tokens_in: 7, tokens_out: null },
  { id: 'c9d0e1f2-sable-old', agent_name: 'sable', status: 'failed', event_count: 2, total_cost_usd: 0.25, tokens_in: 50, tokens_out: 5 },
];
/** What the daemon sends with `?totals=agent` for the same page. */
const summed = {
  missions: rows.slice(0, 1),
  agent_totals: {
    sable: { events: 6, cost: 0.75, tokens_in: 150, tokens_out: 25, last: { id: 'a1b2c3d4-sable-new', status: 'running' } },
    prune: { events: 0, cost: 0, tokens_in: 7, tokens_out: 0, last: { id: 'e5f6a7b8-prune', status: 'completed' } },
  },
};

test('daemon sums and an older daemon\'s rows give the same figures', () => {
  for (const agent of ['sable', 'prune', 'mousse']) {
    assert.deepEqual(canvasAgentTotals(summed, agent), canvasAgentTotals({ missions: rows }, agent), agent);
  }
  assert.deepEqual(canvasAgentTotals(summed, 'sable'), { events: 6, cost: 0.75, tokIn: 150, tokOut: 25, lastAction: 'mission a1b2c3d4 · running' });
  assert.deepEqual(canvasAgentTotals(summed, 'mousse'), { events: 0, cost: 0, tokIn: 0, tokOut: 0, lastAction: '—' });
});
