'use client';

/**
 * What the occupant of `connectors.access` is painted for (client API 38):
 * "Who can use it?", asked when a server is added, when a service is connected
 * and on a connector's page. The host keeps every read, write and access
 * check: an occupant places what it is handed.
 */
import { createContext, useContext, type ReactNode } from 'react';

export type ConnectorAccessAgent = {
  /** The agent's name, its id. */
  name: string;
  /** The name people read. */
  label: string;
  /** Its picture, drawn by the host. */
  face: ReactNode;
  /** The agent gets the server. */
  checked: boolean;
};

export type ConnectorAccessGroup = {
  /** The project's id; `''` for the agents of no project. */
  id: string;
  label: string;
  agents: ConnectorAccessAgent[];
};

export type ConnectorAccessValue = {
  /** `all`: every agent gets the server, those created later included. */
  mode: 'all' | 'some';
  /** Whether "All of Timon" is one of the choices for this account. */
  offersAll: boolean;
  setMode: (mode: 'all' | 'some') => void;
  /** Whether the agents are listed under the choice. */
  listed: boolean;
  /** Every agent this account may see, by project, the agents of no project first. */
  groups: ConnectorAccessGroup[];
  /** The agents are still being read. */
  loading: boolean;
  /** They could not be read. */
  failed: boolean;
  /** A write is under way, or this account may only read. */
  disabled: boolean;
  /** Gives the server to these agents, or takes it from them. */
  check: (names: string[], checked: boolean) => void;
};

const AccessContext = createContext<ConnectorAccessValue | null>(null);

export const ConnectorAccessProvider = AccessContext.Provider;

/** Readable by the occupant of `connectors.access`; `null` elsewhere. */
export function useConnectorAccess(): ConnectorAccessValue | null {
  return useContext(AccessContext);
}
