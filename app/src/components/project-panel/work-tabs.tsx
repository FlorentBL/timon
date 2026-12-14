'use client';

/**
 * The Agents section of a project's panel: its agents, one row each. A click
 * on an agent opens its conversation (the mission it runs, else its chat),
 * and so does the chat icon at the end of its row. A project without agents
 * shows no section at all.
 */

import type { ReactElement } from 'react';
import { MessageSquare } from 'lucide-react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { ChatLink } from '@/components/chat/chat-link';
import { STATE_VISUALS } from '@/lib/agent-state';
import { chatHref } from '@/lib/chat-island-params';
import { t } from '@/lib/i18n';
import { resolveRole } from '@/lib/roles';
import { cn } from '@/lib/utils';
import { ATTENTION_DOT, ChatAction, PanelSection } from './panel-rows';
import type { ProjectSectionProps } from './project-tabs';

export function AgentsSection({ project, data, onClose }: ProjectSectionProps): ReactElement | null {
  if (!data.agents.length) return null;
  const missions = new Map(data.missions.map((m) => [m.name, m]));
  return (
    <PanelSection title={t('projectPanel.section.agents')}>
      {data.agents.map((agent) => {
        const identity = agentIdentity(agent, project ? { color: project.color || null, icon: project.icon || null } : null);
        const lead = agent.role === 'orchestrator' || agent.orchestrator === true;
        const role = lead ? t('projectPanel.orchestrator') : resolveRole(agent.role)?.label ?? t('projectPanel.noRole');
        const mission = missions.get(agent.name);
        const state = mission?.state;
        // Its conversation: the mission it runs now, else its own chat. Only a
        // mission that waits for someone is coloured; one at work stays neutral.
        const href = chatHref(agent.name, mission?.mission_id ?? null);
        const open = t('projectPanel.openChat', { name: identity.label });
        return (
          <div key={agent.name} data-project-agent={agent.name} className="flex min-w-0 items-center gap-1 pr-3">
            <ChatLink
              href={href}
              aria-label={open}
              onClick={onClose}
              data-project-agent-open=""
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 outline-none transition-colors hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AgentAvatar identity={identity} size="md" live={false} />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block truncate text-[13px] font-medium">{identity.label}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  {state && <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', state === 'needs_action' ? ATTENTION_DOT : 'bg-muted-foreground/60')} />}
                  <span className="truncate">{role} · {state ? t(STATE_VISUALS[state].labelKey) : t('projectPanel.idle')}</span>
                </span>
              </span>
            </ChatLink>
            <ChatAction href={href} label={open} onOpen={onClose}>
              <MessageSquare aria-hidden />
            </ChatAction>
          </div>
        );
      })}
    </PanelSection>
  );
}
