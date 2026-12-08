'use client';

/**
 * Settings › Chrome extension. The first thing is the connect screen: every profile, one action each, one switch for the agents
 * (`connect-chrome.tsx`), with the pending requests and the one-time code together (`connect-browser.tsx`). Under "Advanced",
 * folded: authorize an extension by its id, the paired extensions to revoke. The token is never displayed.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  authorizeExtension, canMessageExtension, extensionIdFromSearch, EXTENSION_NAME_MAX, isExtensionId,
  listExtensionTokens, revokeExtensionToken, type ExtensionToken,
} from '@/lib/chrome-extension/pairing';
import { t } from '@/lib/i18n';
import { ConnectChromePanel } from './connect-chrome';
import { formatDateTime } from '@/lib/intl';

const INPUT = 'h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-[12.5px] [@media_(pointer:coarse)]:text-[16px]';

const formatDate = (ms: number): string => formatDateTime(ms, { dateStyle: 'medium', timeStyle: 'short' });

function TokenList({ tokens, failed, onRevoke }: { tokens: ExtensionToken[] | null; failed: boolean; onRevoke: (id: string) => void }): ReactElement {
  return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-medium">{t('chromeExtension.list.title')}</h3>
      {failed && <p role="alert" className="text-[12px] text-destructive">{t('chromeExtension.list.loadError')}</p>}
      {tokens !== null && tokens.length === 0 && <p className="text-[12px] text-muted-foreground">{t('chromeExtension.list.empty')}</p>}
      {tokens !== null && tokens.length > 0 && (
        <ul className="space-y-2">
          {tokens.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 rounded-md bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-[13px] font-medium">{row.name}</p>
                {row.remote_origin && <p className="break-all text-[11px] text-muted-foreground" data-testid="token-remote-origin">{t('chromeExtension.list.remote', { origin: row.remote_origin })}</p>}
                <p className="break-all text-[11px] text-muted-foreground">{t('chromeExtension.list.extensionId', { id: row.extension_id })}</p>
                <p className="text-[11px] text-muted-foreground">
                  {row.last_seen_at === null ? t('chromeExtension.list.neverSeen') : t('chromeExtension.list.lastSeen', { date: formatDate(row.last_seen_at) })}
                </p>
              </div>
              <Button type="button" size="sm" variant="outline" className="h-7 text-[12px]" onClick={() => onRevoke(row.id)}>
                {t('chromeExtension.list.revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ChromeExtensionSettings(): ReactElement {
  const [extensionId, setExtensionId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokens, setTokens] = useState<ExtensionToken[] | null>(null);
  const [listFailed, setListFailed] = useState(false);

  const refresh = useCallback(async () => {
    const rows = await listExtensionTokens();
    setListFailed(rows === null);
    if (rows !== null) setTokens(rows);
  }, []);

  useEffect(() => {
    // The extension opens this page with `?extension_id=`.
    setExtensionId(extensionIdFromSearch(window.location.search));
    void refresh();
  }, [refresh]);

  const idTrimmed = extensionId.trim();
  const idInvalid = idTrimmed !== '' && !isExtensionId(idTrimmed);

  const authorize = async (event: FormEvent) => {
    event.preventDefault();
    if (!isExtensionId(idTrimmed)) return;
    setBusy(true);
    setError(null);
    const result = await authorizeExtension({ extensionId: idTrimmed, name });
    setBusy(false);
    // A token may exist even when the hand-over failed: the list shows it, revocable.
    await refresh();
    if (result.ok) { toast.success(t('chromeExtension.authorize.success')); return; }
    setError(t(`chromeExtension.authorize.errors.${result.reason}`));
  };

  const revoke = async (id: string) => {
    if (await revokeExtensionToken(id)) toast.success(t('chromeExtension.list.revoked'));
    else toast.error(t('chromeExtension.list.revokeError'));
    await refresh();
  };

  return (
    <div className="space-y-6">
      <ConnectChromePanel />

      <details className="group space-y-4 rounded-md bg-muted/20 px-4 py-3">
        <summary className="cursor-pointer text-[13px] font-medium">{t('chromeExtension.connect.advanced.title')}</summary>
        <p className="mt-2 max-w-[65ch] text-[12px] leading-snug text-muted-foreground">{t('chromeExtension.connect.advanced.hint')}</p>
        <div className="mt-4 space-y-6">
          <p className="max-w-[65ch] text-[13px] leading-snug text-muted-foreground">{t('chromeExtension.description')}</p>

      <form onSubmit={(event) => void authorize(event)} aria-label={t('chromeExtension.authorize.title')} className="space-y-3 rounded-md bg-muted/30 px-4 py-3">
        <h3 className="text-[13px] font-medium">{t('chromeExtension.authorize.title')}</h3>
        {!canMessageExtension() && <p className="text-[12px] text-muted-foreground">{t('chromeExtension.authorize.notChrome')}</p>}
        <label className="block space-y-1 text-[12px]">
          <span>{t('chromeExtension.authorize.idLabel')}</span>
          <input
            className={INPUT}
            spellCheck={false}
            autoComplete="off"
            maxLength={32}
            aria-invalid={idInvalid}
            value={extensionId}
            onChange={(event) => setExtensionId(event.target.value)}
          />
          {idInvalid && <span role="alert" className="block text-[11px] text-destructive">{t('chromeExtension.authorize.errors.invalid_id')}</span>}
        </label>
        <label className="block space-y-1 text-[12px]">
          <span>{t('chromeExtension.authorize.nameLabel')}</span>
          <input className={INPUT} maxLength={EXTENSION_NAME_MAX} placeholder={t('chromeExtension.authorize.namePlaceholder')} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
        <Button type="submit" size="sm" className="h-7 text-[12px]" disabled={busy || !isExtensionId(idTrimmed)}>
          {busy ? t('chromeExtension.authorize.working') : t('chromeExtension.authorize.submit')}
        </Button>
      </form>

      <TokenList tokens={tokens} failed={listFailed} onRevoke={(id) => void revoke(id)} />

        </div>
      </details>
    </div>
  );
}
