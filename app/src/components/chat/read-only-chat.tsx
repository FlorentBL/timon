'use client';

/**
 * What stands in the composer's place in a conversation shared with the
 * person read-only (`chat.read-only`, boot slot).
 *
 * The page mounts the slot, not the bar: a plugin may redraw it. The occupant
 * reads `useReadOnlyChat()` and has nothing else to go on: the thread, the
 * approval cards and every gesture of the owner are withheld by the page, and
 * refused by the daemon whatever is drawn here.
 */

import { createContext, useCallback, useContext, useMemo, type ReactElement } from 'react';
import { toast } from 'sonner';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { leaveSharedMission } from '@/lib/mission-sharing';
import { t } from '@/lib/i18n';
import { SlotSingle } from '@/lib/plugin-host/render';
import { CHAT_READ_ONLY_SLOT } from '@/lib/plugin-host/slots';
import type { MissionOwner } from './chat-types';

export type ReadOnlyChatValue = {
  /** The conversation's owner, `null` while the detail has not named them. */
  owner: MissionOwner | null;
  /** Stops following the conversation: it leaves the person's list. Resolves true once the daemon recorded it. */
  leave: () => Promise<boolean>;
};

const ReadOnlyChatContext = createContext<ReadOnlyChatValue | null>(null);

/** Readable by a plugin that takes the slot. `null` outside a read-only chat. */
export function useReadOnlyChat(): ReadOnlyChatValue | null {
  return useContext(ReadOnlyChatContext);
}

export function ChatReadOnlySlot({
  missionId, owner, onLeft,
}: {
  missionId: string;
  owner: MissionOwner | null;
  /** The conversation is no longer the person's to read: the page moves off it. */
  onLeft: () => void;
}): ReactElement {
  const me = useMe();
  const accountId = actingUser(me)?.id ?? null;
  const leave = useCallback(async (): Promise<boolean> => {
    if (!accountId) return false;
    const outcome = await leaveSharedMission(missionId, accountId, t('missionSharing.leaveFailed'));
    if (!outcome.ok) {
      toast.error(outcome.message);
      return false;
    }
    onLeft();
    return true;
  }, [accountId, missionId, onLeft]);
  const value = useMemo<ReadOnlyChatValue>(() => ({ owner, leave }), [owner, leave]);
  return (
    <ReadOnlyChatContext.Provider value={value}>
      <SlotSingle name={CHAT_READ_ONLY_SLOT} />
    </ReadOnlyChatContext.Provider>
  );
}
