'use client';

/**
 * The sheet of one automation: When / If / Then in plain words, what needs a
 * look, every action as a visible button (nothing waits for a hover), and its
 * last runs.
 */

import { useEffect, useState } from 'react';
import { ArrowLeft, Copy, History, KeyRound, Pencil, Play, Trash2, Workflow } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { formatDateTime, formatRelativeTime } from '@/lib/intl';
import { cn } from '@/lib/utils';
import { requestJson, triggerApi } from './api';
import { actionDetail, actionText, attentionText, eventLabel, scheduleText } from './automation-text';
import type { Automation } from './automations';
import { ACTION_ICON, SourceTile } from './automation-list';
import { hookUrl, isScriptRun, type Delivery, type EventConfig, type Filter, type FilterLeaf, type WebhookConfig } from './model';

export type SheetHandlers = {
  onBack: () => void;
  onEdit: (item: Automation) => void;
  onToggle: (item: Automation) => void;
  onDelete: (item: Automation) => void;
  onTest: (item: Automation) => void;
  onJournal: (item: Automation) => void;
  onRotate: (item: Automation) => void;
  onRotateOutbound: (item: Automation) => void;
  onReapprove: (item: Automation) => void;
  onConvert: ((item: Automation) => void) | null;
  onCopyUrl: (url: string) => void;
};

function value(leaf: FilterLeaf): string {
  if ('values' in leaf) return leaf.values.map((v) => JSON.stringify(v)).join(', ');
  if ('pattern' in leaf) return `/${leaf.pattern}/${leaf.flags ?? ''}`;
  if ('value' in leaf) return typeof leaf.value === 'string' ? `"${leaf.value}"` : String(leaf.value);
  return '';
}

function leafText(leaf: FilterLeaf): string {
  return `${leaf.path} ${t(`triggersPage.editor.ops.${leaf.op}`)} ${value(leaf)}`.trim();
}

const isLeaf = (f: Filter): f is FilterLeaf => 'op' in f;

/** A filter the simple form could have written, as lines; null for a deeper one. */
function filterLines(filter: Filter): { any: boolean; lines: string[] } | null {
  if (isLeaf(filter)) return { any: false, lines: [leafText(filter)] };
  if ('all' in filter && filter.all.every(isLeaf)) return { any: false, lines: filter.all.map(leafText) };
  if ('any' in filter && filter.any.every(isLeaf)) return { any: true, lines: filter.any.map(leafText) };
  return null;
}

function Step({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 rounded-xl bg-muted/50 px-3.5 py-3">
      <div className="pt-px text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="min-w-0 text-[13px]">{children}</div>
    </div>
  );
}

const SUB = 'mt-0.5 text-[12px] leading-relaxed text-muted-foreground';

function When({ item, onCopyUrl, onRotate, now }: { item: Automation; onCopyUrl: (url: string) => void; onRotate: () => void; now: number }): React.ReactElement {
  if (item.source === 'schedule') {
    const next = item.enabled && item.next_run_at && item.next_run_at > now ? item.next_run_at : null;
    return (
      <>
        <div className="font-medium">{item.cron ? scheduleText(item.cron) : t('triggersView.when.noSchedule')}</div>
        <div className={SUB}>
          {[
            item.tz ? t('triggersView.sheet.zone', { tz: item.tz }) : t('triggersView.sheet.machineZone'),
            next ? t('triggersView.sheet.next', { when: formatDateTime(next, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) }) : null,
          ].filter(Boolean).join(' · ')}
        </div>
        {/* code-font: a cron expression */}
        {item.cron ? <div className="mt-1 font-mono text-[11.5px] text-muted-foreground">{item.cron}</div> : null}
      </>
    );
  }
  const trigger = item.trigger;
  if (item.source === 'webhook' && trigger) {
    const auth = (trigger.config as WebhookConfig | null)?.auth ?? 'none';
    const url = typeof window === 'undefined' ? trigger.url : hookUrl(trigger, window.location.origin);
    return (
      <>
        <div className="font-medium">{t('triggersView.sheet.calls')}</div>
        {url ? (
          <div className="mt-1.5 flex items-center gap-1.5 rounded-lg bg-background px-2.5 py-1.5">
            {/* code-font: a webhook address */}
            <code className="min-w-0 flex-1 truncate font-mono text-[11.5px]" data-trigger-url="">{url}</code>
            <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => onCopyUrl(url)} aria-label={t('triggersPage.copyUrl')}>
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : null}
        <div className={SUB}>
          {t(`triggersPage.auth.${auth}`)}
          {auth !== 'none' ? (
            <>
              {' · '}
              <button type="button" onClick={onRotate} className="text-primary hover:underline" data-trigger-rotate="">
                {t('triggersView.sheet.newSecret')}
              </button>
            </>
          ) : null}
        </div>
        <p className="m-0 mt-2 text-[11.5px] leading-relaxed text-muted-foreground" role="note">
          {t(auth === 'none' ? 'triggersPage.loopback.none' : 'triggersView.sheet.loopback')}
        </p>
      </>
    );
  }
  const event = (trigger?.config as EventConfig | null)?.event;
  return <div className="font-medium">{event ? eventLabel(event) : t('triggersView.when.noEvent')}</div>;
}

