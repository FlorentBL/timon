'use client';

import { FolderPlus, Layers, ListTodo, ListTree, MessageSquare, UserPlus, Users, type LucideIcon } from 'lucide-react';
import { AGENTS_ACTION_SLOT, useAgentsActionMenu, type AgentsAction } from '@/lib/agents-actions';
import { MenuActionItem } from '@/components/ui/menu-action-item';
import { renderSlotEntries, useSlotEntries } from '@/lib/plugin-host/render';
import { t } from '@/lib/i18n';

export function ProductAgentsActionMenu() {
  const menu = useAgentsActionMenu();
  const actions = useSlotEntries(AGENTS_ACTION_SLOT);
  const toolbar = useSlotEntries('agents.toolbar');
  if (!menu) return null;
  const legacy = toolbar.filter((entry) => !actions.some((action) => action.pluginId === entry.pluginId));
  const item = (action: AgentsAction, label: string, Icon: LucideIcon, className?: string) =>
    <MenuActionItem icon={<Icon />} onClick={() => menu.run(action)} className={className}>{t(label)}</MenuActionItem>;

  return <div className="space-y-1.5">
    <div role="group">
      {item('task', 'agentsPage.graph.newTask', ListTodo)}
      {item('agent', 'agentsPage.graph.newAgent', UserPlus)}
      {item('project', 'agentsActions.createProject', FolderPlus)}
      {item('workspace', 'agentsActions.createWorkspace', Layers)}
    </div>
    <div role="group">
      {menu.canOpenOrganization && item('organization', 'agentsPage.orgTitle', ListTree)}
      {item('mainChat', 'chatEntry.openMain', MessageSquare)}
      {item('mobileAgents', 'mobileAgentList.open', Users, 'md:hidden')}
    </div>
    {(actions.length > 0 || legacy.length > 0) && <div role="group">
      {renderSlotEntries(actions)}
      {legacy.length > 0 && <div role="group" data-slot-region="agents.toolbar">{renderSlotEntries(legacy)}</div>}
    </div>}
  </div>;
}
