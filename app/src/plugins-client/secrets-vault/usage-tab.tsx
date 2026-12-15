'use client';

/**
 * "Use" tab: either the value goes into the agent's environment, or Timon
 * makes the call in the agent's place, to the hosts listed here only, and the
 * agent never sees the value. Brokered use starts from a template; the raw
 * JSON is the advanced mode.
 */
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import {
  BROKER_PRESETS,
  BROKER_PRESET_HINT_KEYS,
  BROKER_PRESET_LABEL_KEYS,
  MODE_HINT_KEYS,
  MODE_LABEL_KEYS,
  SECRET_MODES,
  buildUsagePayload,
  groupMode,
  leaveAdvanced,
  primaryRow,
  setUsageMode,
  setUsagePreset,
  usageErrorKey,
  usageFromSecret,
  type BrokerPreset,
  type SecretGroup,
  type SecretMode,
  type UsageEditor,
} from '@/lib/secrets';
import { saveUsage } from './api';
import type { useRun } from './use-run';

export function UsageTab({ group, run }: { group: SecretGroup; run: ReturnType<typeof useRun> }): React.ReactElement {
  const stored = primaryRow(group) ?? group.rows[0]!;
  const initial = useMemo(() => usageFromSecret(stored), [stored]);
  const [usage, setUsage] = useState<UsageEditor>(initial);
  // What the daemon holds changed (after a save, or a reload): the form follows it.
  useEffect(() => setUsage(initial), [initial]);

  const dirty = JSON.stringify(usage) !== JSON.stringify(initial);
  const errorKey = usageErrorKey(usage);

  async function save(): Promise<void> {
    if (errorKey) {
      toast.error(t(errorKey));
      return;
    }
    const payload = buildUsagePayload(usage);
    await run.run(async () => {
      for (const row of group.rows) await saveUsage(row.id, payload);
    }, t('secretsPage.saved'));
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        {SECRET_MODES.map((mode: SecretMode) => (
          <label
            key={mode}
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 hover:bg-muted/60',
              usage.mode === mode && 'bg-muted',
            )}
          >
            <input
              type="radio"
              name="secret-usage"
              className="mt-1 accent-primary"
              checked={usage.mode === mode}
              onChange={() => setUsage(setUsageMode(usage, mode, { mode: groupMode(group) }))}
            />
            <span className="flex flex-col">
              <span className="text-[13.5px] font-medium">{t(MODE_LABEL_KEYS[mode])}</span>
              <span className="text-[13px] text-muted-foreground">{t(MODE_HINT_KEYS[mode])}</span>
            </span>
          </label>
        ))}
      </div>

      {usage.mode === 'inject' ? (
        <p className="m-0 px-3 text-[13px] text-muted-foreground">
          {t('secretsPage.usage.variable')}{' '}
          {/* code-font: an environment variable name */}
          <span className="font-mono text-foreground">{group.name}</span>
        </p>
      ) : (
        <BrokerFields usage={usage} onChange={setUsage} />
      )}

      {dirty ? (
        <div className="flex items-center gap-2 px-3">
          <Button size="sm" disabled={run.busy} onClick={() => void save()}>{t('common.save')}</Button>
          <Button size="sm" variant="ghost" disabled={run.busy} onClick={() => setUsage(initial)}>{t('common.cancel')}</Button>
        </div>
      ) : null}
    </div>
  );
}

function BrokerFields({ usage, onChange }: { usage: UsageEditor; onChange: (next: UsageEditor) => void }): React.ReactElement {
  if (!usage.brokerSpecKnown) {
    // The list didn't return the stored spec; showing empty inputs would invite
    // the operator to overwrite a host allowlist they can't see.
    return (
      <div className="flex items-center gap-3 px-3">
        <span className="text-[13px] text-muted-foreground">{t('secretsPage.brokerSpecKept')}</span>
        <Button size="sm" variant="secondary" onClick={() => onChange({ ...usage, brokerSpecKnown: true })}>
          {t('secretsPage.brokerSpecEdit')}
        </Button>
      </div>
    );
  }
  const advanced = usage.brokerPreset === 'advanced';
  const errorKey = usageErrorKey(usage);
  return (
    <div className="flex flex-col gap-4 px-3">
      {advanced ? (
        <label className="flex flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerJson')}</span>
          <Textarea
            rows={10}
            value={usage.brokerJson}
            // code-font: the broker's JSON specification
            className="font-mono text-[12.5px]"
            onChange={(e) => onChange({ ...usage, brokerJson: e.target.value })}
          />
          <span className="text-[12px] text-muted-foreground">{t('secretsPage.brokerPresetHint.advanced')}</span>
        </label>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerPreset')}</span>
            <div className="flex flex-wrap gap-1.5">
              {BROKER_PRESETS.map((preset: BrokerPreset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={usage.brokerPreset === preset}
                  onClick={() => onChange(setUsagePreset(usage, preset))}
                  className={cn(
                    'rounded-md px-3 py-1.5 text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    usage.brokerPreset === preset && 'bg-muted text-foreground',
                  )}
                >
                  {t(BROKER_PRESET_LABEL_KEYS[preset])}
                </button>
              ))}
            </div>
            <span className="text-[12px] text-muted-foreground">{t(BROKER_PRESET_HINT_KEYS[usage.brokerPreset])}</span>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerHosts')}</span>
            <Textarea
              rows={2}
              value={usage.brokerHosts}
              placeholder="api.github.com" // i18n-exempt: sample host name
              // code-font: host names
              className="font-mono text-[12.5px]"
              onChange={(e) => onChange({ ...usage, brokerHosts: e.target.value })}
            />
            <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerHostsHint')}</span>
          </label>

          {usage.brokerPreset === 'header' ? (
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerHeader')}</span>
              <Input
                value={usage.brokerHeaderName}
                placeholder="X-Api-Key" // i18n-exempt: HTTP header name
                // code-font: an HTTP header name
                className="font-mono"
                onChange={(e) => onChange({ ...usage, brokerHeaderName: e.target.value })}
              />
            </label>
          ) : null}

          {usage.brokerPreset === 'query' ? (
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">{t('secretsPage.field.brokerQuery')}</span>
              <Input
                value={usage.brokerQueryName}
                placeholder="access_token" // i18n-exempt: sample query parameter
                // code-font: a query parameter name
                className="font-mono"
                onChange={(e) => onChange({ ...usage, brokerQueryName: e.target.value })}
              />
            </label>
          ) : null}
        </>
      )}

      <button
        type="button"
        className="self-start text-[13px] text-muted-foreground hover:text-foreground"
        onClick={() => onChange(advanced ? leaveAdvanced(usage) : setUsagePreset(usage, 'advanced'))}
      >
        {t(advanced ? 'secretsPage.brokerSimple' : 'secretsPage.brokerAdvanced')}
      </button>

      {errorKey ? <p className="m-0 text-[12.5px] text-destructive">{t(errorKey)}</p> : null}
    </div>
  );
}
