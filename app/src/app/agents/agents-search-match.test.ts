/**
 * The Agents page's search: who it finds, in which order, and the workspace it
 * says an agent stands in (the one the canvas would dim it under).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_SEARCH_LIMIT, agentSearchEntries, foldText, searchAgents } from './agents-search-match';

const entries = agentSearchEntries({
  agents: [
    { name: 'main', main: true },
    { name: 'lead', display_name: 'Chloé' }, // french-ok: an accented name, what the folding is tested on
    { name: 'coder', display_name: 'Ana', project: 'Shop' },
    { name: 'helper', reports_to: 'coder' },
    { name: 'stray' },
  ],
  projects: [{ slug: 'shop', name: 'Boutique', color: '#ff0000' }],
  workspaces: [{ slug: 'retail', name: 'Retail', color: '#00ff00', lead_agent: 'lead', projects: ['shop'] }],
  states: new Map([['coder', 'needs_action' as const]]),
});
const byName = new Map(entries.map((entry) => [entry.name, entry]));

test('an agent stands in the workspace it leads, its project\'s, else its manager\'s', () => {
  assert.equal(byName.get('lead')!.workspace?.key, 'retail');
  assert.equal(byName.get('coder')!.workspace?.key, 'retail');
  assert.deepEqual(byName.get('coder')!.project, { key: 'shop', label: 'Boutique', color: '#ff0000' });
  assert.equal(byName.get('helper')!.workspace?.key, 'retail', 'no project: its manager\'s workspace');
  assert.equal(byName.get('stray')!.workspace, null);
  assert.equal(byName.get('main')!.workspace, null);
  assert.equal(byName.get('coder')!.state, 'needs_action');
  assert.equal(byName.get('lead')!.state, 'idle');
});

test('accents and case do not count; every word must hit', () => {
  assert.equal(foldText('ChLoÉ'), 'chloe'); // french-ok: an accented name, what the folding is tested on
  assert.deepEqual(searchAgents(entries, 'CHLOE').map((e) => e.name), ['lead']);
  assert.deepEqual(searchAgents(entries, 'retail ana').map((e) => e.name), ['coder']);
  assert.deepEqual(searchAgents(entries, 'retail nobody'), []);
});

test('the name outranks the identifier, the project, then the workspace', () => {
  // "boutique" is coder's project; "retail" is everyone's workspace there.
  assert.deepEqual(searchAgents(entries, 'boutique').map((e) => e.name), ['coder']);
  assert.deepEqual(searchAgents(entries, 'retail').map((e) => e.name), ['coder', 'helper', 'lead'].sort((a, b) => byName.get(a)!.label.localeCompare(byName.get(b)!.label)));
  const ranked = agentSearchEntries({
    agents: [{ name: 'x-1', display_name: 'Mona' }, { name: 'mona-bot', display_name: 'Zed' }, { name: 'y', project: 'monaco' }],
    projects: [], workspaces: [], states: new Map(),
  });
  assert.deepEqual(searchAgents(ranked, 'mona').map((e) => e.name), ['x-1', 'mona-bot', 'y']);
});

test('the list stops at the cap', () => {
  const many = agentSearchEntries({
    agents: Array.from({ length: 50 }, (_, i) => ({ name: `agent-${i}` })),
    projects: [], workspaces: [], states: new Map(),
  });
  assert.equal(searchAgents(many, '').length, AGENT_SEARCH_LIMIT);
  assert.equal(searchAgents(many, 'agent').length, AGENT_SEARCH_LIMIT);
});
