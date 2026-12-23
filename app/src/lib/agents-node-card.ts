'use client';

import { createContext, useContext } from 'react';
import type { ActiveState } from '@/lib/agent-state';

export { AGENTS_NODE_CARD_SLOT } from '@/lib/plugin-host/slots';

/** The agent a canvas node card describes, as the canvas read it from the daemon. */
export type AgentNodeCardAgent = {
  /** The identifier: what a message, a task or a chat addresses. */
  name: string;
  /** The name people read: the display name, else the identifier. */
  label: string;
  role: string | null;
  backend: string | null;
  model: string | null;
  /** The agent the daemon addresses its recaps to. */
  main: boolean;
  project: { key: string; label: string; color: string | null } | null;
  workspace: { slug: string; label: string; color: string | null; logo?: string | null } | null;
  /** What the agent is doing now, from the same poll as the node's ring. */
  state: ActiveState;
  /** The mission that state is about; null when idle. */
  mission: { id: string; title: string | null } | null;
  /** Its head, read like `AgentAvatar` reads it (`config.look`, `config.avatar`). */
  face: { emoji: string | null; color: string | null; iconUrl: string | null; look?: unknown; avatar?: unknown };
};

export type AgentNodeCard = {
  agent: AgentNodeCardAgent;
  /** The account may change the agent (`agents:manage`): the model and the full settings are offered. */
  canEdit: boolean;
  /** How the card was opened: a pointer resting on the node, a tap, or the keyboard. */
  openedBy: 'hover' | 'tap' | 'keyboard';
  openChat(): void;
  /** The agent editor, on its first tab. */
  openSettings(): void;
  /** Saves the pair through the agent's config route and reloads the canvas; false when the daemon refused it. */
  setModel(pick: { backend: string; model: string }): Promise<boolean>;
  /** Keeps the card open while something it opened (a picker, a dialog) is on screen. */
  keepOpen(on: boolean): void;
  /** Closes the card and gives the focus back to the node when it had it. */
  close(): void;
};

export const AgentNodeCardContext = createContext<AgentNodeCard | null>(null);

/** For the `agents.node.card` occupant: the agent of the node and what the card may do. `null` outside the card. */
export function useAgentNodeCard(): AgentNodeCard | null {
  return useContext(AgentNodeCardContext);
}
