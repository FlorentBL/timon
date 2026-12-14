'use client';

import { createContext, useContext } from 'react';

export { AGENTS_ACTION_MENU_SLOT } from '@/lib/plugin-host/slots';
export const AGENTS_ACTION_SLOT = 'agents.action';
export const AGENTS_STRUCTURE_CHANGED_EVENT = 'timon:agents-structure-changed';

export type AgentsAction = 'task' | 'agent' | 'project' | 'workspace' | 'organization' | 'mainChat' | 'mobileAgents';

export type AgentsActionMenu = {
  open: boolean;
  run: (action: AgentsAction) => void;
  close: () => void;
  canOpenOrganization: boolean;
};

export const AgentsActionMenuContext = createContext<AgentsActionMenu | null>(null);

export function useAgentsActionMenu(): AgentsActionMenu | null {
  return useContext(AgentsActionMenuContext);
}

export const AgentsOrganizationContext = createContext<{ open: boolean; setOpen: (open: boolean) => void } | null>(null);
