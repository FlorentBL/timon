'use client';

/**
 * `useStandaloneApp()` (`@timon/ui`, client API 30): what the page of a
 * `page` plugin may ask of the window of its standalone app. `null` anywhere
 * else, the main layout included: a plugin hides what it builds on it there.
 *
 * Each gesture is bounded by what the manifest declared in
 * `standalone.permissions`: `setBadge` needs `badge`, `notify` needs
 * `notifications`; an undeclared one resolves to `false` and sends nothing.
 * The desktop gets them through its bridge (`window.timonDesktop.standaloneApp`)
 * and checks them again; in a browser the window falls back on the web's own
 * badge and notifications, where the browser offers them.
 */
import { createContext, useContext } from 'react';
import {
  cleanBadgeCount, cleanNotification, cleanStandaloneTitle, standaloneWindowRoute, type StandaloneAppSummary,
  type StandalonePermission,
} from '@/lib/standalone-app';

export type StandaloneAppValue = {
  /** The app's id (`app_…`), the same in its link `timon://app/<id>`. */
  id: string;
  /** The name the person gave the app. */
  name: string;
  /** What the manifest declared the window may ask the desktop for. */
  permissions: readonly StandalonePermission[];
  /** The count on the app's icon; `0` or `null` clears it. `true` once shown. */
  setBadge(count: number | null): Promise<boolean>;
  /** A notification of the system, under the app's name and logo. `true` once sent. */
  notify(notification: { title: string; body?: string }): Promise<boolean>;
  /** What the window's title says after the app's name (an open folder, a conversation); `null` for the name alone. */
  setTitle(title: string | null): void;
  /**
   * The app as this computer's email app (`mailto:` links), in the desktop
   * only; `null` elsewhere. `get` says whether links open here now; `set(true)`
   * asks the person in the desktop's own dialog, `set(false)` gives the links
   * back. Both resolve to whether the app is the email app afterwards.
   */
  mailHandler: { get(): Promise<boolean>; set(enabled: boolean): Promise<boolean> } | null;
};

const StandaloneAppContext = createContext<StandaloneAppValue | null>(null);

export const StandaloneAppProvider = StandaloneAppContext.Provider;

export function useStandaloneApp(): StandaloneAppValue | null {
  return useContext(StandaloneAppContext);
}

type StandaloneBridge = NonNullable<NonNullable<Window['timonDesktop']>['standaloneApp']>;

function bridge(): StandaloneBridge | null {
  if (typeof window === 'undefined') return null;
  const app = window.timonDesktop?.standaloneApp;
  return app && typeof app.setBadge === 'function' && typeof app.notify === 'function' ? app : null;
}

type BadgeNavigator = { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/**
 * The badge, through the desktop, else the web's Badging API: an installed web
 * app in Chromium on a computer, or an app added to an iPhone's home screen
 * (iOS 16.4 and later, once its notifications are allowed). Chrome on Android
 * has no Badging API: the call resolves to `false` there.
 */
export async function showStandaloneBadge(count: unknown, permissions: readonly StandalonePermission[]): Promise<boolean> {
  if (!permissions.includes('badge')) return false;
  const value = cleanBadgeCount(count);
  if (value === null) return false;
  const desktop = bridge();
  try {
    if (desktop) {
      await desktop.setBadge(value);
      return true;
    }
    if (typeof navigator === 'undefined') return false;
    const web = navigator as unknown as BadgeNavigator;
    if (value === 0 && typeof web.clearAppBadge === 'function') { await web.clearAppBadge(); return true; }
    if (value > 0 && typeof web.setAppBadge === 'function') { await web.setAppBadge(value); return true; }
  } catch {
    // Refused by the shell or the browser: the page carries on without a badge.
  }
  return false;
}

/** The active registration of `/sw.js`, or `null` (no worker, or none within a second). */
async function workerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const timeout = new Promise<null>((resolve) => { setTimeout(() => resolve(null), 1000); });
  return Promise.race([navigator.serviceWorker.ready, timeout]).catch(() => null);
}

/** A notification, through the desktop, else the web's Notification API once the person allowed it. */
export async function sendStandaloneNotification(
  input: unknown,
  app: StandaloneAppSummary,
  permissions: readonly StandalonePermission[],
): Promise<boolean> {
  if (!permissions.includes('notifications')) return false;
  const notification = cleanNotification(input);
  if (!notification) return false;
  const desktop = bridge();
  try {
    if (desktop) {
      await desktop.notify(notification);
      return true;
    }
    if (typeof Notification === 'undefined') return false;
    const allowed = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (allowed !== 'granted') return false;
    const options = { body: notification.body, icon: app.logo ?? undefined, tag: app.id };
    // Through Timon's service worker where there is one: Chrome on Android refuses
    // `new Notification()` in a page, and a click then opens THIS app's window (`sw.js`).
    const worker = await workerRegistration();
    if (worker) {
      await worker.showNotification(notification.title, { ...options, data: { standaloneApp: app.id, url: standaloneWindowRoute(app.id) } });
      return true;
    }
    new Notification(notification.title, options);
    return true;
  } catch {
    return false;
  }
}

const isActive = (answer: unknown): boolean => !!answer && typeof answer === 'object' && (answer as { active?: unknown }).active === true;

/** The email-app setting, where the desktop offers it. A refusal or an error reads as "not the email app". */
export function standaloneMailHandler(): StandaloneAppValue['mailHandler'] {
  const mail = bridge()?.mailHandler;
  if (!mail || typeof mail.get !== 'function' || typeof mail.set !== 'function') return null;
  return {
    get: () => mail.get().then(isActive, () => false),
    set: (enabled) => mail.set(enabled === true).then(isActive, () => false),
  };
}

/** The value a window hands its page. `onTitle` receives the title already cleaned. */
export function standaloneAppValue(
  app: StandaloneAppSummary,
  permissions: readonly StandalonePermission[],
  onTitle: (title: string | null) => void,
): StandaloneAppValue {
  return {
    id: app.id,
    name: app.name,
    permissions,
    setBadge: (count) => showStandaloneBadge(count, permissions),
    notify: (notification) => sendStandaloneNotification(notification, app, permissions),
    setTitle: (title) => onTitle(cleanStandaloneTitle(title)),
    mailHandler: standaloneMailHandler(),
  };
}
