/**
 * What the screens, the catalogue's section and its cards read of the
 * Connectors space's gestures (`actions.tsx` provides it).
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { AppCardValue } from '@/components/app-card/app-card-context';
import type { AppView } from '@/plugins-client/mcp-apps/connectors-section';
import type { ConnectorEntry } from './source';

/** What the publisher's consent page answered, as the daemon's callback tells it. */
export type OAuthOutcome = { ok: boolean; id: string | null; error: string | null };

export type ConnectorActions = {
  canManage: boolean;
  /** May give a server to agents (`agents:manage`). */
  canAssign: boolean;
  outcome: OAuthOutcome | null;
  entry: (id: string) => ConnectorEntry | undefined;
  consentUrl: (id: string) => string | null;
  /** The agents using a connector, drawn for a card; nothing when unknown or none. */
  holders: (id: string) => ReactNode;
  /** The `apps.card` value of a catalogue entry. */
  cardValue: (view: AppView, vaultOff?: boolean) => AppCardValue;
  connect: (view: AppView, key?: string) => Promise<boolean>;
  disconnect: (view: AppView) => Promise<boolean>;
  signIn: (id: string, returnPath?: '/apps') => Promise<boolean>;
  remove: (id: string, name: string) => Promise<boolean>;
  /** Opens the form of a new server (`null`) or of this one. */
  edit: (id: string | null) => void;
};

const ActionsContext = createContext<ConnectorActions | null>(null);

/** For the space's screens and tests: a value given as is. */
export const ConnectorActionsContext = ActionsContext.Provider;

export function useConnectorActions(): ConnectorActions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('useConnectorActions() outside the Connectors space');
  return actions;
}

/** For the cards, painted elsewhere too. */
export function useOptionalConnectorActions(): ConnectorActions | null {
  return useContext(ActionsContext);
}
