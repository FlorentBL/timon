'use client';

/**
 * The sheet of one value (mock-up v4), laid out like an entry of a password
 * manager: what needs doing first, the value (show, replace), who can use it,
 * when it last served, and an "Advanced" fold for the end date, the backend
 * reservation, the way it is used and another value for a project.
 */
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Eye, Pencil, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { t } from '@/lib/i18n';
import { formatDate, formatRelativeTime } from '@/lib/intl';
import {
  backendConditions,
  expiryOf,
  groupSecrets,
  isDaemonOnly,
  recipientLabel,
  recipientsOf,
  type SecretGroup,
  type SecretSummary,
} from '@/lib/secrets';
import { userNote, valueSetAt, whoLine, type VaultItem } from '@/lib/secrets-vault-view';
import { addRecipient, deleteRow, removeCondition } from './api';
import type { ConditionRequest } from './condition-dialog';
import type { VaultEnv } from './env';
import { HistoryTab } from './history-tab';
import { ExpandButton, Tile } from './secret-list';
import { UsageTab } from './usage-tab';
import type { useRun } from './use-run';

function Card({ children, title }: { children: React.ReactNode; title?: string }): React.ReactElement {
  return (
    <section className="mb-3 rounded-xl bg-muted/50 px-4 py-2">
      {title ? <h3 className="m-0 pb-1 pt-1.5 text-[11.5px] font-medium text-muted-foreground">{title}</h3> : null}
      {children}
    </section>
  );
}

function Field({ label, children, action }: { label: string; children: React.ReactNode; action?: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex min-h-10 items-center gap-3 py-1">
      <span className="w-28 shrink-0 text-[12px] text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-[13px]">{children}</span>
      {action}
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }): React.ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-background/60 hover:text-foreground"
    >
      {children}
    </button>
  );
}

function Banner({ title, detail, action }: { title: string; detail: string; action: React.ReactNode }): React.ReactElement {
  return (
    <div className="mb-3 flex gap-3 rounded-xl bg-primary/10 px-4 py-3" role="status">
      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
      <div className="min-w-0 text-[13px]">
        <div className="font-medium">{title}</div>
        <div className="text-muted-foreground">{detail}</div>
        <div className="mt-2">{action}</div>
      </div>
    </div>
  );
}

