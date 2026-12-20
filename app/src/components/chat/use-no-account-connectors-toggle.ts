import { useCallback } from 'react';

/**
 * The switch that seals every account connector. The saver it calls closes over
 * the agent on screen (its id, and the value to roll back to), so the callback
 * follows the saver: one frozen at the first render would write the next
 * agent's switch to the previous agent.
 */
export function useNoAccountConnectorsToggle(
  save: (patch: { no_account_connectors: boolean }) => void,
): (next: boolean) => void {
  return useCallback((next: boolean) => save({ no_account_connectors: next }), [save]);
}
