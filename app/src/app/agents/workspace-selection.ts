import { AGENTS_ROUTE, AGENTS_VIEW_PARAM } from '@/lib/agents-views';
import { ALL_WORKSPACES_KEY, NO_WORKSPACE_KEY } from '@/lib/agents-workspace-selector';

export const WORKSPACE_PARAM = 'workspace';
// These values cannot be workspace slugs. A workspace can be named "All".
export const ALL_WORKSPACES = ALL_WORKSPACES_KEY;
export const NO_WORKSPACE = NO_WORKSPACE_KEY;

export function workspaceCanvasHref(workspace: string): string {
  const params = new URLSearchParams({ [AGENTS_VIEW_PARAM]: 'canvas', [WORKSPACE_PARAM]: workspace });
  return `${AGENTS_ROUTE}?${params}`;
}

export function isInWorkspace(memberWorkspace: string | null | undefined, selection: string): boolean {
  return (memberWorkspace ?? NO_WORKSPACE) === selection;
}
