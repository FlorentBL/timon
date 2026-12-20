/**
 * What the Orchestration tab says about an agent's reporting line: the hand-set
 * manager, where the agent would hang without it, and whether that manager
 * takes it out of its project.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { HierarchyWorkspace } from '@/lib/hierarchy';
import { reportingLineOf, type ReportingRosterEntry } from './reporting-line';

const roster: ReportingRosterEntry[] = [
  { name: 'boss', role: 'orchestrator', main: true },
  { name: 'pilot', role: 'orchestrator', main: false },
  { name: 'core.main', role: 'orchestrator', project: 'core', main: false },
  { name: 'growth.main', role: 'orchestrator', project: 'growth', reports_to: 'core.main', main: false },
  { name: 'growth.reviewer', role: 'reviewer', project: 'growth', reports_to: 'growth.main', main: false },
  { name: 'lab.coder', role: 'coder', project: 'lab', main: false },
];
const poles: HierarchyWorkspace[] = [
  { slug: 'perso', name: 'Perso', lead_agent: 'pilot', projects: ['core'] },
  { slug: 'clients', name: 'Clients', lead_agent: null, projects: ['lab'] },
];

test('a project lead attached to another project is flagged, and its default is named', () => {
  assert.deepEqual(reportingLineOf('growth.main', roster, poles), {
    explicit: 'core.main', fallback: { kind: 'agent', id: 'boss' }, outside: 'core.main',
  });
});

test('a line inside the project is shown without a warning', () => {
  assert.deepEqual(reportingLineOf('growth.reviewer', roster, poles), {
    explicit: 'growth.main', fallback: { kind: 'agent', id: 'growth.main' }, outside: null,
  });
});

test('without a line, a project member defaults to the agent with the orchestrator role', () => {
  const led = [...roster, { name: 'Ada', role: 'orchestrator', project: 'lab', main: false }];
  assert.deepEqual(reportingLineOf('lab.coder', led, poles), {
    explicit: null, fallback: { kind: 'agent', id: 'Ada' }, outside: null,
  });
});

test('without a line, the default is the project node, the pole lead, or nothing at the top', () => {
  assert.deepEqual(reportingLineOf('core.main', roster, poles), { explicit: null, fallback: { kind: 'agent', id: 'pilot' }, outside: null });
  // Project lab has no lead: its agent hangs from the project's own node.
  assert.deepEqual(reportingLineOf('lab.coder', roster, poles), { explicit: null, fallback: { kind: 'project', slug: 'lab' }, outside: null });
  assert.deepEqual(reportingLineOf('boss', roster, poles), { explicit: null, fallback: null, outside: null });
  assert.equal(reportingLineOf('ghost', roster, poles), null);
});

test('a line to an agent that no longer exists counts as none', () => {
  const stale = roster.map((a) => (a.name === 'lab.coder' ? { ...a, reports_to: 'gone' } : a));
  assert.deepEqual(reportingLineOf('lab.coder', stale, poles), { explicit: null, fallback: { kind: 'project', slug: 'lab' }, outside: null });
});
