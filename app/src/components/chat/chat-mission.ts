import { useMemo } from 'react';
import { useChatRail, type ChatRailValue } from './chat-rails';

/**
 * What a plugin learns about the chat column it is painted in (client API 24).
 * A projection of `ChatRailValue`, on purpose: its `onPick` and its lists
 * would otherwise become public contract.
 */
export type ChatMissionView = {
  /** The conversation this chat column shows; null before one is picked. */
  missionId: string | null;
  agentId: string;
  /** The project the column's agent belongs to, when it has one. */
  project: string | null;
};

export function chatMissionOf(rail: ChatRailValue | null): ChatMissionView | null {
  if (!rail) return null;
  return { missionId: rail.currentMissionId, agentId: rail.agentId, project: rail.slug };
}

/**
 * The conversation shown in the chat column the caller is painted in, or
 * `null` outside a chat column. Each chat island has its own provider, so two
 * chats side by side give each widget the mission of its own island.
 */
export function useChatMission(): ChatMissionView | null {
  const rail = useChatRail();
  const missionId = rail?.currentMissionId ?? null;
  const agentId = rail?.agentId ?? null;
  const project = rail?.slug ?? null;
  // Stable between renders while the three values hold: a widget may list it
  // in an effect's dependencies.
  return useMemo(
    () => (agentId === null ? null : { missionId, agentId, project }),
    [missionId, agentId, project],
  );
}
