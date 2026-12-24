'use client';

/** How an agent shows in the Connectors space, and who holds a connector. */
import type { ReactElement } from 'react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { t } from '@/lib/i18n';
import type { AgentRef } from './model';

export function AgentFace({ agent }: { agent: AgentRef }): ReactElement {
  return <AgentAvatar identity={agentIdentity(agent, null)} size="sm" roleBadge={false} live={false} />;
}

/**
 * The agents holding a connector, overlapped, then their name or their count;
 * "All of Timon" when the server is given to every agent, those to come included.
 */
export function Holders({ agents, many, all = false }: { agents: readonly AgentRef[]; many: (count: number) => string; all?: boolean }): ReactElement | null {
  if (agents.length === 0 && !all) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground" data-connector-holders={all ? 'all' : 'agents'}>
      {agents.length > 0 && (
        <span aria-hidden className="flex shrink-0 -space-x-2">
          {agents.slice(0, 3).map((agent) => <AgentFace key={agent.name} agent={agent} />)}
        </span>
      )}
      <span className="truncate">
        {all ? t('connectorsSpace.access.all') : agents.length === 1 ? agentLabel(agents[0]!) : many(agents.length)}
      </span>
    </span>
  );
}
