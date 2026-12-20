'use client';

/**
 * "Shared with me": the conversations other accounts opened to the person,
 * read-only. A card of the chat rails (`cockpit.widget`), framed by the host
 * like any other: it reads the daemon's list and nothing else.
 *
 * Information takes the width; the one gesture, stop following, is a picto at
 * the row's end. Opening a row goes to the chat, which draws it read-only.
 */

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { ChatLink } from '@/components/chat/chat-link';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { chatHref } from '@/lib/chat-island-params';
import { formatRelativeTime } from '@/lib/intl';
import { fetchSharedMissions, leaveSharedMission, type SharedMission } from '@/lib/mission-sharing';
import { t } from '@/lib/i18n';

/** A list nobody watches goes stale: re-read it now and then, and when the tab comes back. */
const REFRESH_MS = 60_000;

export function SharedWithMeWidget(): ReactElement {
  const accountId = actingUser(useMe())?.id ?? null;
  const [missions, setMissions] = useState<SharedMission[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const outcome = await fetchSharedMissions(t('missionSharing.loadFailed'));
    setFailed(!outcome.ok);
    if (outcome.ok) setMissions(outcome.value);
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  async function leave(mission: SharedMission): Promise<void> {
    if (!accountId) return;
    const outcome = await leaveSharedMission(mission.id, accountId, t('missionSharing.leaveFailed'));
    if (!outcome.ok) {
      toast.error(outcome.message);
      return;
    }
    setMissions((previous) => previous?.filter((entry) => entry.id !== mission.id) ?? previous);
  }

  if (failed && missions === null) return <p role="alert" className="m-0 px-3 py-3 text-[12.5px] text-muted-foreground">{t('missionSharing.loadFailed')}</p>;
  if (missions === null) return <p role="status" className="m-0 px-3 py-3 text-[12.5px] text-muted-foreground">{t('missionSharing.loading')}</p>;
  if (missions.length === 0) return <p className="m-0 px-3 py-3 text-[12.5px] text-muted-foreground">{t('missionSharing.sharedWithMe.none')}</p>;

  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-1.5" data-shared-with-me="">
      {missions.map((mission) => {
        const title = mission.title ?? mission.agent_name;
        const by = mission.owner.name ?? t('missionSharing.unknownAccount');
        return (
          <li key={mission.id} className="group flex items-center gap-1 rounded-lg hover:bg-muted/60">
            <ChatLink
              href={chatHref(mission.agent_name, mission.id)}
              className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-2.5 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={title}
            >
              <span className="truncate text-[13px] font-medium">{title}</span>
              <span className="truncate text-[11.5px] tabular-nums text-muted-foreground">
                {t('missionSharing.sharedWithMe.by', { name: by })} · {formatRelativeTime(mission.shared_at)}
              </span>
            </ChatLink>
            <button
              type="button"
              title={t('missionSharing.leave')}
              aria-label={t('missionSharing.leaveNamed', { title })}
              onClick={() => void leave(mission)}
              className="mr-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
            >
              <LogOut aria-hidden className="size-3.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
