'use client';

/**
 * The project's optional token budget, beside what it consumed: the figure
 * against the cap, and for who may change the project's settings a form to set,
 * change or remove it. Read and written through `/api/ui/projects/:slug/budget`.
 */

import { useState, type FormEvent, type ReactElement } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { responseErrorText } from '@/lib/permission-refusal';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ATTENTION_TEXT, IconAction, PanelRow } from './panel-rows';

export type BudgetPeriod = 'day' | 'week';
export type BudgetView = {
  budget: { tokens: number; period: BudgetPeriod } | null;
  used: number | null;
  reached: boolean;
};

export const budgetUrl = (slug: string): string => `/api/ui/projects/${encodeURIComponent(slug)}/budget`;

/** A typed amount as a whole number of tokens, or null: "2 000 000" and "2,000,000" read alike. */
export function parseTokens(text: string): number | null {
  const digits = text.replace(/[\s,._']/g, '');
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function BudgetRow({ slug, view, canEdit, onChange }: {
  slug: string;
  view: BudgetView;
  canEdit: boolean;
  onChange: (view: BudgetView) => void;
}): ReactElement {
  const [editing, setEditing] = useState(false);
  const [tokens, setTokens] = useState('');
  const [period, setPeriod] = useState<BudgetPeriod>('week');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = () => {
    setTokens(view.budget ? String(view.budget.tokens) : '');
    setPeriod(view.budget?.period ?? 'week');
    setError(null);
    setEditing(true);
  };

  async function write(method: 'PUT' | 'DELETE', body?: unknown): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(budgetUrl(slug), {
        method,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setError(responseErrorText(json, t('projectPanel.budget.failed')));
        return;
      }
      onChange(json as BudgetView);
      setEditing(false);
    } catch {
      setError(t('projectPanel.budget.failed'));
    } finally {
      setBusy(false);
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const n = parseTokens(tokens);
    if (n === null) { setError(t('projectPanel.budget.invalid')); return; }
    void write('PUT', { tokens: n, period });
  };

  const status = !view.budget
    ? t('projectPanel.budget.none')
    : (
      <span className={cn(view.reached && ATTENTION_TEXT)}>
        {t(`projectPanel.budget.used.${view.budget.period}`, { used: view.used ?? 0, budget: view.budget.tokens })}
        {view.reached ? ` · ${t('projectPanel.budget.reached')}` : ''}
      </span>
    );

  return (
    <PanelRow
      data-project-budget={view.budget ? view.budget.period : 'none'}
      title={<span className="truncate">{t('projectPanel.budget.title')}</span>}
      status={status}
      action={canEdit && !editing ? (
        <IconAction label={t('projectPanel.budget.edit')} onClick={open} data-project-budget-edit="">
          <Pencil aria-hidden />
        </IconAction>
      ) : null}
    >
      {editing ? (
        <form onSubmit={submit} className="space-y-2" data-project-budget-form="">
          <div className="flex gap-2">
            <Input
              value={tokens}
              onChange={(e) => setTokens(e.target.value)}
              inputMode="numeric"
              aria-label={t('projectPanel.budget.tokens')}
              placeholder={t('projectPanel.budget.tokens')}
              className="h-8 min-w-0 flex-1"
              autoFocus
            />
            <Select value={period} onValueChange={(v) => setPeriod(v as BudgetPeriod)}>
              <SelectTrigger aria-label={t('projectPanel.usage.period.label')} className="h-8 w-auto gap-1.5 px-2 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">{t('projectPanel.budget.period.day')}</SelectItem>
                <SelectItem value="week">{t('projectPanel.budget.period.week')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {error ? <p role="alert" className="m-0 text-xs text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            {view.budget ? (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { void write('DELETE'); }}>
                {t('projectPanel.budget.remove')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>{t('projectPanel.budget.save')}</Button>
          </div>
        </form>
      ) : null}
    </PanelRow>
  );
}
