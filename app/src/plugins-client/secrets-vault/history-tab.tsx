'use client';

/** "History" tab: who received or used this secret, newest first. Never a value. */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChatLink } from '@/components/chat/chat-link';
import { chatMissionHref } from '@/lib/chat-island-params';
import { t } from '@/lib/i18n';
import { formatDateTime } from '@/lib/intl';
import { ACCESS_KIND_KEYS, mergeAccess, type SecretAccessEntry, type SecretGroup } from '@/lib/secrets';
import { listAccess } from './api';

export function HistoryTab({ group }: { group: SecretGroup }): React.ReactElement {
  const [entries, setEntries] = useState<SecretAccessEntry[] | null>(null);
  const ids = group.rows.map((r) => r.id).join(',');

  useEffect(() => {
    let live = true;
    setEntries(null);
    void Promise.all(ids.split(',').map((id) => listAccess(id)))
      .then((lists) => { if (live) setEntries(mergeAccess(lists)); })
      .catch((err: unknown) => {
        if (live) setEntries([]);
        toast.error(err instanceof Error ? err.message : String(err));
      });
    return () => { live = false; };
  }, [ids]);

  if (entries === null) return <p className="text-[13px] text-muted-foreground">{t('common.loading')}</p>;
  if (entries.length === 0) return <p className="text-[13.5px] text-muted-foreground">{t('secretsPage.history.empty')}</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {entries.map((entry) => (
        <li key={`${entry.secret_id}:${entry.id}`} className="flex items-baseline gap-4 py-2 text-[13.5px]">
          <span className="min-w-0 flex-1">
            <span>
              {t(ACCESS_KIND_KEYS[entry.kind] ?? 'secretsPage.history.kind.inject')}
              {entry.agent ? ` · ${entry.agent}` : ''}
              {entry.outcome === 'denied' ? ` · ${t('secretsPage.history.denied')}` : ''}
            </span>
            {entry.mission_id ? (
              <ChatLink href={chatMissionHref(entry.mission_id)} className="ml-2 text-[12.5px] text-primary hover:underline">
                {t('secretsPage.history.mission')}
              </ChatLink>
            ) : null}
            {entry.detail ? <span className="block text-[12.5px] text-muted-foreground">{entry.detail}</span> : null}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[12.5px] tabular-nums text-muted-foreground">
            {formatDateTime(entry.at, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
        </li>
      ))}
    </ul>
  );
}
