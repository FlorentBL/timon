'use client';

/**
 * The model pool (`TIMON_LLM_POOL`): the connections and models Timon may move
 * work to when the planned one is unavailable. One list for all work, plus an
 * optional one per kind of work. The order only settles ties: at each launch
 * the daemon takes the usable entry of the right level with the most quota left.
 */

import { useState, type ReactElement } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BrandMark } from '@/components/brand-mark';
import { LlmMenu } from '@/components/chat/llm-menu';
import { AccountStateBadge } from '@/components/account-state-badge';
import type { Setting } from '@/components/settings/settings-row';
import { backendLabel, useBackendCatalog } from '@/lib/backends';
import { t } from '@/lib/i18n';
import {
  POOL_LEVELS, POOL_SCOPES, parsePool, serializePool,
  type PoolEntry, type PoolLevel, type PoolScope,
} from '@/lib/model-pool';

export const KEY_POOL = 'TIMON_LLM_POOL';

export function ModelPoolSettings({ setting, busy, onSave }: {
  setting: Setting;
  busy: boolean;
  onSave: (key: string, value: string | null) => void;
}): ReactElement {
  const catalog = useBackendCatalog();
  const [scope, setScope] = useState<PoolScope>('default');
  const pool = parsePool(String(setting.value ?? ''));
  const entries = pool[scope] ?? [];
  const locked = setting.source === 'env' || setting.source === 'config';
  const frozen = locked || busy;

  const write = (next: PoolEntry[]): void => onSave(KEY_POOL, serializePool({ ...pool, [scope]: next }));
  const add = (backend: string, model: string): void => {
    if (entries.some((e) => e.backend === backend && e.model === model)) return;
    const found = catalog.backends.find((b) => b.id === backend);
    const tier = found?.models.find((m) => m.slug === model)?.tier;
    // A provider's default model with no declared level is its large one.
    const level: PoolLevel = tier ?? (model === found?.defaultModel ? 'flagship' : 'mid');
    write([...entries, { backend, model, level }]);
  };
  const move = (index: number, by: -1 | 1): void => {
    const next = [...entries];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    write(next);
  };

  return (
    <section className="space-y-3" aria-label={t('modelPool.title')}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-medium leading-snug">{t('modelPool.title')}</span>
            {locked && (
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-600 dark:text-sky-400">
                {setting.source === 'config' ? t('settingsPage.definedInConfig') : t('settingsPage.forcedByEnv')}
              </span>
            )}
          </div>
          <p className="mt-0.5 max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
            {t('modelPool.description')}
          </p>
        </div>
        <Select value={scope} onValueChange={(v) => setScope(v as PoolScope)}>
          <SelectTrigger className="h-9 w-72 max-w-full text-[12.5px]" aria-label={t('modelPool.scope')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {POOL_SCOPES.map((s) => (
              <SelectItem key={s} value={s}>{t(`modelPool.scopes.${s}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1 rounded-xl bg-panel/40 p-2">
        {entries.length === 0 && (
          <p className="px-2 py-2 text-[12px] text-muted-foreground">
            {scope === 'default' ? t('modelPool.empty') : t('modelPool.inherits')}
          </p>
        )}
        <ol className="space-y-1">
          {entries.map((entry, index) => {
            const backend = catalog.backends.find((b) => b.id === entry.backend);
            const model = backend?.models.find((m) => m.slug === entry.model);
            const name = model ? (model.presetLabel ?? model.label) : entry.model || t('fallbackSettings.defaultModel');
            return (
              <li key={`${entry.backend} ${entry.model}`} className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60 sm:flex-nowrap">
                <BrandMark
                  icon={model?.icon}
                  brand={model?.brand}
                  slug={entry.model || undefined}
                  fallbackIcon={backend?.icon}
                  fallbackBrand={backend?.brand}
                  className="size-4 shrink-0"
                />
                {/* Narrow: the name keeps its line, the controls go under it. */}
                <span className="min-w-0 flex-1 basis-[calc(100%-2rem)] sm:basis-0">
                  {/* The badge belongs to the name: beside the controls, it would shift them on its row only. */}
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[12.5px] font-medium">{name}</span>
                    <AccountStateBadge backend={backend} />
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {backend ? backendLabel(catalog, entry.backend) : t('modelPool.gone')}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 pl-6 sm:pl-0">
                  <Select
                    value={entry.level}
                    disabled={frozen}
                    onValueChange={(v) => write(entries.map((e, i) => (i === index ? { ...e, level: v as PoolLevel } : e)))}
                  >
                    <SelectTrigger className="h-7 w-28 shrink-0 text-[11.5px]" aria-label={t('modelPool.levelOf', { model: name })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {POOL_LEVELS.map((l) => <SelectItem key={l} value={l}>{t(`modelPool.levels.${l}`)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <span className="flex shrink-0">
                    <IconAction label={t('modelPool.up', { model: name })} disabled={frozen || index === 0} onClick={() => move(index, -1)}>
                      <ArrowUp className="size-3.5" aria-hidden />
                    </IconAction>
                    <IconAction label={t('modelPool.down', { model: name })} disabled={frozen || index === entries.length - 1} onClick={() => move(index, 1)}>
                      <ArrowDown className="size-3.5" aria-hidden />
                    </IconAction>
                    <IconAction label={t('modelPool.remove', { model: name })} disabled={frozen} onClick={() => write(entries.filter((_, i) => i !== index))}>
                      <X className="size-3.5" aria-hidden />
                    </IconAction>
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
        {!locked && (
          <LlmMenu backend="" model="" reasoningEffort={null} onPick={(b, m) => add(b, m)} busy={busy} confirm={false}>
            <button
              type="button"
              disabled={busy}
              className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
            >
              <Plus className="size-3.5" aria-hidden />
              {t('modelPool.add')}
            </button>
          </LlmMenu>
        )}
      </div>
    </section>
  );
}

function IconAction({ label, disabled, onClick, children }: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactElement;
}): ReactElement {
  return (
    <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
}
