/**
 * Minimising Timon's own windows for `minimize_timon`, and putting back exactly those.
 *
 * Electron's own `minimize` and `restore` do the work on the three systems (the taskbar on Windows and
 * Linux, the Dock on macOS): no system command. This file imports no Electron, so it runs under test
 * with simulated windows; a `BrowserWindow` has every method below.
 */

/** What is read and done on one window: the methods of a `BrowserWindow` this needs. */
export interface OwnWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isMinimizable(): boolean;
  isFocusable(): boolean;
  minimize(): void;
  restore(): void;
}

/** What one minimising did: how many windows went down, and how to bring those back. */
export interface MinimizedWindows { count: number; restore: () => void }

/**
 * Minimises the windows a person sees and could minimise themselves. The computer-use bar and the
 * pointer's sheet (not focusable, not minimisable) stay, and a window already minimised is left as it
 * is: `restore` brings back only what this call took down, so a window the person had minimised before
 * stays minimised afterwards.
 */
export function minimizeOwnWindows(windows: readonly OwnWindow[]): MinimizedWindows {
  const taken: OwnWindow[] = [];
  for (const window of windows) {
    try {
      if (window.isDestroyed() || !window.isVisible() || window.isMinimized() || !window.isMinimizable() || !window.isFocusable()) continue;
      window.minimize();
      taken.push(window);
    } catch { /* a window closing meanwhile: the others still go down */ }
  }
  let restored = false;
  return {
    count: taken.length,
    restore: () => {
      if (restored) return;
      restored = true;
      for (const window of taken) {
        // A window the person already brought back, or closed, is left as it is.
        try { if (!window.isDestroyed() && window.isMinimized()) window.restore(); } catch { /* closing meanwhile */ }
      }
    },
  };
}
