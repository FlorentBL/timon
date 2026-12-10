/**
 * The "Foreground, free pointer" mode (`virtual`): what is known of an application's way with events posted
 * to its process (desktop/native/macos-computer-use/PROTOCOL.md, "Free pointer"). Two short lists, by bundle
 * identifier or name, from the study of that section:
 *
 * - `works`: offered in this mode when a person adds the application from the open windows;
 * - `refuses`: refused up front with `computer_virtual_input_unsupported`, which proposes the Foreground mode.
 *
 * Anything else is `unknown`: the mode may be chosen, and a typed text the window did not take refuses the
 * application for the rest of the session. Never a silent switch to the real pointer.
 */
import type { AppIdentity } from './computer-use-windows.js';

export type VirtualInputSupport = 'works' | 'refuses' | 'unknown';

/**
 * Cocoa text applications: their key window's first responder takes posted keys, in front or behind
 * (expected; to be confirmed by the probe on a real session, PROTOCOL.md).
 */
export const VIRTUAL_INPUT_WORKS: readonly string[] = Object.freeze([
  'com.apple.TextEdit', 'TextEdit',
  'com.apple.Notes', 'Notes',
]);

/** None measured yet: an entry goes here once the probe shows the application ignores posted events. */
export const VIRTUAL_INPUT_REFUSES: readonly string[] = Object.freeze([]);

const normalize = (value: string): string => value.trim().toLowerCase();

function names(app: AppIdentity | null): string[] {
  if (!app) return [];
  return [app.bundle, app.name, app.exe].filter((name): name is string => !!name).map(normalize);
}

/** What the lists say of this application. `refuses` wins over `works`: the stricter reading. */
export function virtualInputSupport(
  app: AppIdentity | null, lists: { works: readonly string[]; refuses: readonly string[] } = { works: VIRTUAL_INPUT_WORKS, refuses: VIRTUAL_INPUT_REFUSES },
): VirtualInputSupport {
  const own = names(app);
  if (own.length === 0) return 'unknown';
  if (lists.refuses.some((entry) => own.includes(normalize(entry)))) return 'refuses';
  if (lists.works.some((entry) => own.includes(normalize(entry)))) return 'works';
  return 'unknown';
}

/** The key an application is remembered by when it refused a posted text: its bundle, else its name. */
export function virtualInputKey(app: AppIdentity | null): string | null {
  const key = app?.bundle || app?.name || app?.exe;
  return key ? normalize(key) : null;
}
