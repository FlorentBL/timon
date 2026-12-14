/**
 * "Add to Home Screen" for a standalone app in a phone's browser
 * (public-docs `usage/standalone-apps.md`, "Mobile").
 *
 * Two ways exist, by browser family:
 *  - `prompt`: Chromium on Android fires `beforeinstallprompt` on a page whose
 *    manifest makes it installable; the page keeps the event and replays it
 *    from a button. It must be the APP's page: the prompt installs the
 *    manifest of the page it fires on, so the sheet of a plugin, which wears
 *    Timon's manifest, sends the person to the app's window first.
 *  - `ios`: Safari (and every iOS browser, which runs WebKit) offers no
 *    prompt: the person taps Share, then "Add to Home Screen". The window says
 *    so in one line.
 *
 * A computer, the desktop app, or a window already opened from the home
 * screen gets neither.
 */

export type HomeScreenPlatform = 'ios' | 'android';

type Env = {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  /** `(pointer: coarse)`: the main pointer is a finger. */
  coarse: boolean;
};

/** The phone or tablet family of this browser, or `null` on a computer. */
export function homeScreenPlatform(env: Env): HomeScreenPlatform | null {
  const ua = env.userAgent;
  // iPadOS asks for desktop sites and says "Macintosh": its touch points give it away.
  if (/iPhone|iPad|iPod/i.test(ua) || (env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1)) return 'ios';
  if (/Android/i.test(ua) && env.coarse) return 'android';
  return null;
}

/** The environment of this browser, or `null` outside one. */
export function browserEnv(): Env | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    coarse: typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches,
  };
}

/** This browser's phone family, or `null` (a computer, the desktop app, a server render). */
export function currentHomeScreenPlatform(): HomeScreenPlatform | null {
  if (typeof window !== 'undefined' && window.timonDesktop) return null;
  const env = browserEnv();
  return env ? homeScreenPlatform(env) : null;
}

/** True when the page already runs as an installed app (opened from its home-screen icon). */
export function runsFromHomeScreen(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const display = typeof window.matchMedia === 'function'
    && ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);
  return iosStandalone || display;
}

/** The query the sheet adds to an app's window to say "the person came to add it to the home screen". */
export const ADD_TO_HOME_PARAM = 'add';

/** The window of app `route` opened to be added to the home screen. */
export function addToHomeHref(route: string): string {
  return `${route}?${ADD_TO_HOME_PARAM}=1`;
}

/** The `beforeinstallprompt` event: not in the DOM's types. */
export type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Keeps Chromium's install prompt for later. Listening from the module's
 * first evaluation matters: the event may fire before the window is mounted.
 */
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Without this Chromium shows its own mini-bar, which would install the same thing twice over.
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
  });
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function installPromptReady(): boolean {
  return deferred !== null;
}

/** Shows Chromium's install dialog; `true` once the person accepted. A prompt is good for one use. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null;
  notify();
  try {
    await event.prompt();
    return (await event.userChoice).outcome === 'accepted';
  } catch {
    return false;
  }
}
