'use client';

/**
 * The agents given one service of one account: a switch per agent. Saving
 * writes the `mcp_servers` of the agents whose answer changed, through the
 * agent's own config route (its guards, its respawn), and nothing else.
 */

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { googleApi } from './api';
import { agentsWithServer, assignableAgents, serverAssignments, type AgentEntry, type GoogleService } from './model';
import { serviceName } from './parts';

export function AgentsDialog({ open, service, email, serverId, agents, onOpenChange, onSaved }: {
  open: boolean;
  service: GoogleService;
  email: string;
  serverId: string;
  agents: readonly AgentEntry[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}): ReactElement {
  const list = useMemo(() => assignableAgents(agents), [agents]);
  // The emoji column only when one agent has an emoji: otherwise it is an empty indent.
  const withEmoji = list.some((a) => Boolean(a.emoji));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setChosen(new Set(agentsWithServer(list, serverId)));
  }, [open, list, serverId]);

  const toggle = (name: string, on: boolean) => setChosen((prev) => {
    const next = new Set(prev);
    if (on) next.add(name); else next.delete(name);
    return next;
  });

  const save = async () => {
    const changes = serverAssignments(list, serverId, chosen);
    setSaving(true);
    const failed: string[] = [];
    for (const change of changes) {
      try {
        await googleApi.setAgentServers(change.name, change.mcp_servers);
      } catch (err) {
        failed.push(`${change.name}: ${(err as Error).message}`);
      }
    }
    setSaving(false);
    if (failed.length > 0) toast.error(t('googleConnector.toast.agentsFailed', { error: failed.join(' · ').slice(0, 200) }));
    else if (changes.length > 0) toast.success(t('googleConnector.toast.agentsSaved', { service: serviceName(service) }));
    onSaved();
    if (failed.length === 0) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-md" data-google-agents={service}>
        <DialogHeader>
          {/* An address is long: the title wraps before the close button. */}
          <DialogTitle className="break-words pr-6">{t('googleConnector.agents.title', { service: serviceName(service), email })}</DialogTitle>
        </DialogHeader>
        {list.length === 0
          ? <p className="m-0 text-[13px] text-muted-foreground">{t('googleConnector.agents.noAgent')}</p>
          : (
            <div className="flex max-h-80 flex-col gap-0.5 overflow-auto rounded-xl bg-muted p-1">
              {list.map((agent) => (
                <label key={agent.name} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-background/60"
                  data-agent-choice={agent.name}>
                  {withEmoji ? <span aria-hidden className="w-5 shrink-0 text-center">{agent.emoji ?? ''}</span> : null}
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{agent.name}</span>
                  <Switch checked={chosen.has(agent.name)} disabled={saving} aria-label={agent.name}
                    onCheckedChange={(on) => toggle(agent.name, on)} />
                </label>
              ))}
            </div>
          )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t('common.cancel')}</Button>
          <Button type="button" onClick={() => void save()} disabled={saving || list.length === 0} data-google-agents-save>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
