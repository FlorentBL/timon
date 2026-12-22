import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * The switch that seals every account connector. The saver it calls closes over
 * the agent on screen (its id, and the value to roll back to), so a click runs
 * the latest one: a saver frozen at the first render would write the next
 * agent's switch to the previous agent. The callback itself never changes: the
 * mission sheet receives it, and a new one at each render of the page had the
 * sheet and the page's frame render again every time.
 */
export function useNoAccountConnectorsToggle(
  save: (patch: { no_account_connectors: boolean }) => void,
): (next: boolean) => void {
  const latest = useRef(save);
  useLayoutEffect(() => { latest.current = save; });
  return useCallback((next: boolean) => latest.current({ no_account_connectors: next }), []);
}
