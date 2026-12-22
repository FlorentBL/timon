'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { AudioLines, KeyRound } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t } from '@/lib/i18n';
import { notifyGptLiveChanged, useGptLiveStatus, type CodexVoiceStatus } from '@/lib/gpt-live/status';

const SETTING_KEY = 'TIMON_GPT_LIVE_ENABLED';
const SOURCE_KEY = 'TIMON_GPT_LIVE_SOURCE';
const PACE_KEY = 'TIMON_GPT_LIVE_PACE';

type PublicSecretRow = { id: string; name: string };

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
 * GPT-Live in the Voice pane: the on/off switch, and who opens the session —
 * an API key, or the Codex CLI with the person's ChatGPT sign-in.
 *
 * The key is written to the secrets vault with no grant, so no agent ever
 * receives it in its environment — only the daemon reads it to open a
 * session. Like every vault value, it is never shown again once stored.
 */
export function GptLiveSettings(): ReactElement | null {
  const { status, refresh } = useGptLiveStatus();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  // Module disabled, or a caller without access: the section simply isn't there.
  if (!status) return null;

  const source = status.source ?? 'api_key';

  const saveSetting = async (key: string, value: string) => {
    setBusy(true); setError(''); setSaved('');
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

  const saveKey = async () => {
    const value = draft.trim();
    if (!value) return;
    setBusy(true); setError(''); setSaved('');
    try {
      const list = await fetch('/api/ui/secrets', { cache: 'no-store' });
      if (!list.ok) throw new Error(String(list.status));
      const { secrets = [] } = (await list.json()) as { secrets?: PublicSecretRow[] };
      const existing = secrets.find((row) => row.name === status.secretName);
      const res = existing
        ? await fetch(`/api/ui/secrets/${encodeURIComponent(existing.id)}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ value }),
        })
        : await fetch('/api/ui/secrets', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: status.secretName, value, grants: [], note: 'GPT-Live voice (daemon only)' }),
        });
      if (!res.ok) throw new Error(String(res.status));
      setDraft('');
      setSaved(t('gptLiveSettings.keySaved'));
      await refresh();
      notifyGptLiveChanged();
    } catch (e) {
      setError((e as Error).message === '403' ? t('gptLiveSettings.keyForbidden') : t('gptLiveSettings.keyFailed'));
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

      <label className="flex cursor-pointer items-start justify-between gap-6 rounded-lg border border-border p-4">
        <span>
          <span className="block text-[13px] font-medium leading-snug">{t('gptLiveSettings.enable')}</span>
          <span className="mt-0.5 block max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
            {source === 'codex' ? t('gptLiveSettings.enableDescriptionCodex') : t('gptLiveSettings.enableDescription')}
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

      <div className="space-y-2 rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] font-medium leading-snug">{t('gptLiveSettings.source')}</p>
          <Select value={source} disabled={busy} onValueChange={(value) => { void saveSetting(SOURCE_KEY, value); }}>
            <SelectTrigger className="h-7 w-72 max-w-full text-[12px]" aria-label={t('gptLiveSettings.source')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="api_key">{t('gptLiveSettings.sourceApiKey')}</SelectItem>
              <SelectItem value="codex">{t('gptLiveSettings.sourceCodex')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {source === 'codex' && <CodexState />}
        {source === 'codex' && error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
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

      {source === 'api_key' && <div className="rounded-lg border border-border p-4">
        <p className="flex items-center gap-2 text-[13px] font-medium leading-snug">
          <KeyRound className="size-3.5" aria-hidden />
          {t('gptLiveSettings.key')}
          <span className={status.hasKey ? 'text-[12px] font-normal text-emerald-600' : 'text-[12px] font-normal text-muted-foreground'}>
            {status.hasKey ? t('gptLiveSettings.keyPresent') : t('gptLiveSettings.keyMissing')}
          </span>
        </p>
        <p className="mt-0.5 max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
          {t('gptLiveSettings.keyDescription', { name: status.secretName })}
        </p>
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(event) => { event.preventDefault(); void saveKey(); }}
        >
          <Input
            type="password"
            autoComplete="off"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={status.hasKey ? t('gptLiveSettings.keyReplacePlaceholder') : 'sk-…'}
            aria-label={t('gptLiveSettings.key')}
            className="h-7 max-w-xs text-[12px]"
          />
          <Button type="submit" variant="outline" size="sm" className="h-7 text-[12px]" disabled={busy || !draft.trim()}>
            {status.hasKey ? t('gptLiveSettings.replaceKey') : t('gptLiveSettings.saveKey')}
          </Button>
        </form>
        {saved && <p role="status" className="mt-2 text-[12px] text-emerald-600">{saved}</p>}
        {error && <p role="alert" className="mt-2 text-[12px] text-destructive">{error}</p>}
        {status.enabled && !status.hasKey && (
          <p className="mt-2 text-[12px] text-amber-600">{t('gptLiveSettings.needsKey')}</p>
        )}
      </div>}
    </section>
  );
}
