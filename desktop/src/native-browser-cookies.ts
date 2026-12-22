/**
 * Keeps embedded-browser sign-ins across restarts (TIM-0075).
 *
 * Electron never writes session cookies (no Expires) to the profile's cookie
 * database, so every one of them is gone when the app restarts, even after a
 * clean flush. Chrome keeps them with "Continue where you left off"; the
 * embedded browser does the same by re-setting each session cookie as a
 * persistent copy with identical scope. Nothing here ever reads or logs a
 * cookie value outside of the copy handed back to Chromium.
 */
import type { Cookie, CookiesSetDetails } from 'electron';

/** Chromium's cap on any cookie lifetime: a kept session cookie lasts as long as the longest cookie a site may set. */
export const KEPT_SESSION_COOKIE_DAYS = 400;

const SAME_SITE = new Set<Cookie['sameSite']>(['unspecified', 'no_restriction', 'lax', 'strict']);
// IPv6 hosts and anything exotic are skipped: a copy whose scope cannot be rebuilt exactly must not exist.
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** A host name a cookie scope can be rebuilt from (no IPv6, nothing exotic). */
export function isCookieHost(host: string): boolean { return HOST.test(host); }

/**
 * The persistent twin of a session cookie, or null when the cookie is already
 * persistent or its scope cannot be reproduced faithfully (a wrong copy would
 * widen the cookie to hosts or paths the site never granted).
 */
export function persistentCopyOf(cookie: Cookie, now = Date.now()): CookiesSetDetails | null {
  if (!cookie.session || !SAME_SITE.has(cookie.sameSite)) return null;
  const domain = cookie.domain ?? '';
  const host = domain.startsWith('.') ? domain.slice(1) : domain;
  if (!HOST.test(host)) return null;
  const hostOnly = cookie.hostOnly ?? !domain.startsWith('.');
  const path = cookie.path?.startsWith('/') ? cookie.path : '/';
  const secure = cookie.secure === true;
  if (cookie.name.startsWith('__Host-') && (!hostOnly || path !== '/' || !secure)) return null;
  if (cookie.name.startsWith('__Secure-') && !secure) return null;
  // SameSite=None is only valid on a secure cookie; Chromium would reject the copy anyway.
  if (cookie.sameSite === 'no_restriction' && !secure) return null;
  let url: string;
  try { url = new URL(`${secure ? 'https' : 'http'}://${host}${path}`).href; } catch { return null; }
  return {
    url, name: cookie.name, value: cookie.value, path, secure, httpOnly: cookie.httpOnly === true,
    sameSite: cookie.sameSite,
    // A host-only cookie is set without a Domain attribute, otherwise it would reach subdomains.
    ...(hostOnly ? {} : { domain: `.${host}` }),
    expirationDate: Math.floor(now / 1000) + KEPT_SESSION_COOKIE_DAYS * 86_400,
  };
}

/** One diagnostic line: name, domain and lifetime. Never the value. */
export function describeCookie(cookie: Pick<Cookie, 'name' | 'domain' | 'session' | 'expirationDate'>): string {
  const lifetime = cookie.session || cookie.expirationDate === undefined
    ? 'session'
    : new Date(cookie.expirationDate * 1000).toISOString();
  return `${cookie.name}@${cookie.domain ?? '?'} (${lifetime})`;
}

/** Profile summary for the shell log: counts always, names and expiry only on request. */
export function describeCookieJar(cookies: Cookie[], detailed: boolean): string {
  const session = cookies.filter((cookie) => cookie.session).length;
  const summary = `${cookies.length} cookie(s), ${session} session-only`;
  return detailed && cookies.length ? `${summary}: ${cookies.map(describeCookie).join(', ')}` : summary;
}

/** The slice of Electron's `Cookies` the mirror drives; a fake session stands in for it in tests. */
export interface MirrorCookies {
  get(filter: { name?: string }): Promise<Cookie[]>;
  set(details: CookiesSetDetails): Promise<void>;
  flushStore(): Promise<void>;
}

/** The cookie store did not answer in time: the network service may be stuck. */
export class CookieStoreTimeout extends Error {}

