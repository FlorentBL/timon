'use client';

/**
 * Settings → Computer use: the agent's own cursor, drawn by Cua Driver, and the optional virtual screen it
 * works on. A change is saved at once and applies from the agent's next session.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import {
  CURSOR_DISPLAY_MAX, CURSOR_DISPLAY_MIN, CURSOR_GLIDE_MAX_MS, CURSOR_STYLES, CURSOR_TIMINGS, sendCursorSettings, type CursorSettings,
} from '@/lib/computer-use';

export function ComputerUseCursorView({ settings, busy, onChange }: {
  settings: CursorSettings;
  busy: boolean;
  onChange: (patch: Partial<CursorSettings>) => void;
}): React.ReactElement {
  const number = (key: 'glideMs' | 'displayWidth' | 'displayHeight', min: number, max: number) => (
    <Input
      type="number" min={min} max={max} defaultValue={settings[key]} disabled={busy} className="h-8 w-24"
      aria-label={t(`computerCursor.${key}`)}
      onBlur={(event) => {
        const value = Number(event.currentTarget.value);
        if (Number.isInteger(value) && value >= min && value <= max) { if (value !== settings[key]) onChange({ [key]: value }); return; }
        event.currentTarget.value = String(settings[key]);
        toast.error(t('computerCursor.outOfRange', { min, max }));
      }}
    />
  );
  return (
    <div className="mt-2 rounded-lg bg-muted/30 px-3.5 py-3" data-computer-cursor>
      <div className="text-[13px] font-medium">{t('computerCursor.title')}</div>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('computerCursor.hint')}</p>
      <label className="mt-2 flex items-center justify-between gap-3 text-[12.5px]">
        <span>{t('computerCursor.enabled')}</span>
        <Switch checked={settings.enabled} disabled={busy} onCheckedChange={(enabled) => onChange({ enabled })} data-computer-cursor-enabled />
      </label>
      {settings.enabled && (
        <div className="mt-2 space-y-2 text-[12.5px]">
          <div className="flex items-center justify-between gap-3">
            <span>{t('computerCursor.style')}</span>
            <Select value={settings.style} onValueChange={(style) => onChange({ style: style as CursorSettings['style'] })} disabled={busy}>
              <SelectTrigger className="h-8 w-48" aria-label={t('computerCursor.style')}><SelectValue /></SelectTrigger>
              <SelectContent>{CURSOR_STYLES.map((style) => <SelectItem key={style} value={style}>{t(`computerCursor.style_${style}`)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>{t('computerCursor.timing')}</span>
            <Select value={settings.timing} onValueChange={(timing) => onChange({ timing: timing as CursorSettings['timing'] })} disabled={busy}>
              <SelectTrigger className="h-8 w-48" aria-label={t('computerCursor.timing')}><SelectValue /></SelectTrigger>
              <SelectContent>{CURSOR_TIMINGS.map((timing) => <SelectItem key={timing} value={timing}>{t(`computerCursor.timing_${timing}`)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>{t('computerCursor.glideMs')}</span>
            {number('glideMs', 0, CURSOR_GLIDE_MAX_MS)}
          </div>
          <p className="text-[11.5px] text-muted-foreground">{t('computerCursor.glideHint')}</p>
        </div>
      )}
      <label className="mt-3 flex items-center justify-between gap-3 text-[12.5px]">
        <span>{t('computerCursor.virtualDisplay')}</span>
        <Switch checked={settings.virtualDisplay} disabled={busy} onCheckedChange={(virtualDisplay) => onChange({ virtualDisplay })} data-computer-cursor-virtual />
      </label>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('computerCursor.virtualHint')}</p>
      {settings.virtualDisplay && (
        <div className="mt-2 flex items-center gap-2 text-[12.5px]">
          <span>{t('computerCursor.displaySize')}</span>
          {number('displayWidth', CURSOR_DISPLAY_MIN, CURSOR_DISPLAY_MAX)}
          <span aria-hidden>×</span>
          {number('displayHeight', CURSOR_DISPLAY_MIN, CURSOR_DISPLAY_MAX)}
        </div>
      )}
      <p className="mt-2 text-[11.5px] text-muted-foreground">{t('computerCursor.appliesNext')}</p>
    </div>
  );
}

export function ComputerUseCursor({ load = sendCursorSettings }: { load?: typeof sendCursorSettings } = {}): React.ReactElement | null {
  const [settings, setSettings] = useState<CursorSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void load().then((next) => { if (!cancelled) setSettings(next); });
    return () => { cancelled = true; };
  }, [load]);
  const change = useCallback(async (patch: Partial<CursorSettings>) => {
    setBusy(true);
    const next = await load(patch);
    setBusy(false);
    if (!next) { toast.error(t('computerCursor.saveFailed')); return; }
    setSettings(next);
  }, [load]);
  // The desktop did not answer (a browser, or the app is closed): the setup card above says so.
  if (!settings) return null;
  return <ComputerUseCursorView settings={settings} busy={busy} onChange={(patch) => void change(patch)} />;
}
