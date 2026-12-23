'use client';

import { useState } from 'react';
import { ArrowLeft, ChevronsDownUp, ChevronsUpDown, CircleUserRound, Copy, FolderInput, Layers, LocateFixed, MessageSquare, Network, Settings2, Shapes, Trash2 } from 'lucide-react';
import { openAgentEditor } from '@/components/agent-editor/agent-editor-modal';
import { deleteAgentAfterConfirm } from '@/components/agent-editor/delete-agent';
import { useCan } from '@/hooks/use-me';
import { ChatLink } from '@/components/chat/chat-link';
import { chatHref } from '@/lib/chat-island-params';
import { projectNodeId, type Hierarchy } from '@/lib/hierarchy';
import { t } from '@/lib/i18n';
import { agentLabel } from '@/lib/agent-label';
import type { FoldInfo, PoleRecord } from './agents-client';
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu';
import { AgentMenuActions, AgentPointerMenu } from '@/components/agent-editor/agent-menu';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { WorkspaceMenuItems, type WorkspaceMenuHost } from './workspace-menu';

export type MenuTarget = { id: string; x: number; y: number };

const PROJECT_NODE_PREFIX = projectNodeId('');

type Agent = { name: string; display_name?: string | null; role?: string | null; project?: string | null };

/** Right-click menu of a graph node (or of a row of the Organization tree). */
export function NodeMenu({ target, agents, poles, hierarchy, mainAgent, fold, pinned, workspaceMenu, projectLabel, onClose, onReportsTo, onMovePole, onEditPole, onDuplicate, onRename, onToggleFold, onResetPosition }: {
  target: MenuTarget;
  agents: readonly Agent[];
  poles: readonly PoleRecord[];
  hierarchy: Hierarchy;
  /** The main orchestrator, which the daemon refuses to delete. */
  mainAgent?: string | null;
  /** Null for a node without sub-agents, or outside the graph. */
  fold?: FoldInfo | null;
  /** The node was moved by hand on the graph. */
  pinned?: boolean;
  /** The canvas's side of a workspace's own menu; absent outside the canvas (the Organization tree's tests). */
  workspaceMenu?: (pole: PoleRecord) => WorkspaceMenuHost;
  /** The name a project's grouping node (a project without a lead) wears; the slug when absent. */
  projectLabel?: (slug: string) => string;
  onClose: () => void;
  onReportsTo: (agent: string, manager: string | null) => void;
  onMovePole: (agent: string, project: string, pole: PoleRecord | null) => void;
  onEditPole: (pole: PoleRecord) => void;
  onDuplicate: (agent: string) => void;
  onRename?: (agent: string) => void;
  onToggleFold?: () => void;
  onResetPosition?: () => void;
}) {
  const [mode, setMode] = useState<'root' | 'reports' | 'pole' | 'workspace'>('root');
  // The agent's face is its config: only an account that may edit agents gets the entry.
  const canEditAgents = useCan('agents:manage') === true;
  const [query, setQuery] = useState('');

  const poleSlug = target.id.startsWith('workspace:') ? target.id.slice('workspace:'.length) : hierarchy.workspaceOfLead.get(target.id) ?? null;
  const pole = poleSlug ? poles.find((p) => p.slug === poleSlug) ?? null : null;
  const agent = agents.find((a) => a.name === target.id) ?? null;
  const project = agent?.project ?? null;
  const leadsProject = !!project && hierarchy.leadOfProject.get(project.toLowerCase()) === agent?.name;
  // Offered only where the daemon would accept it: deleting takes
  // agents:manage, and the main orchestrator's seat must be handed over first.
  const canDelete = !!agent && canEditAgents && agent.name.toLowerCase() !== mainAgent?.toLowerCase();

  const q = query.trim().toLowerCase();
  const back = (
    <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setMode('root'); setQuery(''); }}>
      <ArrowLeft />{t('agentsPage.menuBack')}
    </DropdownMenuItem>
  );
  const editPole = pole && (
    <DropdownMenuItem onSelect={() => onEditPole(pole)}>
      <Shapes />{t('agentsPage.editPoleNamed', { name: pole.name })}
    </DropdownMenuItem>
  );
  const workspaceItems = pole && workspaceMenu ? <WorkspaceMenuItems pole={pole} {...workspaceMenu(pole)} /> : null;

  const picker = (entries: Array<{ key: string; label: string; onPick: () => void }>) => (
    <>
      {back}
      <input
        autoFocus
        onKeyDown={(e) => { if (e.key.length === 1 || e.key === ' ') e.stopPropagation(); }}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('agentsPage.menuSearch')}
        className="my-1 h-8 w-full rounded border border-input bg-card px-2 text-[12.5px] [@media_(pointer:coarse)]:text-[16px]"
      />
      <div className="max-h-64 overflow-y-auto">
        {entries.filter((e) => !q || e.label.toLowerCase().includes(q)).map((e) => (
          <DropdownMenuItem key={e.key} onSelect={e.onPick}>
            <span className="truncate">{e.label}</span>
          </DropdownMenuItem>
        ))}
      </div>
    </>
  );

  // A lead's menu switched to its workspace names the workspace; otherwise the agent, by the name people read.
  const namesWorkspace = !!pole && (!agent || mode === 'workspace');
  const groupedProject = target.id.startsWith(PROJECT_NODE_PREFIX) ? target.id.slice(PROJECT_NODE_PREFIX.length) : null;
  const label = namesWorkspace ? pole.name : agent ? agentLabel(agent) : groupedProject ? projectLabel?.(groupedProject) ?? groupedProject : target.id;
  return (
    <AgentPointerMenu x={target.x} y={target.y} label={label} onClose={onClose}>
      <DropdownMenuLabel className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">
        <span className="flex items-center gap-1.5">
          {namesWorkspace && pole.logo && <WorkspaceLogo src={pole.logo} className="size-4" />}
          <span className="block min-w-0 truncate">{label}</span>
        </span>
        {/* The identifier, under the name the user gave: it is what a message or a task addresses. */}
        {agent && !namesWorkspace && label !== agent.name && (
          <span data-menu-agent-identifier className="block truncate text-[10.5px] font-normal text-muted-foreground/80">{agent.name}</span>
        )}
      </DropdownMenuLabel>
      {mode === 'root' && (
        <>
          {agent && (
            <>
              <DropdownMenuItem asChild>
                <ChatLink href={chatHref(agent.name)}>
                  <MessageSquare />{t('agentsPage.menuChat')}
                </ChatLink>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openAgentEditor({ agent: agent.name })}>
                <Settings2 />{t('agentsPage.menuConfigure')}
              </DropdownMenuItem>
              {canEditAgents && (
                <DropdownMenuItem data-menu-change-avatar onSelect={() => openAgentEditor({ agent: agent.name, tab: 'avatar' })}>
                  <CircleUserRound />{t('agentsPage.menuChangeAvatar')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => onDuplicate(agent.name)}>
                <Copy />{t('agentsPage.menuDuplicate')}
              </DropdownMenuItem>
              <AgentMenuActions agent={{ name: agent.name, role: agent.role ?? null }} onRename={onRename} />
              <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setMode('reports'); }}>
                <Network />{t('agentsPage.menuReportsTo')}
              </DropdownMenuItem>
              {leadsProject && (
                <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setMode('pole'); }}>
                  <FolderInput />{t('agentsPage.menuMovePole')}
                </DropdownMenuItem>
              )}
            </>
          )}
          {/* A grouping node is its workspace: the workspace's menu is the node's. */}
          {!agent && workspaceItems}
          {fold && onToggleFold && (
            <DropdownMenuItem onSelect={onToggleFold}>
              {fold.folded
                ? <><ChevronsUpDown />{t('agentsPage.menuUnfold')}</>
                : <><ChevronsDownUp />{t('agentsPage.menuFold')}</>}
            </DropdownMenuItem>
          )}
          {pinned && onResetPosition && (
            <DropdownMenuItem onSelect={onResetPosition}>
              <LocateFixed />{t('agentsPage.menuResetPosition')}
            </DropdownMenuItem>
          )}
          {/* A lead agent's node is both: the workspace's menu opens from the agent's. */}
          {agent && pole && workspaceItems
            ? (
              <DropdownMenuItem data-menu-workspace onSelect={(e) => { e.preventDefault(); setMode('workspace'); }}>
                <Layers />{t('agentsPage.menuWorkspace', { name: pole.name })}
              </DropdownMenuItem>
            )
            : editPole}
          {/* Last, set apart by a gap: the one entry that removes something. */}
          {canDelete && agent && (
            <DropdownMenuItem
              className="mt-1 text-destructive focus:bg-destructive/10 focus:text-destructive"
              data-menu-delete-agent
              onSelect={() => { void deleteAgentAfterConfirm(agent.name, { label: agentLabel(agent) }); }}
            >
              <Trash2 />{t('agentsPage.menuDelete')}
            </DropdownMenuItem>
          )}
        </>
      )}
      {mode === 'workspace' && <>{back}{workspaceItems}{editPole}</>}
      {mode === 'reports' && agent && picker([
        { key: '', label: t('agentsPage.menuDefault'), onPick: () => onReportsTo(agent.name, null) },
        ...agents
          .filter((a) => a.name !== agent.name)
          .map((a) => ({ key: a.name, label: agentLabel(a), onPick: () => onReportsTo(agent.name, a.name) })),
      ])}
      {mode === 'pole' && agent && project && picker([
        { key: '', label: t('agentsPage.menuNoPole'), onPick: () => onMovePole(agent.name, project, null) },
        ...poles.map((p) => ({ key: p.slug, label: p.name, onPick: () => onMovePole(agent.name, project, p) })),
      ])}
    </AgentPointerMenu>
  );
}
