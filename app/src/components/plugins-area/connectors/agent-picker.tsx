'use client';

/** One line per agent: who it is, and the control that gives or takes the server. */
import type { ReactElement, ReactNode } from 'react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { agentLabel } from '@/lib/agent-display-name-rule';
import type { AgentRef } from './model';

export function AgentFace({ agent, size = 'sm' }: { agent: AgentRef; size?: 'sm' | 'md' }): ReactElement {
  return <AgentAvatar identity={agentIdentity(agent, null)} size={size} roleBadge={false} live={false} />;
}

export function AgentLines({ agents, control }: {
  agents: readonly AgentRef[];
  control: (agent: AgentRef, labelId: string) => ReactNode;
}): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {agents.map((agent) => {
        const labelId = `connector-agent-${agent.name}`;
        return (
          <li key={agent.name}>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 hover:bg-muted/70" data-agent-choice={agent.name}>
              <AgentFace agent={agent} />
              <span id={labelId} className="min-w-0 flex-1 truncate text-[14px] font-medium">{agentLabel(agent)}</span>
              {control(agent, labelId)}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** The agents holding a connector, overlapped, then their name or their count. */
export function Holders({ agents, many }: { agents: readonly AgentRef[]; many: (count: number) => string }): ReactElement | null {
  if (agents.length === 0) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground" data-connector-holders>
      <span aria-hidden className="flex shrink-0 -space-x-2">
        {agents.slice(0, 3).map((agent) => <AgentFace key={agent.name} agent={agent} />)}
      </span>
      <span className="truncate">{agents.length === 1 ? agentLabel(agents[0]!) : many(agents.length)}</span>
    </span>
  );
}
