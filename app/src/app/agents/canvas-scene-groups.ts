import type { AgentsCanvasScene } from '@/lib/agents-canvas-style';

/**
 * An agent with no project belongs to the workspace of whoever it reports
 * to, the main agent excepted: the scene only gives a workspace to project
 * agents and leads, so one hung under a lead by `reports_to` would otherwise
 * look like it belongs nowhere, and a workspace focus would dim it.
 */
export function sceneWorkspaceResolver(scene: AgentsCanvasScene): (id: string) => string | null {
  const byId = new Map(scene.nodes.map((node) => [node.id, node]));
  const hubOf = new Map(scene.workspaces.map((workspace) => [workspace.target, workspace.key]));
  const projectByKey = new Map(scene.projects.map((project) => [project.key, project]));
  const parentOf = new Map<string, string>();
  for (const link of scene.links) if (!parentOf.has(link.target)) parentOf.set(link.target, link.source);

  const resolved = new Map<string, string | null>();
  return function workspaceOf(id: string): string | null {
    if (resolved.has(id)) return resolved.get(id)!;
    resolved.set(id, null); // a cycle resolves to nothing
    const node = byId.get(id);
    let workspace: string | null = null;
    if (node && node.kind !== 'main') {
      if (hubOf.has(id)) workspace = hubOf.get(id)!;
      else if (node.project) workspace = projectByKey.get(node.project)?.workspace ?? null;
      else if (node.workspace) workspace = node.workspace;
      else {
        const parent = parentOf.get(id);
        workspace = parent ? workspaceOf(parent) : null;
      }
    }
    resolved.set(id, workspace);
    return workspace;
  };
}

/**
 * Workspaces nobody is in: no lead, and no agent in any of their projects.
 * Agents hidden under a fold count, a project without an agent does not.
 */
export function emptyWorkspaces(
  scene: AgentsCanvasScene,
  workspaceOf: (id: string) => string | null = sceneWorkspaceResolver(scene),
): Set<string> {
  const empty = new Set(scene.workspaces.map((workspace) => workspace.key));
  for (const node of scene.nodes) {
    if (node.kind !== 'agent') continue;
    const workspace = workspaceOf(node.id);
    if (workspace) empty.delete(workspace);
  }
  return empty;
}
