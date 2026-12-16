'use client';

/**
 * The "Secrets" card of the conversation on screen: what its mission received
 * at launch, and what it did with secrets since (broker, refusals, requests,
 * erase, fill), read from the access journal by mission. Never a value: the
 * journal has none.
 *
 * Whether a secret was opened to the agent or the project AFTER the launch is
 * not shown: a grant carries no date in the vault today (`secret_grants` has
 * no timestamp), and a date inferred from anything else would be invented.
 */

import { useEffect, useRef, type ReactElement } from 'react';
import { useChatRail } from '@/components/chat/chat-rails';
import { formatTime } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { fetchMissionJournal, journalPhrase, splitMissionJournal } from '@/lib/secrets-effective';
import { ReadState, SecretList, SecretRow, SheetLabel, SheetNote, tr, useSecretsRead } from './sheet-parts';

/** Slow on purpose: a mission's secrets change at its start and at a tool call, not by the second. */
export const MISSION_SECRETS_POLL_MS = 20_000;

export function MissionSecretsView({ missionId }: { missionId: string }): ReactElement {
  const { loaded, reload } = useSecretsRead((signal) => fetchMissionJournal(missionId, signal), [missionId]);
  useInterval(reload, MISSION_SECRETS_POLL_MS);
  const lines = loaded.state === 'ready' ? splitMissionJournal(loaded.data.access) : null;

  return (
    <div className="flex flex-col gap-5 p-3" data-mission-secrets="">
      <ReadState loaded={loaded} />
      {lines ? (
        <>
          <section>
            <SheetLabel>{t('secretsViews.sheet.mission.received')}</SheetLabel>
            {lines.received.length === 0 ? <SheetNote>{t('secretsViews.sheet.mission.receivedNone')}</SheetNote> : (
              <SecretList label={t('secretsViews.sheet.mission.received')}>
                {lines.received.map((line) => <SecretRow key={line.id} name={line.name} />)}
              </SecretList>
            )}
          </section>
          <section>
            <SheetLabel>{t('secretsViews.sheet.mission.during')}</SheetLabel>
            {lines.during.length === 0 ? <SheetNote>{t('secretsViews.sheet.mission.duringNone')}</SheetNote> : (
              <SecretList label={t('secretsViews.sheet.mission.during')}>
                {lines.during.map((line) => (
                  <SecretRow
                    key={line.id}
                    name={line.name}
                    line={[t('secretsViews.sheet.mission.at', { time: formatTime(line.at) }), tr(journalPhrase(line)), line.detail].filter(Boolean).join(' · ')}
                  />
                ))}
              </SecretList>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

function useInterval(fn: () => void, ms: number): void {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) saved.current(); }, ms);
    return () => clearInterval(timer);
  }, [ms]);
}

/** The rail card: the conversation on screen. Outside a chat it paints nothing. */
export function MissionSecretsWidget(): ReactElement | null {
  const chat = useChatRail();
  if (!chat) return null;
  const missionId = chat.currentMissionId;
  if (!missionId) return <p className="px-3 py-4 text-[12px] text-muted-foreground">{t('secretsViews.sheet.mission.noMission')}</p>;
  return <MissionSecretsView key={missionId} missionId={missionId} />;
}