/** Settles with `work`, or rejects once `ms` passed; `work` itself keeps running (it cannot be cancelled). */
export function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CookieStoreTimeout(`${what} did not answer within ${ms} ms`)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * Counts the `changed` events of the cookie store per second and reports the
 * seconds that reached `threshold`: a burst is what froze the network service
 * (TODO #1435). No timer: a second is reported when the next one starts, or on `drain`.
 */
export class ChangeRate {
  private second = -1;
  private count = 0;
  constructor(private readonly report: (perSecond: number) => void, private readonly threshold: number) {}

  note(now: number): void {
    const second = Math.floor(now / 1000);
    if (second !== this.second) { this.drain(); this.second = second; }
    this.count += 1;
  }

  drain(): void {
    if (this.count >= this.threshold) this.report(this.count);
    this.count = 0;
  }
}

export interface MirrorOptions {
  /** Timings and counts only, never a cookie value. */
  log: (line: string) => void;
  now?: () => number;
  /** One `set` that takes longer is taken as a stuck store and ends the pass. */
  setDeadlineMs?: number;
  /** The whole pass, so a quit never waits on a stuck store for long. */
  snapshotDeadlineMs?: number;
  flushDeadlineMs?: number;
  /** A set or a flush slower than this is always logged. */
  slowMs?: number;
  /** Every second of `changed` events and every flush is logged (`TIMON_BROWSER_COOKIE_LOG=1`). */
  verbose?: boolean;
}

export interface SnapshotResult {
  reason: string;
  read: number;
  kept: number;
  failed: number;
  /** The store stopped answering: the pass ended early, the next one retries. */
  stuck: boolean;
  ms: number;
}

const BURST_LOG_THRESHOLD = 10;

/**
 * Keeps embedded-browser sign-ins across restarts (TIM-0075) without writing
 * to the cookie store from inside its own `changed` event: the copy of each
 * session cookie is made in one sequential pass, from a timer or at stop, never
 * from the event. A copy made in the event re-entered the store on every
 * change; on Windows the network service stopped answering a few seconds
 * after a signed-in tab was restored (TODO #1435).
 */
export class SessionCookieMirror {
  private running: Promise<SnapshotResult> | null = null;
  private flushWork: Promise<void> | null = null;
  private dirty = false;
  private lastChange = 0;
  private readonly now: () => number;
  private readonly rate: ChangeRate;
  private readonly setDeadlineMs: number;
  private readonly snapshotDeadlineMs: number;
  private readonly flushDeadlineMs: number;
  private readonly slowMs: number;

  constructor(private readonly cookies: MirrorCookies, private readonly options: MirrorOptions) {
    this.now = options.now ?? Date.now;
    this.setDeadlineMs = options.setDeadlineMs ?? 3_000;
    this.snapshotDeadlineMs = options.snapshotDeadlineMs ?? 8_000;
    this.flushDeadlineMs = options.flushDeadlineMs ?? 5_000;
    this.slowMs = options.slowMs ?? 200;
    this.rate = new ChangeRate(
      (perSecond) => options.log(`[native-browser] cookie store: ${perSecond} change event(s) in one second`),
      options.verbose ? 1 : BURST_LOG_THRESHOLD,
    );
  }

  /** A pass is running: the events it causes are its own and must not schedule more work. */
  get busy(): boolean { return this.running !== null; }

  /** Session cookies changed since the last pass, and nothing changed for `quietMs`: a burst is left alone. */
  settled(quietMs: number): boolean { return this.dirty && this.now() - this.lastChange >= quietMs; }

  /**
   * One `changed` event. Returns false while a pass runs: the caller schedules
   * no flush from it, so the pass's own events cannot re-enter the store.
   * Only a session cookie that was added or changed asks for a copy: the copy
   * is persistent (session=false) and a removal never does. The mark is taken
   * even during a pass, since a session cookie from the page may land after
   * the pass read the store and the next pass must copy it.
   */
  noteChange(cookie: Pick<Cookie, 'session'>, removed: boolean): boolean {
    const now = this.now();
    this.rate.note(now);
    if (!removed && cookie.session) { this.dirty = true; this.lastChange = now; }
    return this.running === null;
  }

  /** Copies every session cookie as a persistent one. Concurrent calls share the pass in progress. */
  snapshot(reason: string): Promise<SnapshotResult> {
    if (this.running) return this.running;
    const pass = this.run(reason).finally(() => { this.running = null; });
    this.running = pass;
    return pass;
  }

  private async run(reason: string): Promise<SnapshotResult> {
    const started = this.now();
    this.rate.drain();
    // Changes that land during the pass set it again: the next pass takes them.
    this.dirty = false;
    const result: SnapshotResult = { reason, read: 0, kept: 0, failed: 0, stuck: false, ms: 0 };
    let readMs = 0;
    let setMs = 0;
    let slowest = 0;
    let index = 0;
    try {
      let cookies: Cookie[];
      try { cookies = await withDeadline(this.cookies.get({}), this.snapshotDeadlineMs, 'reading the cookies'); }
      catch (error) {
        result.stuck = true;
        this.options.log(`[native-browser] session cookies (${reason}): could not read the store: ${(error as Error).message}`);
        return result;
      }
      readMs = this.now() - started;
      result.read = cookies.length;
      for (const cookie of cookies) {
        const copy = persistentCopyOf(cookie, started);
        if (!copy) continue;
        const left = this.snapshotDeadlineMs - (this.now() - started);
        if (left <= 0) { result.stuck = true; break; }
        const begun = this.now();
        index += 1;
        let outcome = 'kept';
        try {
          await withDeadline(this.cookies.set(copy), Math.min(this.setDeadlineMs, left), 'a cookie set');
          result.kept += 1;
        } catch (error) {
          result.failed += 1;
          outcome = error instanceof CookieStoreTimeout ? 'timed out' : 'failed';
          if (error instanceof CookieStoreTimeout) { result.stuck = true; break; }
          this.options.log(`[native-browser] could not keep a session cookie: ${(error as Error).message}`);
        } finally {
          const took = this.now() - begun;
          setMs += took;
          slowest = Math.max(slowest, took);
          // The position only: neither the name, the domain nor the value of the cookie.
          if (this.options.verbose || took >= this.slowMs) {
            this.options.log(`[native-browser] session cookies (${reason}): set #${index} ${outcome} in ${took} ms`);
          }
        }
      }
    } finally {
      result.ms = this.now() - started;
      if (result.stuck || result.failed > 0) this.dirty = true;
      if (result.kept + result.failed > 0 || result.stuck || reason !== 'idle' || this.options.verbose) {
        this.options.log(`[native-browser] session cookies (${reason}): ${result.read} read in ${readMs} ms, `
          + `${result.kept} kept, ${result.failed} failed, sets ${setMs} ms in total (slowest ${slowest} ms), pass ${result.ms} ms`
          + (result.stuck ? ', the store stopped answering' : ''));
      }
    }
    return result;
  }

  /** `flushStore`, timed, never waited on for more than the deadline. A flush still pending is joined, not doubled. */
  async flush(reason: string): Promise<boolean> {
    const begun = this.now();
    let pending = this.flushWork;
    if (!pending) {
      const own: Promise<void> = this.cookies.flushStore().finally(() => { if (this.flushWork === own) this.flushWork = null; });
      pending = own;
      this.flushWork = own;
    }
    try {
      await withDeadline(pending, this.flushDeadlineMs, 'flushStore');
    } catch (error) {
      this.options.log(`[native-browser] cookie flush (${reason}) failed after ${this.now() - begun} ms: ${(error as Error).message}`);
      return false;
    }
    const ms = this.now() - begun;
    if (this.options.verbose || reason !== 'interval' || ms >= this.slowMs) {
      this.options.log(`[native-browser] cookie flush (${reason}) took ${ms} ms`);
    }
    return true;
  }

  /** One timed read of the store, before the tabs load: a store that does not answer shows in the log at once. */
  async probe(deadlineMs: number): Promise<Cookie[] | null> {
    const begun = this.now();
    try {
      const cookies = await withDeadline(this.cookies.get({}), deadlineMs, 'the first read');
      this.options.log(`[native-browser] cookie store answered in ${this.now() - begun} ms`);
      return cookies;
    } catch (error) {
      this.options.log(`[native-browser] cookie store: ${(error as Error).message}`);
      return null;
    }
  }
}
