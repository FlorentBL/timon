import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveHierarchy } from '@/lib/hierarchy';
import { planDrop } from '@/lib/hierarchy-drop';
import { mainAgentOf } from '@/lib/main-agent';
import { busyShare, median, summariseFrames, witnessResponses } from '../../../scripts/bench/canvas-witness.mjs';

test('the unfolded benchmark has 150 project agents and a separate main agent', () => {
  const { agents, projects, workspaces } = witnessResponses();
  assert.equal(new Set(agents.map((a) => a.name)).size, 151);
  assert.equal(new Set(workspaces.map((w) => w.color)).size, 10);
  assert.equal(projects.length, 30);
  const hierarchy = resolveHierarchy(agents, workspaces, mainAgentOf(agents));
  assert.equal(hierarchy.main, 'witness');
  assert.equal(hierarchy.leadOfWorkspace.size, 10);
  assert.equal(hierarchy.leadOfProject.size, 30);
  assert.equal([...hierarchy.parentOf.values()].filter(Boolean).length, 140);
  for (const workspace of workspaces) {
    assert.equal(workspace.projects.length, 3);
    for (const slug of workspace.projects) {
      const lead = hierarchy.leadOfProject.get(slug);
      assert.equal(agents.filter((a) => a.project === slug && a.reports_to === lead).length, 4);
    }
  }
  const plan = planDrop('p05.lead', 'p16.lead', agents, workspaces, hierarchy);
  assert.equal(plan.kind, 'moveProject');
  assert.equal(plan.project, 'proj-05');
  assert.equal(plan.pole.slug, 'ws-06');
});

test('frame rates count intervals and percentiles use nearest ranks in milliseconds', () => {
  assert.equal(summariseFrames([]).fps, 0);
  assert.equal(summariseFrames([100]).seconds, 0);
  assert.equal(summariseFrames([100, 133.4, 166.9]).long, 1);
  assert.deepEqual(summariseFrames([100, 116, 132, 157, 190, 240]), {
    frames: 6, seconds: 0.14, fps: 35.7, p50: 25, p95: 50, p99: 50, max: 50, long: 1, stalls: 2,
  });
  const samples = Array.from({ length: 100 }, (_, i) => i * 16);
  assert.equal(summariseFrames([...samples, 1700]).p95, 16);
  assert.equal(median([59.2, 60]), 59.6);
});

test('renderer busy percentages use cumulative counter deltas over the sampled window', () => {
  assert.deepEqual(busyShare(
    { TaskDuration: 4, ScriptDuration: 1, LayoutDuration: 2, RecalcStyleDuration: 0.7 },
    { TaskDuration: 5, ScriptDuration: 1.5, LayoutDuration: 2.25, RecalcStyleDuration: 0.8 },
    2,
  ), { task: 50, script: 25, layout: 12.5, style: 5 });
});