export function SecretSheet({
  item,
  env,
  run,
  onClose,
  backLabel,
  onExpand,
  onReplace,
  onReveal,
  onEditAccess,
  onCondition,
  onAddApart,
  onDeleted,
}: {
  item: VaultItem;
  env: VaultEnv;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
  /** Where the sheet took the list's place (Settings): names the list to go back to, instead of a cross. */
  backLabel?: string;
  /** Opens this sheet on the full page. */
  onExpand?: () => void;
  onReplace: (row: SecretSummary) => void;
  onReveal: (row: SecretSummary) => void;
  onEditAccess: (row: SecretSummary) => void;
  onCondition: (request: ConditionRequest) => void;
  onAddApart: (group: SecretGroup) => void;
  onDeleted: () => void;
}): React.ReactElement {
  const { row, group, alert } = item;
  const [history, setHistory] = useState(false);
  // The tabs written for a name work on one value through a group of that value alone.
  const alone = useMemo(() => groupSecrets([row])[0]!, [row]);
  const end = expiryOf(row);
  const changed = valueSetAt(row);
  const backends = backendConditions(row);
  const recipients = recipientsOf(row);
  const day = (ms: number): string => formatDate(ms, 'long');

  async function remove(): Promise<void> {
    const ok = await confirmAction({
      title: t('secretsPage.confirmDelete', { name: row.name }),
      confirmLabel: t('confirmDialog.delete'),
      destructive: true,
    });
    if (ok && (await run.run(() => deleteRow(row.id)))) onDeleted();
  }

  const who = (): React.ReactNode => {
    if (backends.length > 0) {
      return (
        <WhoLine
          main={t('secretsPage.vault.who.backendOnly', { backend: backends.map(env.backendName).join(', ') })}
          hint={t('secretsPage.vault.hint.backend')}
        />
      );
    }
    if (recipients.length === 0) return <WhoLine main={t('secretsPage.vault.who.nobody')} hint={t('secretsPage.vault.hint.nobody')} />;
    return recipients.map((g) => {
      const main =
        g.scope_kind === 'everyone'
          ? t('secretsPage.vault.who.everyone')
          : g.scope_kind === 'project'
            ? t('secretsPage.vault.who.project', { name: g.scope_ref ?? '' })
            : g.scope_kind === 'agent'
              ? t('secretsPage.vault.who.agent', { name: g.scope_ref ?? '' })
              : t('secretsPage.vault.who.plugin', { name: env.plugins.find((p) => p.id === g.scope_ref)?.label ?? g.scope_ref ?? '' });
      const hint =
        g.scope_kind !== 'everyone' && group.general && row !== group.general
          ? t('secretsPage.vault.hint.ownValue')
          : g.scope_kind === 'everyone' && row.mode === 'broker'
            ? t('secretsPage.vault.hint.brokered')
            : undefined;
      return <WhoLine key={`${g.scope_kind}:${g.scope_ref ?? ''}`} main={main} hint={hint} />;
    });
  };

  return (
    <div className="min-w-0">
      {backLabel ? (
        <div className="mb-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="-ml-2 flex h-8 min-w-0 items-center gap-1 rounded-lg pl-1 pr-2.5 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground"
            data-secret-back
          >
            <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate">{backLabel}</span>
          </button>
          {onExpand ? <ExpandButton onClick={onExpand} /> : null}
        </div>
      ) : null}
      <div className="mb-4 flex items-center gap-3">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('secretsPage.vault.close')}
          className={`-ml-1 h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden ${backLabel ? 'hidden' : 'grid'}`}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <Tile name={row.name} large />
        <div className="min-w-0 flex-1">
          {/* code-font: an environment variable name */}
          <h2 className="m-0 break-all font-mono text-[15px] font-semibold">{row.name}</h2>
          <div className="truncate text-[12.5px] text-muted-foreground">{whoLine(item, t, env.backendName)}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('secretsPage.vault.close')}
          className={`hidden h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground ${backLabel ? '' : 'lg:grid'}`}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {alert?.kind === 'unopened' ? (
        <Banner
          title={t('secretsPage.vault.alert.unopened', { agent: alert.agent })}
          detail={t('secretsPage.vault.alert.unopenedDetail')}
          action={
            <Button size="sm" disabled={run.busy} onClick={() => void run.run(() => addRecipient(row.id, 'agent', alert.agent))}>
              {t('secretsPage.vault.alert.grant', { agent: alert.agent })}
            </Button>
          }
        />
      ) : alert?.kind === 'expiring' || alert?.kind === 'expired' ? (
        <Banner
          title={t(alert.kind === 'expired' ? 'secretsPage.vault.alert.expired' : 'secretsPage.vault.alert.expiring', { date: day(alert.at) })}
          detail={t('secretsPage.vault.alert.expiryDetail')}
          action={
            <Button size="sm" onClick={() => onCondition({ group, kind: 'expires_at', row })}>
              {t('secretsPage.vault.alert.extend')}
            </Button>
          }
        />
      ) : alert?.kind === 'unusable' ? (
        <Banner
          title={t('secretsPage.vault.alert.unusable')}
          detail={t('secretsPage.vault.alert.unusableDetail', { backend: alert.backends.map(env.backendName).join(', ') })}
          action={
            <Button
              size="sm"
              disabled={run.busy}
              onClick={() => void run.run(async () => {
                for (const b of alert.backends) await removeCondition(row.id, { kind: 'backend', ref: b });
              })}
            >
              {t('secretsPage.vault.alert.unreserve')}
            </Button>
          }
        />
      ) : alert?.kind === 'unused' ? (
        <Banner
          title={
            alert.never
              ? t('secretsPage.vault.alert.neverUsed', { count: alert.days })
              : t('secretsPage.vault.alert.unused', { count: alert.days })
          }
          detail={t('secretsPage.vault.alert.unusedDetail')}
          action={
            <Button size="sm" variant="outline" disabled={run.busy} onClick={() => void remove()}>
              {t('secretsPage.vault.delete')}
            </Button>
          }
        />
      ) : alert?.kind === 'stale' ? (
        <Banner
          title={t('secretsPage.vault.alert.stale', { count: alert.months })}
          detail={t('secretsPage.vault.alert.staleDetail')}
          action={
            <Button size="sm" onClick={() => onReplace(row)}>
              {t('secretsPage.replaceValue')}
            </Button>
          }
        />
      ) : null}

      <Card>
        <Field
          label={t('secretsPage.vault.field.value')}
          action={
            <>
              <IconButton label={t('secretsPage.reveal.button')} onClick={() => onReveal(row)}><Eye className="h-4 w-4" /></IconButton>
              <IconButton label={t('secretsPage.replaceValue')} onClick={() => onReplace(row)}><Pencil className="h-3.5 w-3.5" /></IconButton>
            </>
          }
        >
          {row.configured ? (
            <span className="block overflow-hidden whitespace-nowrap tracking-[0.2em] text-muted-foreground" aria-label={t('secretsPage.vault.hidden')}>••••••••••••</span>
          ) : (
            <span className="text-primary">{t('secretsPage.notConfigured')}</span>
          )}
        </Field>
        {row.configured && changed !== null ? (
          <Field label={t('secretsPage.vault.field.valueSet')}>
            {day(changed)}
            <span className="text-muted-foreground"> · {formatRelativeTime(changed, Date.now(), 'long')}</span>
          </Field>
        ) : null}
        {userNote(row.note) ? <Field label={t('secretsPage.vault.field.note')}>{userNote(row.note)}</Field> : null}
      </Card>

      <Card title={t('secretsPage.vault.whoCanUse')}>
        <div className="flex flex-col gap-1 py-1">{who()}</div>
        <button
          type="button"
          className="pb-2.5 pt-1.5 text-[13px] font-medium text-primary hover:underline"
          onClick={() => onEditAccess(row)}
        >
          {t('secretsPage.vault.editAccess')}
        </button>
      </Card>

      <Card>
        <Field
          label={t('secretsPage.vault.field.lastUse')}
          action={
            <IconButton label={t('secretsPage.vault.history')} onClick={() => setHistory((v) => !v)}>
              {history ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </IconButton>
          }
        >
          {row.last_used_at ? formatRelativeTime(row.last_used_at) : t('secretsPage.vault.never')}
        </Field>
        {history ? <div className="pb-2"><HistoryTab group={alone} /></div> : null}
        {row.created_at ? <Field label={t('secretsPage.vault.field.created')}>{day(row.created_at)}</Field> : null}
      </Card>

      <details className="group mb-3 rounded-xl bg-muted/50 px-4 py-1" data-secret-advanced>
        <summary className="flex cursor-pointer list-none items-center gap-1.5 py-2.5 text-[13px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
          {t('secretsPage.vault.advanced')}
        </summary>
        <Field
          label={t('secretsPage.vault.field.end')}
          action={<Quiet onClick={() => onCondition({ group, kind: 'expires_at', row })}>{t(end ? 'secretsPage.vault.change' : 'secretsPage.vault.set')}</Quiet>}
        >
          {end ? day(end) : t('secretsPage.vault.none')}
        </Field>
        <Field
          label={t('secretsPage.vault.field.backend')}
          action={
            backends.length > 0 ? (
              <Quiet onClick={() => void run.run(async () => { for (const b of backends) await removeCondition(row.id, { kind: 'backend', ref: b }); })}>
                {t('secretsPage.vault.remove')}
              </Quiet>
            ) : env.backends.length > 0 ? (
              <Quiet onClick={() => onCondition({ group, kind: 'backend', row })}>{t('secretsPage.vault.set')}</Quiet>
            ) : null
          }
        >
          {backends.length > 0 ? backends.map(env.backendName).join(', ') : t('secretsPage.vault.none')}
        </Field>
        <div className="py-2">
          <div className="pb-2 text-[12px] text-muted-foreground">{t('secretsPage.vault.field.usage')}</div>
          <UsageTab group={alone} run={run} />
        </div>
        <div className="pb-3 pt-1">
          <Quiet onClick={() => onAddApart(group)}>{t('secretsPage.vault.addApart')}</Quiet>
        </div>
      </details>

      <button
        type="button"
        disabled={run.busy}
        onClick={() => void remove()}
        className="px-1 py-3 text-[13px] text-muted-foreground hover:text-destructive"
      >
        {t('secretsPage.vault.delete')}
      </button>
    </div>
  );
}

function WhoLine({ main, hint }: { main: string; hint?: string }): React.ReactElement {
  return (
    <div className="py-1 text-[13px]">
      <div>{main}</div>
      {hint ? <div className="text-[12px] text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function Quiet({ children, onClick }: { children: React.ReactNode; onClick: () => void }): React.ReactElement {
  return (
    <button type="button" onClick={onClick} className="shrink-0 text-left text-[13px] text-muted-foreground hover:text-foreground">
      {children}
    </button>
  );
}

/** The title of a value's dialogs: "Project webshop", "All agents"… */
export function valueTitle(row: SecretSummary): string {
  if (isDaemonOnly(row)) return t('secretsPage.vault.who.nobody');
  return recipientsOf(row).map((g) => recipientLabel(g, t)).join(', ');
}
