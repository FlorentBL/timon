import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveHierarchy, type HierarchyAgent } from './hierarchy';
import { planDrop, projectDropId } from './hierarchy-drop';

const agents: HierarchyAgent[] = [
  { name: 'main', role: 'orchestrator' },
  { name: 'pilot', role: 'orchestrator' },
  { name: 'blog.main', role: 'orchestrator', project: 'blog' },
  { name: 'blog.coder', role: 'coder', project: 'blog' },
  { name: 'shop.main', role: 'orchestrator', project: 'shop', reports_to: 'main' },
  { name: 'free' },
];
const poles = [
  { slug: 'perso', name: 'Perso', lead_agent: 'pilot', projects: ['blog'] },
  { slug: 'lab', name: 'Lab', lead_agent: null, projects: [] },
];
const h = resolveHierarchy(agents, poles, 'main');
const plan = (source: string, target: string) => planDrop(source, target, agents, poles, h);

test('an agent dropped on an agent reports to it', () => {
  assert.deepEqual(plan('blog.coder', 'free'), { kind: 'reportsTo', agent: 'blog.coder', manager: 'free' });
  assert.deepEqual(plan('blog.coder', 'blog.main'), { kind: 'none', reason: 'unchanged' });
  assert.deepEqual(plan('free', 'free'), { kind: 'none', reason: 'same' });
});

test('a project lead dropped on a pole moves its project there', () => {
  assert.deepEqual(plan('shop.main', 'workspace:lab'), {
    kind: 'moveProject', agent: 'shop.main', project: 'shop', pole: poles[1], clearReportsTo: true,
  });
  // Onto the agent leading a pole: same thing.
  assert.deepEqual(plan('shop.main', 'pilot'), {
    kind: 'moveProject', agent: 'shop.main', project: 'shop', pole: poles[0], clearReportsTo: true,
  });
  assert.deepEqual(plan('blog.main', 'pilot'), { kind: 'none', reason: 'unchanged' });
});

test('only a project, carried by its lead, joins a pole', () => {
  assert.deepEqual(plan('free', 'workspace:lab'), { kind: 'none', reason: 'not-a-project' });
  assert.deepEqual(plan('blog.coder', 'workspace:lab'), { kind: 'none', reason: 'not-the-lead' });
  // A role dropped on a pole's lead agent simply reports to that agent.
  assert.deepEqual(plan('blog.coder', 'pilot'), { kind: 'reportsTo', agent: 'blog.coder', manager: 'pilot' });
  assert.deepEqual(plan('workspace:lab', 'main'), { kind: 'none', reason: 'pole-source' });
});

test('an agent dropped on a project joins it, the lead of another project excepted', () => {
  assert.deepEqual(plan('free', projectDropId('shop')), { kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: false });
  // A hand-set manager is dropped, so the agent hangs under its new project.
  assert.deepEqual(plan('blog.coder', projectDropId('shop')), { kind: 'joinProject', agent: 'blog.coder', project: 'shop', clearReportsTo: false });
  assert.deepEqual(planDrop('free', projectDropId('shop'), [...agents.slice(0, -1), { name: 'free', reports_to: 'pilot' }], poles, h),
    { kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: true });
  // A manager inside the joined project is kept: the agent already hangs there.
  assert.deepEqual(planDrop('free', projectDropId('shop'), [...agents.slice(0, -1), { name: 'free', reports_to: 'shop.main' }], poles, h),
    { kind: 'joinProject', agent: 'free', project: 'shop', clearReportsTo: false });
  assert.deepEqual(plan('blog.coder', projectDropId('Blog')), { kind: 'none', reason: 'unchanged' });
  assert.deepEqual(plan('shop.main', projectDropId('blog')), { kind: 'none', reason: 'leads-project' });
  assert.deepEqual(plan('workspace:lab', projectDropId('blog')), { kind: 'none', reason: 'pole-source' });
  // A project's own grouping node moves nothing either.
  assert.deepEqual(plan(projectDropId('blog'), 'main'), { kind: 'none', reason: 'pole-source' });
});

test('the main agent joins no project, whatever its name', () => {
  assert.deepEqual(plan('main', projectDropId('shop')), { kind: 'none', reason: 'main' });
  // It is the agent the hierarchy was resolved around, not a name.
  const renamed = resolveHierarchy(agents, poles, 'free');
  assert.deepEqual(planDrop('free', projectDropId('shop'), agents, poles, renamed), { kind: 'none', reason: 'main' });
  assert.deepEqual(planDrop('main', projectDropId('shop'), agents, poles, renamed),
    { kind: 'joinProject', agent: 'main', project: 'shop', clearReportsTo: false });
});
