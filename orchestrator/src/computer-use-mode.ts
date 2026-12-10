/**
 * How an application is driven by computer use, shared by the agents' config, the conversation grants and
 * the machines' policies. A leaf module: it imports nothing.
 *
 * - `foreground`: the screen, the real pointer and keyboard;
 * - `virtual` ("Foreground, free pointer", macOS): the application's own window, events posted to its
 *   process, the person keeps their pointer and keyboard;
 * - `background`: accessibility only.
 */
export type ComputerUseMode = 'foreground' | 'virtual' | 'background';

export const COMPUTER_USE_MODES: readonly ComputerUseMode[] = Object.freeze(['foreground', 'virtual', 'background']);

export function isComputerUseMode(value: unknown): value is ComputerUseMode {
  return value === 'foreground' || value === 'virtual' || value === 'background';
}

/** How much a mode lets an agent take from the person: background < virtual < foreground. */
export function computerUseModeRank(mode: ComputerUseMode): number {
  return mode === 'background' ? 0 : mode === 'virtual' ? 1 : 2;
}

/** The stricter of two modes: what two lists naming the same application both allow. */
export function stricterComputerUseMode(a: ComputerUseMode, b: ComputerUseMode): ComputerUseMode {
  return computerUseModeRank(a) <= computerUseModeRank(b) ? a : b;
}

/** The looser of the modes of a list, or `foreground` for an empty one: the default a list implies. */
export function loosestComputerUseMode(modes: readonly ComputerUseMode[]): ComputerUseMode {
  if (modes.length === 0) return 'foreground';
  return modes.reduce((best, mode) => (computerUseModeRank(mode) > computerUseModeRank(best) ? mode : best));
}
