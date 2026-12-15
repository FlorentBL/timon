'use client';

/**
 * "Access" tab: the general value, the values of their own, the conditions,
 * and one sentence at the bottom that says what it all adds up to.
 */
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { formatDate } from '@/lib/intl';
import {
  conditionsOf,
  isDaemonOnly,
  recipientLabel,
  recipientsOf,
  summarizeGroup,
  type SecretCondition,
  type SecretGroup,
  type SecretSummary,
} from '@/lib/secrets';
import { addRecipient, removeCondition } from './api';
import type { ConditionRequest } from './condition-dialog';
import type { VaultEnv } from './env';
import type { useRun } from './use-run';

function Row({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="flex items-center gap-3 py-1.5">{children}</div>;
}

function Quiet({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }): React.ReactElement {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="text-[13px] text-muted-foreground hover:text-foreground disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function valueLabel(row: SecretSummary): string {
  return isDaemonOnly(row)
    ? t('secretsPage.phrase.daemonOnly')
    : recipientsOf(row).map((g) => recipientLabel(g, t)).join(', ');
}

export function AccessTab({
  group,
  env,
  run,
  onEditRow,
  onAddApart,
  onAddCondition,
  onDelete,
}: {
  group: SecretGroup;
  env: VaultEnv;
  run: ReturnType<typeof useRun>;
  onEditRow: (row: SecretSummary) => void;
  onAddApart: () => void;
  onAddCondition: (request: ConditionRequest) => void;
  onDelete: () => void;
}): React.ReactElement {
  // With no value for everyone, a value nobody receives is what stands in its place.
  const general = group.general ?? (group.apart.length === 0 ? group.unopened[0] ?? null : null);
  const others = [...group.apart, ...group.unopened.filter((r) => r !== general)];
  const withNames = group.rows.length > 1;
  const conditions = group.rows.flatMap((row) => conditionsOf(row).map((c) => ({ row, c })));

  function conditionText(c: SecretCondition): React.ReactNode {
    return c.kind === 'backend'
      ? t('secretsPage.condition.onlyOn', { backend: env.backendName(c.ref) })
      : t('secretsPage.condition.until', { date: formatDate(Number(c.ref), 'long') });
  }

  return (
    <div>
      <div className="grid grid-cols-[9.5rem_1fr] items-baseline gap-x-5 gap-y-6 max-[560px]:grid-cols-1 max-[560px]:gap-y-1">
        <div className="text-[13px] text-muted-foreground">{t('secretsPage.access.general')}</div>
        <div>
          {general ? (
            <Row>
              <span>{group.general ? t('secretsPage.phrase.everyone') : t('secretsPage.phrase.daemonOnly')}</span>
              <span className="flex-1" />
              {group.general ? null : (
                <Button size="sm" variant="secondary" disabled={run.busy} onClick={() => void run.run(() => addRecipient(general.id, 'everyone', ''))}>
                  {t('secretsPage.access.openToEveryone')}
                </Button>
              )}
              <Quiet onClick={() => onEditRow(general)}>{t('secretsPage.access.modify')}</Quiet>
            </Row>
          ) : (
            <Row><span className="text-muted-foreground">{t('secretsPage.access.noGeneral')}</span></Row>
          )}
        </div>

        <div className="text-[13px] text-muted-foreground">{t('secretsPage.access.apart')}</div>
        <div>
          {others.map((row) => (
            <Row key={row.id}>
              <span>{valueLabel(row)}</span>
              <span className="flex-1" />
              <Quiet onClick={() => onEditRow(row)}>{t('secretsPage.access.modify')}</Quiet>
            </Row>
          ))}
          <Row>
            <Quiet onClick={onAddApart}>{t('secretsPage.access.addApart')}</Quiet>
          </Row>
        </div>

        <div className="text-[13px] text-muted-foreground">{t('secretsPage.access.conditions')}</div>
        <div>
          {conditions.map(({ row, c }) => (
            <Row key={`${row.id}:${c.kind}:${c.ref}`}>
              <span>
                {conditionText(c)}
                {withNames ? <span className="text-muted-foreground"> · {valueLabel(row)}</span> : null}
              </span>
              <span className="flex-1" />
              <Quiet disabled={run.busy} onClick={() => void run.run(() => removeCondition(row.id, c))}>
                {t('secretsPage.access.remove')}
              </Quiet>
            </Row>
          ))}
          <Row>
            <Quiet onClick={() => onAddCondition({ group })}>{t('secretsPage.access.addCondition')}</Quiet>
          </Row>
        </div>
      </div>

      <p className="mb-0 mt-8 text-[13px] text-muted-foreground" data-secret-summary>
        {summarizeGroup(group, t, { backendName: env.backendName, formatDay: (ms) => formatDate(ms, 'long') })}
      </p>

      <div className="mt-10">
        <Quiet onClick={onDelete}>{t('secretsPage.access.deleteSecret')}</Quiet>
      </div>
    </div>
  );
}
