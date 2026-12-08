'use client';

/**
 * Settings › Missions: the signed-in account's default series plan (issue #203).
 * A mode, optionally one of the account's model presets for the primary and the
 * fallback column, and a switch that makes `kanban_plan` answer with it instead
 * of opening the dialog. The presets are the planner's own (`usePlanPresets`):
 * only their ids are stored, so no second model store exists.
 *
 * The switch is off by default and needs a mode: with no default there is
 * nothing to apply, and the dialog always opens.
 */

import { useCallback, useEffect, useState, type ChangeEvent, type ReactElement } from 'react';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { apiErrorMessage } from '@/lib/api-error';
import { usePlanPresets } from '@/hooks/use-plan-presets';

type Mode = 'sequential-here' | 'sequential-new-mission' | 'kanban-full' | 'kanban-code-self' | 'kanban-code-group';
export type SeriesPlanDefault = {
  mode: Mode;
  primaryPresetId: string | null;
  fallbackPresetId: string | null;
  skipDialog: boolean;
};

const MODES: readonly Mode[] = ['sequential-here', 'sequential-new-mission', 'kanban-full', 'kanban-code-self', 'kanban-code-group'];

const field = 'h-8 w-full max-w-md rounded-md border border-border bg-background px-2 text-[12.5px] [@media_(pointer:coarse)]:text-[16px]';

function modeLabel(mode: Mode): string {
  switch (mode) {
    case 'sequential-here': return t('taskForm.seriesPlan.modes.sequentialHere.title');
    case 'sequential-new-mission': return t('taskForm.seriesPlan.modes.sequentialNewMission.title');
    case 'kanban-full': return t('taskForm.seriesPlan.modes.full.title');
    case 'kanban-code-self': return t('taskForm.seriesPlan.modes.codeSelf.title');
    case 'kanban-code-group': return t('taskForm.seriesPlan.modes.codeGroup.title');
  }
}

/** The daemon's `{ value }` answer, read defensively: anything unexpected is "no default". */
export function readSeriesPlanDefault(raw: unknown): SeriesPlanDefault | null {
  const value = (raw as { value?: unknown } | null)?.value;
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!MODES.includes(v.mode as Mode)) return null;
  return {
    mode: v.mode as Mode,
    primaryPresetId: typeof v.primaryPresetId === 'string' ? v.primaryPresetId : null,
    fallbackPresetId: typeof v.fallbackPresetId === 'string' ? v.fallbackPresetId : null,
    skipDialog: v.skipDialog === true,
  };
}

export function SeriesPlanDefaultSettings(): ReactElement | null {
  const { presets } = usePlanPresets();
  const [value, setValue] = useState<SeriesPlanDefault | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/ui/prefs/series-plan-default', { cache: 'no-store' });
      if (!r.ok) { setFailed(true); return; }
      setValue(readSeriesPlanDefault(await r.json()));
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (next: SeriesPlanDefault | null) => {
    const previous = value;
    setValue(next);
    setSaving(true);
    try {
      const r = await fetch('/api/ui/prefs/series-plan-default', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: next }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({})) as { error?: string };
        toast.error(apiErrorMessage(err, t('seriesPlanDefault.saveError')));
        setValue(previous);
        return;
      }
      toast.success(t('seriesPlanDefault.saved'));
    } catch {
      toast.error(t('seriesPlanDefault.saveError'));
      setValue(previous);
    } finally {
      setSaving(false);
    }
  };

  // No account behind the request (first run, operator token): the default is per account.
  if (failed) return null;
  if (value === undefined) return <p role="status" className="py-4 text-[12px] text-muted-foreground">{t('seriesPlanDefault.loading')}</p>;

  const onMode = (e: ChangeEvent<HTMLSelectElement>) => {
    const mode = e.target.value;
    if (mode === '') { void save(null); return; }
    void save({
      mode: mode as Mode,
      primaryPresetId: value?.primaryPresetId ?? null,
      fallbackPresetId: value?.fallbackPresetId ?? null,
      skipDialog: value?.skipDialog ?? false,
    });
  };
  const onPreset = (column: 'primaryPresetId' | 'fallbackPresetId') => (e: ChangeEvent<HTMLSelectElement>) => {
    if (value) void save({ ...value, [column]: e.target.value || null });
  };

  // A preset deleted since stays selectable as itself, so the select does not claim "none".
  const presetOptions = (selected: string | null) => (
    <>
      <option value="">{t('seriesPlanDefault.presetNone')}</option>
      {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      {selected && !presets.some((p) => p.id === selected) && <option value={selected}>{t('seriesPlanDefault.presetMissing')}</option>}
    </>
  );

  return (
    <section className="space-y-2 py-4" aria-label={t('seriesPlanDefault.title')} aria-busy={saving}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
        <div className="min-w-0 flex-1">
          <span className="text-[13px] font-medium leading-snug">{t('seriesPlanDefault.title')}</span>
          <p className="mt-0.5 max-w-[65ch] text-[12px] leading-snug text-muted-foreground">{t('seriesPlanDefault.description')}</p>
        </div>
        <div className="w-full shrink-0 space-y-2 sm:w-80">
          <select aria-label={t('seriesPlanDefault.mode')} className={field} value={value?.mode ?? ''} disabled={saving} onChange={onMode}>
            <option value="">{t('seriesPlanDefault.modeNone')}</option>
            {MODES.map((m) => <option key={m} value={m}>{modeLabel(m)}</option>)}
          </select>
          {value && (
            <>
              <label className="block text-[11.5px] text-muted-foreground">
                {t('seriesPlanDefault.primary')}
                <select className={field} value={value.primaryPresetId ?? ''} disabled={saving} onChange={onPreset('primaryPresetId')}>
                  {presetOptions(value.primaryPresetId)}
                </select>
              </label>
              <label className="block text-[11.5px] text-muted-foreground">
                {t('seriesPlanDefault.fallback')}
                <select className={field} value={value.fallbackPresetId ?? ''} disabled={saving} onChange={onPreset('fallbackPresetId')}>
                  {presetOptions(value.fallbackPresetId)}
                </select>
              </label>
            </>
          )}
          <label className="flex items-start gap-2 text-[12.5px] leading-snug">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={value?.skipDialog === true}
              disabled={saving || !value}
              onChange={(e) => { if (value) void save({ ...value, skipDialog: e.target.checked }); }}
            />
            <span>
              {t('seriesPlanDefault.skip')}
              <span className="block text-[11.5px] text-muted-foreground">{t(value ? 'seriesPlanDefault.skipHint' : 'seriesPlanDefault.skipNeedsMode')}</span>
            </span>
          </label>
        </div>
      </div>
    </section>
  );
}
