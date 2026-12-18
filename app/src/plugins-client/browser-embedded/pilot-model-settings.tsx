'use client';

/**
 * Settings › Access & network › Browser: the optional navigation pilot of the
 * signed-in account (task f9a3e077). A graft of the Browser tab
 * (`settings.browser`), registered by the client half of
 * `@timon/browser-embedded` like any plugin would.
 *
 * The daemon owns the list (`GET /api/native-browser/pilot-model`): only the
 * backends and models it can run as a tool-less one-shot for this account. It
 * becomes the `filter` of the shared ModelPicker. Off is the default; the
 * mission's account keeps everything on the provider the mission already
 * uses; another model is the one choice that sends data elsewhere, so it says
 * so. Whatever the choice, an unavailable pilot hands the decision back to
 * the agent, which is why every status line ends on that fallback.
 */

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { ModelPickerPopover, type ModelPickerFilter } from '@/components/model-picker';
import { SegmentedChoice } from '@/components/settings/row-controls';
import { apiErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';

export type PilotChoice = 'off' | 'inherit' | { backend: string; model: string };
export type PilotBackend = { id: string; label: string; models: Array<{ slug: string; label: string; tier?: string }> };
type View = { value: PilotChoice; backends: PilotBackend[] };
type Mode = 'off' | 'inherit' | 'model';

const ENDPOINT = '/api/ui/native-browser/pilot-model';

export function pilotMode(value: PilotChoice): Mode {
  return typeof value === 'string' ? value : 'model';
}

/** Only what the daemon offers: its backends, and the models it lists for each. */
export function pilotModelFilter(backends: readonly PilotBackend[]): ModelPickerFilter {
  return (backend, model) => backends.some((b) => b.id === backend.id && b.models.some((m) => m.slug === model.slug));
}

/** The line under the control: what the choice does, then where the decision goes when the pilot cannot answer. */
export function pilotStatus(value: PilotChoice, backends: readonly PilotBackend[], picking: boolean): string {
  if (picking) return t('browserPanel.pilot.statusPicking');
  if (value === 'off') return t('browserPanel.pilot.statusOff');
  if (value === 'inherit') return t('browserPanel.pilot.statusInherit');
  const backend = backends.find((b) => b.id === value.backend);
  const model = backend?.models.find((m) => m.slug === value.model);
  if (!backend || !model) return t('browserPanel.pilot.statusUnavailable', { model: value.model });
  return t('browserPanel.pilot.statusModel', { provider: backend.label, model: model.label });
}

export function BrowserPilotSettings(): ReactElement | null {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  /** "Another model" pressed, nothing picked yet: nothing is written until a pick. */
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(ENDPOINT, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) { setFailed(true); return; }
      setView(await r.json() as View);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const backends = view?.backends;
  const filter = useMemo(() => pilotModelFilter(backends ?? []), [backends]);

  const save = async (value: PilotChoice) => {
    if (!view) return;
    const previous = view;
    setView({ ...view, value });
    setSaving(true);
    try {
      const r = await fetch(ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      const body = await r.json().catch(() => ({})) as unknown;
      if (!r.ok) {
        toast.error(apiErrorMessage(body, t('browserPanel.pilot.saveError')));
        setView(previous);
        return;
      }
      setView(body as View);
    } catch {
      toast.error(t('browserPanel.pilot.saveError'));
      setView(previous);
    } finally {
      setSaving(false);
    }
  };

  // No account behind the request (operator token, first run): the choice is
  // per account, so there is nothing to paint.
  if (failed) return null;
  if (!view) return <p role="status" className="py-4 text-[12px] text-muted-foreground">{t('browserPanel.pilot.loading')}</p>;

  const mode: Mode = picking ? 'model' : pilotMode(view.value);
  const title = t('browserPanel.pilot.title');
  const choices = [
    { id: 'off' as const, label: t('browserPanel.pilot.off') },
    { id: 'inherit' as const, label: t('browserPanel.pilot.inherit') },
    { id: 'model' as const, label: t('browserPanel.pilot.model') },
  ];

  const onMode = (next: Mode) => {
    if (next === 'model') {
      setPicking(true);
      setOpen(true);
      return;
    }
    setPicking(false);
    setOpen(false);
    void save(next);
  };

  return (
    <section className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-8" aria-label={title} aria-busy={saving} data-browser-pilot="">
      <div className="min-w-0 flex-1">
        <span className="text-[13px] font-medium leading-snug">{title}</span>
        <p className="mt-1 max-w-[65ch] text-[12px] leading-relaxed text-muted-foreground">{t('browserPanel.pilot.description')}</p>
        {view.value !== 'off' && (
          <p className="mt-1 text-[11px] text-muted-foreground/80">
            {t('settingsPage.defaultValue', { value: t('browserPanel.pilot.off') })}
          </p>
        )}
      </div>
      <div className="flex w-full shrink-0 flex-col items-end gap-2 sm:w-80">
        <SegmentedChoice name="browser-pilot" label={title} options={choices} value={mode} disabled={saving} onChoose={onMode} />
        {mode === 'model' && (
          <ModelPickerPopover
            value={typeof view.value === 'object' ? view.value : null}
            onChange={(pick) => {
              if (!pick) return;
              setPicking(false);
              void save({ backend: pick.backend, model: pick.model });
            }}
            filter={filter}
            disabled={saving}
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              // Closed without a pick: the choice goes back to what is stored.
              if (!next) setPicking(false);
            }}
            label={t('browserPanel.pilot.pickerLabel')}
            triggerClassName="w-full"
          />
        )}
        <p role="status" className="max-w-[40ch] text-right text-[11.5px] leading-snug text-muted-foreground">
          {pilotStatus(view.value, view.backends, picking)}
        </p>
      </div>
    </section>
  );
}
