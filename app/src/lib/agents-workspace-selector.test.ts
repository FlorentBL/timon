/**
 * The choices of the canvas's workspace selector: all workspaces first, each
 * workspace with what the canvas lights for it, and "No workspace" only when
 * something is unattached.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveHierarchy } from './hierarchy';
import { ALL_WORKSPACES_KEY, NO_WORKSPACE_KEY, workspaceCardOrder, workspaceChoices } from './agents-workspace-selector';

const labels = { all: 'All workspaces', unassigned: 'No workspace' };

function choices(
  agents: { name: string; project?: string | null; role?: string | null; reports_to?: string | null }[],
  workspaces: { slug: string; name: string; color: string | null; lead_agent: string | null; projects: string[] }[],
  projects: string[],
  main: string | null = 'tim',
  lastActivity?: ReadonlyMap<string, number>,
) {
  return workspaceChoices({ agents, workspaces, projects, lastActivity, hierarchy: resolveHierarchy(agents, workspaces, main), labels });
}

test('all workspaces comes first and counts everything', () => {
  const list = choices(
    [{ name: 'tim' }, { name: 'shop.main', project: 'shop', role: 'orchestrator' }, { name: 'shop.coder', project: 'shop' }],
    [{ slug: 'sales', name: 'Sales', color: '#ff0000', lead_agent: null, projects: ['shop'] }],
    ['shop'],
  );
  assert.deepEqual(list.map((choice) => choice.key), [ALL_WORKSPACES_KEY, 'sales']);
  assert.deepEqual(list[0], {
    key: '*', kind: 'all', name: 'All workspaces', color: null, projects: 1, agents: 3, members: ['tim', 'shop.main', 'shop.coder'],
    faces: ['tim', 'shop.main'],
  });
  assert.deepEqual(list[1], {
    key: 'sales', kind: 'workspace', name: 'Sales', color: '#ff0000', projects: 1, agents: 2, members: ['shop.main', 'shop.coder'],
    faces: ['shop.main'],
  });
});

test('a workspace holds its lead first, its projects and whoever reports into it', () => {
  const list = choices(
    [
      { name: 'tim' },
      { name: 'web.coder', project: 'Web' },
      { name: 'helper', reports_to: 'lead' },
      { name: 'lead' },
    ],
    [{ slug: 'studio', name: 'Studio', color: null, lead_agent: 'lead', projects: ['web', 'ghost'] }],
    ['web'],
  );
  const studio = list.find((choice) => choice.key === 'studio')!;
  assert.deepEqual(studio.members, ['lead', 'web.coder', 'helper']);
  assert.deepEqual(studio.faces, studio.members, 'no project has a lead: the card falls back on its members');
  assert.equal(studio.agents, 3);
  // A project the workspace names counts once, whether or not the project list has it.
  assert.equal(studio.projects, 1);
  assert.equal(list.some((choice) => choice.kind === 'unassigned'), false, 'the main agent alone is not unattached');
});

test('no workspace is offered when a project or an agent is unattached', () => {
  const list = choices(
    [{ name: 'tim' }, { name: 'loose' }, { name: 'blog.writer', project: 'blog' }],
    [{ slug: 'sales', name: 'Sales', color: null, lead_agent: null, projects: [] }],
    ['blog', 'empty'],
  );
  assert.deepEqual(list.map((choice) => choice.key), ['*', 'sales', NO_WORKSPACE_KEY]);
  const loose = list[2]!;
  assert.equal(loose.name, 'No workspace');
  assert.equal(loose.projects, 2);
  assert.deepEqual(loose.members, ['loose', 'blog.writer']);
  assert.deepEqual(list[1], { key: 'sales', kind: 'workspace', name: 'Sales', color: null, projects: 0, agents: 0, members: [], faces: [] });
});

test('nothing at all still offers all workspaces, and a reporting cycle does not hang', () => {
  assert.deepEqual(choices([], [], [], null).map((choice) => choice.key), ['*']);
  const looped = choices([{ name: 'a', reports_to: 'b' }, { name: 'b', reports_to: 'a' }], [], [], null);
  assert.deepEqual(looped.map((choice) => choice.key), ['*', '-']);
  assert.equal(looped[1]!.agents, 2);
});

test('the order of the workspace cards leaves out the cards that filter, in the wheel\'s own order', () => {
  const list = choices(
    [{ name: 'tim' }, { name: 'loose' }, { name: 'shop.main', project: 'shop', role: 'orchestrator' }],
    [
      { slug: 'studio', name: 'Studio', color: null, lead_agent: null, projects: [] },
      { slug: 'sales', name: 'Sales', color: null, lead_agent: null, projects: ['shop'] },
      { slug: 'lab', name: 'Lab', color: null, lead_agent: null, projects: [] },
    ],
    ['shop'],
  );
  assert.deepEqual(list.map((choice) => choice.key), [ALL_WORKSPACES_KEY, 'studio', 'sales', 'lab', NO_WORKSPACE_KEY]);
  assert.deepEqual(workspaceCardOrder(list), ['studio', 'sales', 'lab']);
  assert.deepEqual(workspaceCardOrder([]), []);
});

test('a card shows one face per project, its lead, the most recently active project first', () => {
  const agents = [
    { name: 'tim' },
    { name: 'pilot' },
    { name: 'api.main', project: 'api', role: 'orchestrator' },
    { name: 'api.coder', project: 'api', role: 'coder' },
    { name: 'api.reviewer', project: 'api', role: 'reviewer' },
    { name: 'web.coder', project: 'web', role: 'coder' },
    { name: 'web', project: 'web' },
    { name: 'docs.writer', project: 'docs', role: 'writer' },
    { name: 'docs.lead', project: 'docs', role: 'orchestrator' },
    { name: 'blog.writer', project: 'blog' },
    { name: 'shop.main', project: 'shop', role: 'orchestrator' },
  ];
  const workspaces = [
    { slug: 'client', name: 'Client', color: null, lead_agent: 'pilot', projects: ['api', 'web', 'docs', 'blog'] },
    { slug: 'sales', name: 'Sales', color: null, lead_agent: null, projects: ['shop'] },
  ];
  const projects = ['api', 'web', 'docs', 'blog', 'shop'];
  const activity = new Map([['docs', 300], ['api', 100], ['web', 200], ['shop', 400]]);
  const list = choices(agents, workspaces, projects, 'tim', activity);
  const client = list.find((choice) => choice.key === 'client')!;
  // Three projects with a lead, several agents each: one face each, by activity; `blog` has none and is skipped.
  assert.deepEqual(client.faces, ['docs.lead', 'web', 'api.main']);
  assert.equal(client.agents, 9, 'the count still counts every agent');
  assert.equal(client.members.length, 9);
  // Every workspace: the main agent first, then the lead of every project by activity.
  assert.deepEqual(list[0]!.faces, ['tim', 'shop.main', 'docs.lead', 'web', 'api.main']);
  assert.equal(list[0]!.agents, agents.length);
  // Without any activity known, the projects keep their order.
  const still = choices(agents, workspaces, projects, 'tim').find((choice) => choice.key === 'client')!;
  assert.deepEqual(still.faces, ['api.main', 'web', 'docs.lead']);
});
