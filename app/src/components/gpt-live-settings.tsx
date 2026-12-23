'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { AudioLines } from 'lucide-react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t } from '@/lib/i18n';
import { notifyGptLiveChanged, useGptLiveStatus, type CodexVoiceStatus } from '@/lib/gpt-live/status';

const SETTING_KEY = 'TIMON_GPT_LIVE_ENABLED';
const PACE_KEY = 'TIMON_GPT_LIVE_PACE';

function codexLine(status: CodexVoiceStatus | 'loading' | 'unavailable'): string {
  if (status === 'loading') return t('gptLiveSettings.codexChecking');
  if (status === 'unavailable') return t('gptLiveSettings.codexUnavailable');
  switch (status.state) {
    case 'cli_missing':
      return t('gptLiveSettings.codexCliMissing');
    case 'cli_outdated':
      return t('gptLiveSettings.codexCliOutdated', { version: status.version ?? '?', required: status.required });
    case 'no_account':
      return t('gptLiveSettings.codexNoAccount');
    case 'signed_out':
      return t('gptLiveSettings.codexSignedOut');
    case 'ready':
      return t('gptLiveSettings.codexReady', { version: status.version ?? '?' });
  }
}

/** Whether Codex can open a session for this person: no key to type, only a state to read. */
function CodexState(): ReactElement {
  const [status, setStatus] = useState<CodexVoiceStatus | 'loading' | 'unavailable'>('loading');
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const res = await fetch('/api/ui/gpt-live/codex/status', { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as CodexVoiceStatus;
        if (!gone) setStatus(body);
      } catch {
        if (!gone) setStatus('unavailable');
      }
    })();
    return () => { gone = true; };
  }, []);
  const tone = typeof status === 'string'
    ? 'text-muted-foreground'
    : status.state === 'ready' ? 'text-emerald-600' : 'text-amber-600';
  return <p role="status" className={`text-[12px] leading-snug ${tone}`}>{codexLine(status)}</p>;
}

/**
 * GPT-Live in the Voice pane: the on/off switch with what Codex, which opens the
 * session, can do for this person, and the speaking pace.
 */
export function GptLiveSettings(): ReactElement | null {
  const { status, refresh } = useGptLiveStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Module disabled, or a caller without access: the section simply isn't there.
  if (!status) return null;

  const saveSetting = async (key: string, value: string) => {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/ui/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, value }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await refresh();
      notifyGptLiveChanged();
    } catch {
      setError(t('gptLiveSettings.toggleFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-8 max-w-2xl space-y-5">
      <div>
        <h3 className="flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em]">
          <AudioLines className="size-4" aria-hidden />
          {t('gptLiveSettings.title')}
        </h3>
        <p className="mt-1 max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
          {t('gptLiveSettings.description')}
        </p>
      </div>

      <div className="space-y-2 rounded-lg border border-border p-4">
        <label className="flex cursor-pointer items-start justify-between gap-6">
          <span>
            <span className="block text-[13px] font-medium leading-snug">{t('gptLiveSettings.enable')}</span>
            <span className="mt-0.5 block max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
              {t('gptLiveSettings.enableDescription')}
            </span>
          </span>
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={busy}
            onChange={(event) => { void saveSetting(SETTING_KEY, event.target.checked ? '1' : '0'); }}
            className="mt-1 size-4 shrink-0 accent-primary"
            aria-label={t('gptLiveSettings.enable')}
          />
        </label>
        <CodexState />
        {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
        <p className="text-[13px] font-medium leading-snug">{t('gptLiveSettings.pace')}</p>
        <Select value={status.pace ?? 'normal'} disabled={busy} onValueChange={(value) => { void saveSetting(PACE_KEY, value); }}>
          <SelectTrigger className="h-7 w-72 max-w-full text-[12px]" aria-label={t('gptLiveSettings.pace')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="calm">{t('gptLiveSettings.paceCalm')}</SelectItem>
            <SelectItem value="normal">{t('gptLiveSettings.paceNormal')}</SelectItem>
            <SelectItem value="fast">{t('gptLiveSettings.paceFast')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </section>
  );
}
