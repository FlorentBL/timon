'use client';

/**
 * What the project consumed: the tokens its missions spent, per backend and
 * per account, over a period the person picks (7 days to begin with). Read
 * from `/api/ui/projects/:slug/usage`, the figure `timon project usage` prints.
 * Below it, the project's optional token budget (`budget-row.tsx`).
 * Nothing shows while the project has spent nothing in the period, the default
 * period is open, no budget is set and the person could not set one: a row
 * saying "0 tokens" tells nothing.
 */

import { useEffect, useState, type ReactElement } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAccess } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { BudgetRow, budgetUrl, type BudgetView } from './budget-row';
import { PanelRow, PanelSection } from './panel-rows';
import type { ProjectSectionProps } from './project-tabs';

export type UsageRow = {
  backend: string;
  account: string | null;
  account_name: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  turns: number;
};

type UsageResponse = { rows: UsageRow[] };

export const USAGE_PERIODS = ['24h', '7d', '30d'] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const DEFAULT_USAGE_PERIOD: UsagePeriod = '7d';

/** The cache is reported apart: nothing to say when the backend recorded none. */
export function usageCacheTokens(row: Pick<UsageRow, 'cache_read_tokens' | 'cache_creation_tokens'>): number {
  return row.cache_read_tokens + row.cache_creation_tokens;
}

export function UsageSection({ slug }: ProjectSectionProps): ReactElement | null {
  const [period, setPeriod] = useState<UsagePeriod>(DEFAULT_USAGE_PERIOD);
  const [rows, setRows] = useState<UsageRow[] | null>(null);

  // Null while unread, or when the daemon refuses it: then nothing is shown of it.
  const [budget, setBudget] = useState<{ slug: string; view: BudgetView } | null>(null);
  const canEdit = useAccess('projects:manage').allowed;

  useEffect(() => {
    if (!slug) return;
    const abort = new AbortController();
    setBudget(null);
    fetch(budgetUrl(slug), { cache: 'no-store', signal: abort.signal })
      .then((r) => (r.ok ? (r.json() as Promise<BudgetView>) : null))
      .then((view) => { if (!abort.signal.aborted && view) setBudget({ slug, view }); })
      .catch(() => { /* the consumption still shows */ });
    return () => abort.abort();
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    const abort = new AbortController();
    setRows(null);
    fetch(`/api/ui/projects/${encodeURIComponent(slug)}/usage?since=${period}`, { cache: 'no-store', signal: abort.signal })
      .then((r) => (r.ok ? (r.json() as Promise<UsageResponse>) : null))
      .then((body) => { if (!abort.signal.aborted) setRows(body?.rows ?? []); })
      .catch(() => { if (!abort.signal.aborted) setRows([]); });
    return () => abort.abort();
  }, [slug, period]);

  const shownBudget = budget && budget.slug === slug && (canEdit || budget.view.budget) ? budget.view : null;

  // Hidden for a project that spent nothing over the default period; once the person
  // changed the period the section stays, or the selector would vanish under them.
  if (!slug || (rows !== null && rows.length === 0 && period === DEFAULT_USAGE_PERIOD && !shownBudget)) return null;

  const periodLabel = (p: UsagePeriod) => t(`projectPanel.usage.period.${p}`);
  const picker = (
    <Select value={period} onValueChange={(v) => setPeriod(v as UsagePeriod)}>
      <SelectTrigger aria-label={t('projectPanel.usage.period.label')} className="h-7 w-auto gap-1.5 px-2 text-xs" data-project-usage-period="">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {USAGE_PERIODS.map((p) => <SelectItem key={p} value={p}>{periodLabel(p)}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <PanelSection title={t('projectPanel.usage.title')} actions={picker}>
      {rows === null ? null : rows.length === 0 ? (
        <PanelRow title={<span className="text-muted-foreground">{t('projectPanel.usage.none')}</span>} />
      ) : rows.map((row) => {
        const cache = usageCacheTokens(row);
        return (
          <PanelRow
            key={`${row.backend}:${row.account ?? ''}`}
            data-project-usage={row.backend}
            title={<span className="truncate">{row.account_name ? `${row.backend} · ${row.account_name}` : row.backend}</span>}
            status={cache > 0
              ? t('projectPanel.usage.tokensWithCache', { input: row.input_tokens, output: row.output_tokens, cache })
              : t('projectPanel.usage.tokens', { input: row.input_tokens, output: row.output_tokens })}
          />
        );
      })}
      {shownBudget ? (
        <BudgetRow
          key={slug}
          slug={slug}
          view={shownBudget}
          canEdit={canEdit}
          onChange={(view) => setBudget({ slug, view })}
        />
      ) : null}
    </PanelSection>
  );
}
