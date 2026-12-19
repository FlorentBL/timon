'use client';

import { useState } from 'react';
import { Check, ChevronDown, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { agentLabel } from '@/lib/agent-label';
import { apiErrorMessage } from '@/lib/api-error';
import { reportsOutsideProject, resolveHierarchy, type HierarchyWorkspace, type Parent } from '@/lib/hierarchy';
import { t } from '@/lib/i18n';
import { compareText } from '@/lib/intl';
import { mainAgentOf } from '@/lib/main-agent';
import { MENU_DIMMED } from '@/lib/menu-colours';
import { FramedFace } from '@/plugins-client/agent-chat/agent-avatar';
import { agentFace, type KnownProject } from '@/plugins-client/agent-chat/use-agents';
import type { OrchestrationRosterEntry } from './orchestration-section';

export type ReportingRosterEntry = OrchestrationRosterEntry & { display_name?: string | null; main?: boolean };

/** Where an agent hangs on the canvas, and why: what the editor shows of its `reports_to`. */
export type ReportingLineState = {
  /** The manager set by hand, when it names an existing agent. */
  explicit: string | null;
  /** Where the agent would hang without it. */
  fallback: Parent;
  /** The hand-set manager when it sits outside the agent's project. */
  outside: string | null;
};

/** Read with the canvas's own rule (`resolveHierarchy`), so both say the same. */
export function reportingLineOf(
  name: string,
  roster: readonly ReportingRosterEntry[],
  poles: readonly HierarchyWorkspace[],
): ReportingLineState | null {
  const self = roster.find((a) => a.name === name);
  if (!self) return null;
  const main = mainAgentOf(roster, poles.map((p) => p.lead_agent));
  const explicit = self.reports_to && self.reports_to !== name && roster.some((a) => a.name === self.reports_to) ? self.reports_to : null;
  const unset = roster.map((a) => (a.name === name ? { ...a, reports_to: null } : a));
  const fallback = resolveHierarchy(unset, poles, main).parentOf.get(name) ?? null;
  return { explicit, fallback, outside: reportsOutsideProject(self, roster) };
}

async function writeReportsTo(agent: string, manager: string | null): Promise<string | null> {
  try {
    const res = await fetch(`/api/ui/agents/${encodeURIComponent(agent)}/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reports_to: manager }),
    });
    if (res.ok) return null;
    return apiErrorMessage(await res.json().catch(() => ({})), res.statusText || { status: res.status });
  } catch (e) {
    return (e as Error).message;
  }
}

export function ReportingLine({ agent, roster, poles, projects = [], onChanged }: {
  agent: string;
  roster: readonly ReportingRosterEntry[];
  poles: readonly HierarchyWorkspace[];
  projects?: readonly KnownProject[];
  /** After a write the daemon accepted: the host reloads the agents. */
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const state = reportingLineOf(agent, roster, poles);
  if (!state) return null;

  const labelOf = (name: string) => {
    const a = roster.find((x) => x.name === name);
    return a ? agentLabel(a) : name;
  };
  const { fallback } = state;
  const fallbackText = !fallback
    ? t('orchestration.reportsTo.defaultTop')
    : fallback.kind === 'agent'
      ? t('orchestration.reportsTo.default', { name: labelOf(fallback.id) })
      : fallback.kind === 'project'
        ? t('orchestration.reportsTo.defaultProject', { name: projects.find((p) => p.slug.toLowerCase() === fallback.slug)?.name || fallback.slug })
        : t('orchestration.reportsTo.defaultPole', { name: poles.find((p) => p.slug === fallback.slug)?.name ?? fallback.slug });
  const shown = state.explicit;

  const pick = async (manager: string | null) => {
    setBusy(true);
    const error = await writeReportsTo(agent, manager);
    setBusy(false);
    setQuery('');
    if (error) { toast.error(t('orchestration.reportsTo.failed', { reason: error })); return; }
    toast.success(manager
      ? t('orchestration.reportsTo.saved', { agent: labelOf(agent), manager: labelOf(manager) })
      : t('orchestration.reportsTo.savedDefault', { agent: labelOf(agent) }));
    onChanged?.();
  };

  const q = query.trim().toLowerCase();
  const choices = roster
    .filter((a) => a.name !== agent)
    .filter((a) => !q || [agentLabel(a), a.name, a.project, a.role].some((v) => v?.toLowerCase().includes(q)))
    .sort((a, b) => compareText(agentLabel(a), agentLabel(b)));

  return (
    <div data-reporting-line className="flex flex-col gap-1.5">
      <span className="text-[11.5px] font-medium text-muted-foreground">{t('orchestration.reportsTo.label')}</span>
      <div className="flex flex-col gap-2 rounded-lg bg-muted/30 px-3 py-2.5">
        <div className="flex items-center gap-3">
          {shown && <FramedFace visage={agentFace(shown, roster, projects)} className="size-7" glyphClassName="text-[11px]" />}
          <span className="flex min-w-0 flex-1 flex-col">
            <span data-reporting-line-value className="truncate text-[12.5px] font-medium">
              {shown ? labelOf(shown) : fallbackText}
            </span>
            {shown && <span className="truncate text-[11px] text-muted-foreground">{fallbackText}</span>}
          </span>
          <DropdownMenu onOpenChange={(open) => { if (!open) setQuery(''); }}>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline" disabled={busy} data-reporting-line-change>
                {t('orchestration.reportsTo.change')}
                <ChevronDown className="size-3.5" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem data-reporting-line-default disabled={!shown} onSelect={() => void pick(null)}>
                <span className="truncate">{t('orchestration.reportsTo.reset')}</span>
              </DropdownMenuItem>
              <input
                aria-label={t('orchestration.reportsTo.search')}
                placeholder={t('orchestration.reportsTo.search')}
                onKeyDown={(e) => { if (e.key.length === 1 || e.key === ' ') e.stopPropagation(); }}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="my-1 h-8 w-full rounded border border-input bg-card px-2 text-[12.5px] [@media_(pointer:coarse)]:text-[16px]"
              />
              <div className="max-h-64 overflow-y-auto">
                {choices.length === 0 && <p className="px-2 py-1.5 text-[12px] text-muted-foreground">{t('orchestration.reportsTo.noMatch')}</p>}
                {choices.map((a) => (
                  <DropdownMenuItem key={a.name} data-reporting-line-option={a.name} onSelect={() => { if (a.name !== shown) void pick(a.name); }}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{agentLabel(a)}</span>
                      {a.project && <span className={`truncate text-[11px] ${MENU_DIMMED}`}>{a.project}</span>}
                    </span>
                    {a.name === shown && <Check className="size-3.5 shrink-0" aria-hidden />}
                  </DropdownMenuItem>
                ))}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {state.outside && (
          <div role="note" data-reporting-line-outside className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-amber-500/10 px-2.5 py-2 text-[12px] text-amber-900 dark:text-amber-200">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{t('orchestration.reportsTo.outside', { name: labelOf(state.outside) })}</span>
            <Button type="button" size="sm" variant="ghost" className="h-7" disabled={busy} data-reporting-line-reset onClick={() => void pick(null)}>
              {t('orchestration.reportsTo.reset')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
