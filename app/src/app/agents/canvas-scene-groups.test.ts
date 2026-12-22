import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentsCanvasScene, CanvasNode } from '@/lib/agents-canvas-style';
import { emptyWorkspaces, sceneWorkspaceResolver } from './canvas-scene-groups';

function node(id: string, project: string | null, props: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id, name: id, kind: 'agent', project, workspace: null,
    state: 'idle', hidden: false, folded: false, hiddenCount: 0, pinned: false,
    ...props,
  };
}

const scene: AgentsCanvasScene = {
  nodes: [
    node('nova', null, { kind: 'main' }),
    node('atlas-lead', null, { workspace: 'atlas' }),
    node('maps.main', 'maps', { workspace: 'atlas' }),
    node('scout', null),
    node('deep', null, { hidden: true }),
    node('milo', null),
    node('loop-a', null),
    node('loop-b', null),
  ],
  links: [
    { source: 'atlas-lead', target: 'maps.main' },
    { source: 'atlas-lead', target: 'scout' },
    { source: 'scout', target: 'deep' },
    { source: 'nova', target: 'milo' },
    { source: 'loop-a', target: 'loop-b' },
    { source: 'loop-b', target: 'loop-a' },
  ],
  workspaces: [{ key: 'atlas', label: 'Atlas', color: null, target: 'atlas-lead' }],
  projects: [{ key: 'maps', label: 'Maps', icon: null, color: null, workspace: 'atlas', target: 'maps.main' }],
  workspace: null,
};

test('an agent without a project belongs to its manager\'s workspace, never through the main agent', () => {
  const workspaceOf = sceneWorkspaceResolver(scene);
  assert.equal(workspaceOf('atlas-lead'), 'atlas');
  assert.equal(workspaceOf('maps.main'), 'atlas');
  assert.equal(workspaceOf('scout'), 'atlas');
  // Hidden under a fold, it still belongs where it would show.
  assert.equal(workspaceOf('deep'), 'atlas');
  assert.equal(workspaceOf('milo'), null);
  assert.equal(workspaceOf('nova'), null);
  assert.equal(workspaceOf('loop-a'), null);
  assert.equal(workspaceOf('unknown'), null);
});

test('a workspace is empty when no agent stands in it, whatever its projects', () => {
  const workspaces = [
    ...scene.workspaces,
    { key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' },
    { key: 'solo', label: 'Solo', color: null, target: 'solo-lead' },
    { key: 'folded', label: 'Folded', color: null, target: 'workspace:folded' },
  ];
  const crowded: AgentsCanvasScene = {
    ...scene,
    nodes: [
      ...scene.nodes,
      node('workspace:lab', null, { kind: 'workspace', workspace: 'lab' }),
      // A lead alone in its workspace is still somebody in it.
      node('solo-lead', null, { workspace: 'solo' }),
      node('workspace:folded', null, { kind: 'workspace', workspace: 'folded' }),
      node('deep.main', 'deep', { hidden: true }),
    ],
    workspaces,
    projects: [
      ...scene.projects,
      // A project nobody works on does not fill its workspace.
      { key: 'ghost', label: 'Ghost', icon: null, color: null, workspace: 'lab', target: null },
      { key: 'deep', label: 'Deep', icon: null, color: null, workspace: 'folded', target: 'deep.main' },
    ],
  };
  assert.deepEqual([...emptyWorkspaces(crowded)], ['lab']);
  assert.deepEqual([...emptyWorkspaces({ ...crowded, nodes: [], links: [] })].sort(), ['atlas', 'folded', 'lab', 'solo']);
});

test('a project without a lead stands in its workspace through its own node, whoever hangs from it', () => {
  const withNode: AgentsCanvasScene = {
    ...scene,
    nodes: [
      ...scene.nodes,
      node('project:ops', 'ops', { kind: 'project' }),
      node('ops.coder', 'ops'),
    ],
    links: [...scene.links, { source: 'atlas-lead', target: 'project:ops' }, { source: 'project:ops', target: 'ops.coder' }],
    projects: [...scene.projects, { key: 'ops', label: 'Ops', icon: null, color: null, workspace: 'atlas', target: 'project:ops' }],
  };
  const workspaceOf = sceneWorkspaceResolver(withNode);
  assert.equal(workspaceOf('project:ops'), 'atlas');
  assert.equal(workspaceOf('ops.coder'), 'atlas');
  // The node is a grouping, not somebody: alone in a workspace it leaves it empty.
  const lonely: AgentsCanvasScene = {
    ...withNode,
    nodes: [node('project:far', 'far', { kind: 'project' })],
    links: [],
    workspaces: [{ key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' }],
    projects: [{ key: 'far', label: 'Far', icon: null, color: null, workspace: 'lab', target: 'project:far' }],
  };
  assert.deepEqual([...emptyWorkspaces(lonely)], ['lab']);
});
