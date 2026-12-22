'use client';

/**
 * The "Secrets" card of the conversation: the vault's own card
 * (`secrets-vault/sheets/mission-secrets-widget`) with, above it, one quiet
 * row per secret that was opened to the mission's agent or project AFTER the
 * mission began ("opened at 14:02, after the launch" under its name), and whether a
 * `secret exec` followed. Nothing is shown when nothing was opened late, or
 * when the vault holds no date for the opening. Theme colours only.
 */

import { useEffect, useState, type ReactElement } from 'react';
import dynamic from 'next/dynamic';
import { useChatRail } from '@/components/chat/chat-rails';
import type { WidgetProps } from '@/components/widget-host/widget-props';
import { formatTime } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { SecretList, SecretRow, SheetLabel } from '../secrets-vault/sheets/sheet-parts';
import { fetchMissionJournal, openedAfterLaunch, openedPhrase, type OpenedAfterLaunch } from '@/lib/secrets-effective';

const VaultMissionSecrets = dynamic<WidgetProps>(
  () => import('../secrets-vault/sheets/mission-secrets-widget').then((m) => m.MissionSecretsWidget),
  { ssr: false },
);

/** Slow on purpose, like the card below it: an opening is a human gesture, not a tick. */
const POLL_MS = 20_000;

function useOpenedAfterLaunch(missionId: string | null): OpenedAfterLaunch[] {
  const [opened, setOpened] = useState<OpenedAfterLaunch[]>([]);
  useEffect(() => {
    if (!missionId) { setOpened([]); return undefined; }
    let controller = new AbortController();
    const read = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      void fetchMissionJournal(missionId, signal).then((result) => {
        if (signal.aborted) return;
        // A refused or failed read says nothing here: the card below reports it.
        setOpened(result.ok ? openedAfterLaunch(result.data.started_at, result.data.granted, result.data.access) : []);
      }).catch(() => { /* aborted: a newer read answers */ });
    };
    read();
    const timer = setInterval(() => { if (!document.hidden) read(); }, POLL_MS);
    return () => { clearInterval(timer); controller.abort(); };
  }, [missionId]);
  return opened;
}

export function MissionSecretsCard(props: WidgetProps): ReactElement | null {
  const chat = useChatRail();
  const opened = useOpenedAfterLaunch(chat?.currentMissionId ?? null);
  if (!chat) return null;
  return (
    <div className="flex flex-col">
      {opened.length > 0 ? (
        <section className="px-3 pt-3" data-secrets-opened-after-launch="">
          <SheetLabel>{t('secretsViews.opened.title')}</SheetLabel>
          <SecretList label={t('secretsViews.opened.title')}>
            {opened.map((entry) => {
              const phrase = openedPhrase(entry, formatTime(entry.at));
              return <SecretRow key={entry.secret_id} name={entry.name} line={t(phrase.key, phrase.vars)} />;
            })}
          </SecretList>
        </section>
      ) : null}
      <VaultMissionSecrets {...props} />
    </div>
  );
}
