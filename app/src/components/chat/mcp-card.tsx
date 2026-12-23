'use client';

import Link from 'next/link';
import { Settings2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import { t as i18n } from '@/lib/i18n';
import { widgetButtonClass } from '@/components/widget-toolbar';
import { accountConnectorsBlocked, type AccountConnectorsState } from '@/lib/account-connectors';
import { Switch } from '@/components/ui/switch';
import type { Agent, McpItem } from './chat-types';

/**
 * The MCP servers attached to the agent — extracted verbatim from
 * `MissionInfoPanel`, with the "manage" link moved into the body as for the
 * skills.
 */
export function McpCard({
  agent,
  allMcp,
  account,
  read,
  onToggleMcp,
  onToggleNoAccountConnectors,
}: {
  agent: Agent;
  allMcp: McpItem[];
  /** The global switch: it holds whatever the agent's own setting says. */
  account?: AccountConnectorsState;
  /** The servers are read once the card shows: until that read is done, an
   *  empty list says nothing about the servers. */
  read: boolean;
  onToggleMcp: (id: string) => void;
  onToggleNoAccountConnectors: (next: boolean) => void;
}) {
  const activeMcp = new Set(agent.mcp_servers || []);
  const excludedMcp = new Set(agent.excluded_mcp_servers || []);
  const blocked = accountConnectorsBlocked(account);
  const sealed = blocked || agent.no_account_connectors === true;

  return (
    <div className="px-3 pb-3">
      <div className="flex h-9 items-center justify-end gap-2">
        {/* Removed from Timon: nothing is left to say about them here. */}
        {account?.policy !== 'removed' && (
          <label className="mr-auto flex min-w-0 items-center gap-2 text-[12px] text-foreground">
            <Switch
              checked={sealed}
              disabled={blocked}
              onCheckedChange={onToggleNoAccountConnectors}
              aria-label={i18n('chatCards.mcpNoAccountConnectors')}
            />
            <span className="truncate">{i18n('chatCards.mcpNoAccountConnectors')}</span>
          </label>
        )}
        <Link
          prefetch={false}
          href="/plugins/connectors"
          title={i18n('widgets.manage')}
          aria-label={i18n('widgets.manage')}
          className={widgetButtonClass({ iconOnly: true })}
        >
          <Settings2 className="size-3.5" />
        </Link>
      </div>
      {blocked && account?.policy === 'blocked' && (
        <p className="mb-2 text-[11.5px] text-muted-foreground">{i18n('chatCards.mcpAccountConnectorsBlocked')}</p>
      )}
      {allMcp.length === 0 && !read ? (
        <p role="status" className="text-[11.5px] text-muted-foreground/70">{i18n('common.loading')}</p>
      ) : allMcp.length === 0 ? (
        <p className="text-[11.5px] text-muted-foreground/70">
          {i18n('chatCards.mcpEmpty')}{' '}
          <Link prefetch={false} href="/plugins/connectors" className="text-primary">
            {/* i18n-exempt: route path */}
            /plugins/connectors
          </Link>
          .
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {allMcp.map((m) => {
            const isExternal = m.source === 'claude_ai' || m.transport_type === 'external';
            // Externals are enabled by default; "on" means not in the
            // exclusion set. TIMON-managed are off by default; "on" means
            // explicitly listed in mcp_servers.
            const sealedOff = sealed && m.source === 'claude_ai';
            const on = isExternal ? !sealedOff && !excludedMcp.has(m.id) : activeMcp.has(m.id);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onToggleMcp(m.id)}
                disabled={sealedOff}
                title={
                  isExternal
                    ? `${i18n(`mcpPage.external.${m.source === 'claude_ai' ? 'claudeAi' : 'claudeCli'}.badge`)} · ${i18n('mcpPage.toolCount', { count: m.tools_count })} · ${i18n('chatCards.mcpExternalToggle')}`
                    : `${m.transport_type} · ${i18n('mcpPage.toolCount', { count: m.tools_count })}`
                }
                className={cn(
                  'rounded-md border px-2 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                  isExternal && 'border-dashed',
                  on
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground',
                )}
              >
                {m.name || m.id}
                <span className="ml-1.5 text-[9.5px] opacity-70">
                  ({m.tools_count})
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
