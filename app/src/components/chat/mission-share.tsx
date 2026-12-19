'use client';

/**
 * The dialog an owner shares a conversation from (`mission.share`, boot slot).
 *
 * The conversation's menu mounts the slot when "Share…" is chosen; the
 * occupant reads `useMissionShare()` for which conversation it is and how to
 * close. Who may be offered, and whether the caller owns it, are the routes'
 * to decide: the dialog only shows what they answer.
 */

import { createContext, useContext, useMemo, type ReactElement } from 'react';
import { SlotSingle } from '@/lib/plugin-host/render';
import { MISSION_SHARE_SLOT } from '@/lib/plugin-host/slots';

export type MissionShareValue = {
  missionId: string;
  /** The conversation's name as the list shows it. */
  title: string;
  close: () => void;
};

const MissionShareContext = createContext<MissionShareValue | null>(null);

/** Readable by a plugin that takes the slot. `null` outside a share dialog. */
export function useMissionShare(): MissionShareValue | null {
  return useContext(MissionShareContext);
}

export function MissionShareSlot({ missionId, title, onClose }: { missionId: string; title: string; onClose: () => void }): ReactElement {
  const value = useMemo<MissionShareValue>(() => ({ missionId, title, close: onClose }), [missionId, title, onClose]);
  return (
    <MissionShareContext.Provider value={value}>
      <SlotSingle name={MISSION_SHARE_SLOT} />
    </MissionShareContext.Provider>
  );
}
