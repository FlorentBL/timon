/**
 * The marketplace kill switch, kept live (CDC F-UPD-6, F-APP-1, decision 8):
 * the revocation list is read from the cache at boot, before the first plugin
 * mounts, then fetched right after the boot and every 6 hours. A new list
 * recomposes the plugin tree, which is where it takes effect (`loader.ts`,
 * `skipped:revoked`).
 *
 * - Never blocking: the cache read is a file and a signature check; the fetch
 *   runs after the boot, and a failure keeps the last known state.
 * - Independent of the `@timon/marketplace` module: switching the module off
 *   must not switch the kill switch off. What decides whether the site is
 *   contacted is whether an installed plugin came from the marketplace;
 *   without one, nothing is requested at all.
 * - No HTTP client here: the body comes from an injected `source` (the
 *   marketplace client in the daemon, a stub in tests). Without one, the
 *   cache alone applies.
 * - An expired list stays applied; past `staleAfterDays` days it raises one
 *   visible warning per list, never a refusal.
 *
 * What was already said (the revoked plugins of the last wave, the stale list
 * warned about) is kept in `alerts.json` next to the cache, so a restart does
 * not repeat a notification.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { PluginStatus } from '../loader.js';
import type { VerifyFailure } from './envelope.js';
import type { RevocationSubject, RevocationVerdict } from './revocation.js';
import type { MarketplaceDocumentStore, StoreWarning } from './store.js';

export const REVOCATION_REFRESH_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_REVOCATION_STALE_DAYS = 30;
export const ALERTS_FILE = 'alerts.json';
const DAY_MS = 86_400_000;

/** The raw body of the revocation list as served; a throw is a network failure. */
export type RevocationSource = () => Promise<string | Buffer>;

export type RevokedPlugin = { id: string; pkg: string; version: string; message: string };

export type StaleRevocations = { seq: number; expiresAt: string; days: number };

export type RefreshOutcome =
  | { status: 'skipped'; why: 'no-source' | 'no-marketplace-plugin' }
  | { status: 'offline'; message: string }
  | { status: 'refused'; reason: VerifyFailure; message: string }
  | { status: 'unchanged'; seq: number }
  | { status: 'applied'; seq: number };

export type RevocationWatchDeps = {
  store: MarketplaceDocumentStore;
  /** Fetches the list; `null` while no catalog is configured. */
  source: RevocationSource | null;
  /** At least one installed plugin came from the marketplace (`fromMarketplace`). */
  hasMarketplacePlugins: () => boolean;
  /** Recomposes the plugin tree once a new list is held. */
  apply: () => Promise<unknown>;
  /** Days past `expiresAt` before the warning; read at every check. */
  staleAfterDays?: () => number;
  onStale?: (stale: StaleRevocations) => void;
  /** Where what was already said is kept; nothing is kept without it. */
  alertsFile?: string;
  intervalMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
};

const Alerts = z.object({
  revoked: z.array(z.string()).catch([]),
  staleSeq: z.number().int().positive().nullable().catch(null),
}).catch({ revoked: [], staleSeq: null });
type Alerts = z.infer<typeof Alerts>;

/** `pkg@version`: a new version revoked again is a new wave, the same one restarted is not. */
function revokedKey(record: Pick<PluginStatus, 'pkg' | 'version'>): string {
  return `${record.pkg}@${record.version}`;
}

export class RevocationWatch {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<RefreshOutcome> | null = null;
  private last: RefreshOutcome | null = null;
  private alerts: Alerts;