function RecentRuns({ item, onJournal }: { item: Automation; onJournal: () => void }): React.ReactElement | null {
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const id = item.trigger?.id ?? null;
  useEffect(() => {
    if (!id) return;
    let alive = true;
    void requestJson<{ deliveries?: Delivery[] }>('GET', `${triggerApi(id, 'deliveries')}?limit=5`).then((res) => {
      if (alive) setRows(res.ok ? res.data.deliveries ?? [] : []);
    });
    return () => { alive = false; };
  }, [id, item.last_run_at]);
  if (!id) return null;
  return (
    <section className="mt-6" aria-label={t('triggersView.sheet.runs')}>
      <h3 className="m-0 mb-2 text-[11.5px] font-medium text-muted-foreground">{t('triggersView.sheet.runs')}</h3>
      {rows === null ? <p className="m-0 text-[12.5px] text-muted-foreground">{t('triggersPage.loading')}</p> : null}
      {rows?.length === 0 ? <p className="m-0 text-[12.5px] text-muted-foreground">{t('triggersView.sheet.noRuns')}</p> : null}
      {rows?.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-trigger-runs="">
          {rows.map((row) => {
            const failed = row.status === 'error' || row.status === 'rejected';
            const script = isScriptRun(row.result) ? row.result : null;
            return (
              <li key={row.id} className="flex items-start gap-2.5 text-[12.5px]">
                <span aria-hidden className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', failed ? 'bg-destructive' : row.status === 'received' ? 'bg-[hsl(var(--success))]' : 'bg-muted-foreground/40')} />
                <span className="min-w-0 flex-1">
                  <span className="block">{t(`triggersPage.status.${row.status}`)}{script ? ` · ${t('triggersView.sheet.exit', { code: script.code ?? '—' })}` : ''}</span>
                  {row.reason ? <span className="block truncate text-[12px] text-muted-foreground">{row.reason}</span> : null}
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground">{formatRelativeTime(row.at)}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <button type="button" onClick={onJournal} className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-primary hover:underline" data-trigger-journal="">
        <History className="h-3.5 w-3.5" />{t('triggersView.sheet.journal')}
      </button>
    </section>
  );
}

export function AutomationSheet({ item, handlers, agentLabel, now }: {
  item: Automation;
  handlers: SheetHandlers;
  agentLabel: (name: string) => string;
  now: number;
}): React.ReactElement {
  const trigger = item.trigger;
  const lines = trigger?.filter ? filterLines(trigger.filter) : null;
  const sendsWebhook = item.actions.some((action) => action.type === 'webhook');
  return (
    <div data-automation-sheet={item.id}>
      <button type="button" onClick={handlers.onBack} className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-primary lg:hidden">
        <ArrowLeft className="h-3.5 w-3.5" />{t('triggersView.sheet.back')}
      </button>
      <div className="flex items-center gap-3">
        <SourceTile source={item.source} />
        <span className="min-w-0 flex-1 text-[12px] text-muted-foreground">{t(`triggersView.filters.source.${item.source}`)}</span>
        <Switch
          checked={item.enabled}
          onCheckedChange={() => handlers.onToggle(item)}
          aria-label={t(item.enabled ? 'triggersView.sheet.pause' : 'triggersView.sheet.resume')}
          data-automation-toggle=""
        />
      </div>
      <h2 className="m-0 mt-3 text-[17px] font-semibold leading-snug">{item.name}</h2>
      <p className="m-0 mt-1 text-[12.5px] text-muted-foreground">
        {[
          t(item.enabled ? 'triggersView.sheet.active' : 'triggersView.paused'),
          item.routine ? t('triggersView.sheet.routine') : null,
          trigger?.creator_agent ? t('triggersPage.byAgent', { agent: agentLabel(trigger.creator_agent) }) : null,
        ].filter(Boolean).join(' · ')}
      </p>

      {item.attention ? (
        <div role="alert" className="mt-4 rounded-xl bg-destructive/10 px-3.5 py-3 text-[12.5px] leading-relaxed text-destructive" data-automation-attention={item.attention.kind}>
          <p className="m-0">{attentionText(item.attention, now)}</p>
          {item.attention.kind === 'failed' && item.attention.reason ? <p className="m-0 mt-1 text-foreground/80">{item.attention.reason}</p> : null}
          {item.attention.kind === 'script' ? (
            <Button type="button" size="sm" className="mt-2 h-7 px-3 text-[12px]" onClick={() => handlers.onReapprove(item)}>
              {t('triggersPage.scriptApproval.reapprove')}
            </Button>
          ) : null}
          {item.attention.kind === 'waiting' ? (
            <Button type="button" size="sm" className="mt-2 h-7 px-3 text-[12px]" onClick={() => handlers.onToggle(item)}>
              {t('triggersView.sheet.switchOn')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex flex-col gap-2">
        <Step label={t('triggersView.sheet.when')}>
          <When item={item} onCopyUrl={handlers.onCopyUrl} onRotate={() => handlers.onRotate(item)} now={now} />
        </Step>
        {trigger?.filter ? (
          <Step label={t('triggersView.sheet.if')}>
            {lines ? (
              <>
                {lines.lines.length > 1 ? <div className={SUB}>{t(lines.any ? 'triggersView.sheet.anyOf' : 'triggersView.sheet.allOf')}</div> : null}
                <ul className="m-0 list-none p-0">
                  {lines.lines.map((line) => <li key={line} className="break-words font-medium">{line}</li>)}
                </ul>
              </>
            ) : <div className="font-medium">{t('triggersView.sheet.advancedFilter')}</div>}
          </Step>
        ) : null}
        <Step label={t('triggersView.sheet.then')}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {item.actions.map((action, index) => {
              const Icon = ACTION_ICON[action.type];
              const detail = actionDetail(action);
              return (
                <li key={index} className="flex gap-2">
                  <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block font-medium">{actionText(action, agentLabel)}</span>
                    {detail ? <span className="line-clamp-3 break-words text-[12px] leading-relaxed text-muted-foreground">{detail}</span> : null}
                  </span>
                </li>
              );
            })}
          </ul>
          {item.routine?.project ? <div className={SUB}>{t('triggersView.sheet.project', { project: item.routine.project })}</div> : null}
        </Step>
      </div>

      <div className="mt-4 flex flex-wrap gap-1.5">
        <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={() => handlers.onEdit(item)} data-automation-edit="">
          <Pencil className="h-3.5 w-3.5" />{t('triggersView.sheet.edit')}
        </Button>
        {trigger ? (
          <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={() => handlers.onTest(item)} data-automation-test="">
            <Play className="h-3.5 w-3.5" />{t('triggersView.sheet.test')}
          </Button>
        ) : null}
        {sendsWebhook ? (
          <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={() => handlers.onRotateOutbound(item)}>
            <KeyRound className="h-3.5 w-3.5" />{t('triggersView.sheet.newSigningSecret')}
          </Button>
        ) : null}
        {item.routine && handlers.onConvert ? (
          <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={() => handlers.onConvert?.(item)}>
            <Workflow className="h-3.5 w-3.5" />{t('workflows.convertToWorkflow')}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 text-destructive hover:text-destructive" onClick={() => handlers.onDelete(item)} data-automation-delete="">
          <Trash2 className="h-3.5 w-3.5" />{t('triggersView.sheet.delete')}
        </Button>
      </div>

      <RecentRuns item={item} onJournal={() => handlers.onJournal(item)} />
    </div>
  );
}
