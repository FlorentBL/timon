import { activeMachineId, machineLocalStorage } from './machines/machine-storage';
import { FOLD_STORAGE_KEY, parseFoldOverrides } from './graph-fold';
import { PINS_STORAGE_KEY, parsePins } from './graph-pins';
import { forgetSharedRead } from './shared-read';

/** Tells the open views that the agent list changed. */
export const AGENTS_CHANGED_EVENT = 'timon:agents-changed';

/** The agent list every view reads, shared while a read is in flight (`sharedGet`). */
export const AGENTS_LIST_URL = '/api/ui/agents';

export function announceAgentsChanged(): void {
  // The views reload on the event: a read started before the change must not answer them.
  forgetSharedRead(AGENTS_LIST_URL);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AGENTS_CHANGED_EVENT));
}

export type AgentRename = { oldName: string; newName: string };

export function announceAgentRenamed(rename: AgentRename, machineId = activeMachineId()): void {
  // The canvas may be closed when the rename comes from another view.
  try {
    const storage = machineLocalStorage(machineId);
    if (storage) {
      const pins = parsePins(storage.getItem(PINS_STORAGE_KEY));
      const folds = parseFoldOverrides(storage.getItem(FOLD_STORAGE_KEY));
      if (rekeyAgent(pins, rename)) storage.setItem(PINS_STORAGE_KEY, JSON.stringify(Object.fromEntries(pins)));
      if (rekeyAgent(folds, rename)) storage.setItem(FOLD_STORAGE_KEY, JSON.stringify(Object.fromEntries(folds)));
    }
  } catch {
    // Storage can be blocked or full. The rename has already succeeded.
  }
  if (typeof window !== 'undefined' && machineId === activeMachineId()) {
    forgetSharedRead(AGENTS_LIST_URL);
    window.dispatchEvent(new window.CustomEvent<AgentRename>(AGENTS_CHANGED_EVENT, { detail: rename }));
  }
}

export function rekeyAgent<T>(map: Map<string, T>, { oldName, newName }: AgentRename): boolean {
  const value = map.get(oldName);
  if (value === undefined || oldName === newName) return false;
  map.delete(oldName);
  map.set(newName, value);
  return true;
}