  constructor(private readonly deps: RevocationWatchDeps) {
    this.alerts = this.readAlerts();
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private log(line: string): void {
    (this.deps.log ?? console.warn)(`[marketplace] ${line}`);
  }

  private readAlerts(): Alerts {
    if (!this.deps.alertsFile) return { revoked: [], staleSeq: null };
    try {
      return Alerts.parse(JSON.parse(readFileSync(this.deps.alertsFile, 'utf8')) as unknown);
    } catch {
      return { revoked: [], staleSeq: null };
    }
  }

  private writeAlerts(next: Alerts): void {
    this.alerts = next;
    if (!this.deps.alertsFile) return;
    try {
      mkdirSync(dirname(this.deps.alertsFile), { recursive: true });
      writeFileSync(this.deps.alertsFile, `${JSON.stringify(next, null, 2)}\n`);
    } catch (error) {
      // Lost, the next restart repeats a notification: never worth stopping for.
      this.log(`cannot write ${ALERTS_FILE}: ${(error as NodeJS.ErrnoException).code ?? 'error'}`);
    }
  }

  private reportWarnings(warnings: readonly StoreWarning[]): void {
    for (const warning of warnings) this.log(warning.message);
  }

  /** The cached list, synchronously, before the first plugin mounts. Never throws. */
  loadCache(): void {
    try {
      this.reportWarnings(this.deps.store.load());
    } catch (error) {
      this.log(`cannot read the cache: ${(error as Error).message}`);
    }
  }

  isRevoked(subject: RevocationSubject): RevocationVerdict {
    return this.deps.store.isRevoked(subject);
  }

  /** The first fetch at once, then one every `intervalMs` (6 h). Idempotent. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.refresh(); }, this.deps.intervalMs ?? REVOCATION_REFRESH_MS);
    this.timer.unref();
    void this.refresh();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  lastOutcome(): RefreshOutcome | null {
    return this.last;
  }

  /** One fetch, serialised: a tick landing during a fetch waits for it. Never rejects. */
  refresh(): Promise<RefreshOutcome> {
    this.running ??= this.fetchOnce().finally(() => { this.running = null; });
    return this.running;
  }

  private async fetchOnce(): Promise<RefreshOutcome> {
    let outcome: RefreshOutcome;
    try {
      outcome = await this.fetchAndApply();
    } catch (error) {
      // A timer fires this: a throw would surface as an unhandled rejection.
      outcome = { status: 'offline', message: (error as Error).message };
      this.log(`revocation check failed: ${outcome.message}`);
    }
    this.last = outcome;
    try { this.checkStale(); } catch (error) { this.log(`stale check failed: ${(error as Error).message}`); }
    return outcome;
  }

  private async fetchAndApply(): Promise<RefreshOutcome> {
    if (!this.deps.hasMarketplacePlugins()) return { status: 'skipped', why: 'no-marketplace-plugin' };
    if (!this.deps.source) return { status: 'skipped', why: 'no-source' };
    let body: string | Buffer;
    try {
      body = await this.deps.source();
    } catch (error) {
      const message = (error as Error).message;
      this.log(`revocation list not fetched (${message}); the last known list stays applied`);
      return { status: 'offline', message };
    }
    const accepted = this.deps.store.accept('revocations', body);
    if (!accepted.ok) {
      this.log(`revocation list refused (${accepted.reason}): ${accepted.message}; the last known list stays applied`);
      return { status: 'refused', reason: accepted.reason, message: accepted.message };
    }
    this.reportWarnings(accepted.warnings.filter((warning) => warning.code !== 'expired'));
    if (!accepted.changed) return { status: 'unchanged', seq: accepted.seq };
    try {
      await this.deps.apply();
    } catch (error) {
      this.log(`plugins not recomposed after the new list: ${(error as Error).message}`);
    }
    return { status: 'applied', seq: accepted.seq };
  }

  /**
   * One warning per list once it is `staleAfterDays` days past its expiry,
   * and only while a marketplace plugin is installed: without one, an old
   * list protects nothing and nobody needs to hear about it.
   */
  checkStale(): StaleRevocations | null {
    if (!this.deps.hasMarketplacePlugins()) return null;
    const status = this.deps.store.status('revocations');
    if (status.seq === null || status.expiresAt === null) return null;
    const limit = Math.max(1, this.deps.staleAfterDays?.() ?? DEFAULT_REVOCATION_STALE_DAYS);
    const late = this.now().getTime() - Date.parse(status.expiresAt);
    if (late <= limit * DAY_MS) return null;
    const stale = { seq: status.seq, expiresAt: status.expiresAt, days: Math.floor(late / DAY_MS) };
    if (this.alerts.staleSeq === status.seq) return stale;
    this.writeAlerts({ ...this.alerts, staleSeq: status.seq });
    this.log(`the revocation list expired on ${status.expiresAt} (${stale.days} days ago); it stays applied`);
    try { this.deps.onStale?.(stale); } catch { /* the log said it */ }
    return stale;
  }

  /**
   * Called with every new state of the plugin tree: the packages revoked
   * since the last call, the wave to announce once. A package whose
   * revocation is lifted leaves the set, so a second revocation is announced
   * again. Also catches the first marketplace plugin installed while the
   * fetch was skipped for want of one: the list is fetched right away rather
   * than at the next tick.
   */
  observe(records: readonly PluginStatus[]): RevokedPlugin[] {
    const revoked = records.filter((record) => record.reason === 'skipped:revoked');
    const known = new Set(this.alerts.revoked);
    const wave = revoked
      .filter((record) => !known.has(revokedKey(record)))
      .map((record) => ({ id: record.id, pkg: record.pkg, version: record.version, message: record.error ?? '' }));
    const next = revoked.map(revokedKey).sort();
    if (next.join('\n') !== [...known].sort().join('\n')) this.writeAlerts({ ...this.alerts, revoked: next });
    const waiting = this.last?.status === 'skipped' && this.last.why === 'no-marketplace-plugin';
    if (this.timer && waiting && this.deps.hasMarketplacePlugins()) void this.refresh();
    return wave;
  }
}
