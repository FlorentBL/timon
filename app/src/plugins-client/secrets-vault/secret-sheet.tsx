'use client';

/**
 * The sheet of one secret: its name, the two gestures on the value (replace,
 * show), and three tabs — who receives it, how it is used, who used it.
 */
import { useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { t } from '@/lib/i18n';
import { primaryRow, recipientLabel, recipientsOf, isDaemonOnly, type SecretGroup, type SecretSummary } from '@/lib/secrets';
import { AccessTab } from './access-tab';
import type { ConditionRequest } from './condition-dialog';
import type { VaultEnv } from './env';
import { HistoryTab } from './history-tab';
import { UsageTab } from './usage-tab';
import type { useRun } from './use-run';

const TAB_CLASS =
  'rounded-md px-3 py-1.5 text-[13.5px] text-muted-foreground data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none';

export function SecretSheet({
  group,
  env,
  run,
  onBack,
  onReplace,
  onReveal,
  onEditRow,
  onAddApart,
  onAddCondition,
  onDelete,
}: {
  group: SecretGroup;
  env: VaultEnv;
  run: ReturnType<typeof useRun>;
  onBack: () => void;
  onReplace: (row: SecretSummary) => void;
  onReveal: (row: SecretSummary) => void;
  onEditRow: (row: SecretSummary) => void;
  onAddApart: () => void;
  onAddCondition: (request: ConditionRequest) => void;
  onDelete: () => void;
}): React.ReactElement {
  const [tab, setTab] = useState('access');
  // With several values and none for everyone, each value carries its own gestures (Modify).
  const primary = primaryRow(group);
  return (
    <div className="mx-auto max-w-3xl">
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
        {t('secretsPage.title')}
      </button>
      <div className="mt-1 flex items-center gap-3">
        {/* code-font: an environment variable name */}
        <h1 className="m-0 min-w-0 break-all font-mono text-[19px] font-semibold">{group.name}</h1>
        {primary ? (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => onReplace(primary)}>{t('secretsPage.replaceValue')}</Button>
            <Button size="sm" variant="secondary" onClick={() => onReveal(primary)}>{t('secretsPage.reveal.button')}</Button>
          </div>
        ) : null}
      </div>
      {primary?.note ? <p className="m-0 mt-1 text-[13px] text-muted-foreground">{primary.note}</p> : null}
      {primary && !primary.configured ? (
        <p className="m-0 mt-1 text-[13px] text-primary">{t('secretsPage.notConfigured')}</p>
      ) : null}

      <Tabs value={tab} onValueChange={setTab} className="mt-6">
        <TabsList className="h-auto gap-1 bg-transparent p-0">
          <TabsTrigger value="access" className={TAB_CLASS}>{t('secretsPage.tab.access')}</TabsTrigger>
          <TabsTrigger value="usage" className={TAB_CLASS}>{t('secretsPage.tab.usage')}</TabsTrigger>
          <TabsTrigger value="history" className={TAB_CLASS}>{t('secretsPage.tab.history')}</TabsTrigger>
        </TabsList>
        <TabsContent value="access" className="mt-6">
          <AccessTab
            group={group}
            env={env}
            run={run}
            onEditRow={onEditRow}
            onAddApart={onAddApart}
            onAddCondition={onAddCondition}
            onDelete={onDelete}
          />
        </TabsContent>
        <TabsContent value="usage" className="mt-6">
          <UsageTab group={group} run={run} />
        </TabsContent>
        <TabsContent value="history" className="mt-6">
          <HistoryTab group={group} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** The title of a value's dialog: "Project timonteam", "General value"… */
export function valueTitle(row: SecretSummary): string {
  if (isDaemonOnly(row)) return t('secretsPage.phrase.daemonOnly');
  return recipientsOf(row).map((g) => recipientLabel(g, t)).join(', ');
}
