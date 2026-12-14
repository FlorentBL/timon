'use client';

/**
 * A workspace's own menu on the Agents canvas, as a plugin entry reads it:
 * the workspace the menu was opened on, whether the canvas shows it alone,
 * and whether the account may manage workspaces. The entry is registered
 * once and painted for every workspace, so it reads the workspace from
 * context, never from props.
 */
import { createContext, useContext } from 'react';

export { AGENTS_WORKSPACE_MENU_SLOT } from '@/lib/plugin-host/slots';

export type AgentsWorkspaceMenu = {
  workspace: {
    slug: string;
    name: string;
    /** `#rrggbb`, or `null`: the theme's accent. */
    color: string | null;
    /** The agent that leads the workspace, if any. */
    lead: string | null;
    /** Slugs of the workspace's projects. */
    projects: readonly string[];
  };
  /** The canvas shows this workspace alone. */
  focused: boolean;
  /** The account may create, rename and recolour workspaces. */
  canManage: boolean;
};

export const AgentsWorkspaceMenuContext = createContext<AgentsWorkspaceMenu | null>(null);

/** The workspace an `agents.workspace.menu` entry is painted for; `null` outside that slot. */
export function useAgentsWorkspaceMenu(): AgentsWorkspaceMenu | null {
  return useContext(AgentsWorkspaceMenuContext);
}
