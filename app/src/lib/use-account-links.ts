'use client';

import { useCallback, useEffect, useState } from 'react';
import { t } from './i18n';
import { fetchAccountLinks, sortAccountLinks, type AccountLink } from './plugin-account-links';
import { sseOn } from './sse-stream';

export type AccountLinksState = {
  /** `null` until the first answer. */
  links: AccountLink[] | null;
  error: string | null;
  reload: () => void;
};

/**
 * The account links a screen shows, kept current: the daemon signals every
 * change (`account_links_changed`, ids only) to the holder and the superadmins.
 */
export function useAccountLinks({ all = false, pluginId, enabled = true }: {
  all?: boolean;
  pluginId?: string;
  enabled?: boolean;
} = {}): AccountLinksState {
  const [links, setLinks] = useState<AccountLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) return;
    return sseOn('account_links_changed', reload);
  }, [enabled, reload]);

  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    fetchAccountLinks({ all, pluginId }, abort.signal).then(
      (next) => {
        if (abort.signal.aborted) return;
        setLinks(sortAccountLinks(next));
        setError(null);
      },
      (failure: unknown) => {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : t('accountLinks.errors.load'));
      },
    );
    return () => abort.abort();
  }, [all, pluginId, enabled, revision]);

  return { links: enabled ? links : null, error: enabled ? error : null, reload };
}
