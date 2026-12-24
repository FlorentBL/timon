/**
 * The model pool: the connections and models Timon may move work to when the
 * planned one cannot serve.
 *
 * WHY. A fallback used to be ONE target per level (task, series, global). When
 * that second model was out too, a task stopped, even with a third subscription
 * wide open. The pool is a list, and the choice is made again at every launch
 * from what is true at that moment: signed in, allowed, not sidelined, quota
 * left. Nothing chosen here is written on a task, so work returns to its planned
 * model by itself once that one is back.
 *
 * The pool is also a CONSENT. Being listed is what allows an account to take
 * work it was not planned for; Timon never leaves the list. An empty pool keeps
 * the previous cascade (`fallbackFor`).
 */
import type { FallbackScope } from './db.js';
import { settingStr } from './settings.js';
import { asBackendName, type BackendName } from './backends/index.js';
import { catalogBackend } from './backends/catalog.js';
import { tierOf, type ModelTier } from './backends/equivalence.js';
import { baseBackendId } from './backends/instance-id.js';
import { quotaGroupOf } from './backends/quota-groups.js';
import type { AccountUsage } from './backends/types.js';
import { getBackendUsage } from './usage.js';
import { parsePool, poolSettingError, POOL_SETTING, type PoolConfig, type PoolEntry } from './backend-pool-config.js';

let lastInvalid: string | null = null;

/** The list that serves this scope, in the person's order of preference. */
export function llmPool(scope: FallbackScope | undefined): PoolEntry[] {
  const raw = settingStr(POOL_SETTING);
  const pool = parsePool(raw);
  if (!pool) {
    // Hand-written in the environment or the config file: said once, then ignored.
    if (lastInvalid !== raw) console.warn(`[pool] ${poolSettingError(raw)}: ignored`);
    lastInvalid = raw;
    return [];
  }
  const own = scope && scope !== '*' ? pool[scope as keyof PoolConfig] : undefined;
  return own?.length ? own : pool.default ?? [];
}

/* ── What each connection has left ─────────────────────────────────────── */

const READING_TTL_MS = 2 * 60_000;
const READ_TIMEOUT_MS = 10_000;

/** Last usage reading per connection; `usage: null` = asked, no answer. */
const readings = new Map<string, { at: number; usage: AccountUsage | null }>();

type UsageReader = (backend: BackendName) => Promise<AccountUsage | null>;

const readUsage: UsageReader = async (backend) => {
  const report = await getBackendUsage(backend);
  return report.supported && report.connected ? report.usage : null;
};

let reader: UsageReader = readUsage;

/** Test seam: replaces the usage reading; `null` restores the real one. */
export function setPoolUsageForTest(fn: UsageReader | null): void {
  reader = fn ?? readUsage;
  readings.clear();
  misses.clear();
}

/** Refreshes the readings the next choice compares. Never throws nor hangs: a
 *  provider that does not answer is simply an unknown quota. */
export async function refreshPoolQuota(scope: FallbackScope | undefined): Promise<void> {
  const now = Date.now();
  const due = new Set<BackendName>();
  for (const entry of llmPool(scope)) {
    const name = asBackendName(entry.backend);
    if (name && now - (readings.get(name)?.at ?? 0) >= READING_TTL_MS) due.add(name);
  }
  await Promise.all([...due].map(async (name) => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
      timer.unref();
    });
    const usage = await Promise.race([reader(name).catch(() => null), timeout]);
    clearTimeout(timer);
    readings.set(name, { at: Date.now(), usage });
  }));
}

/** Rank given to a connection whose quota nobody can read: after one known to
 *  be comfortable, before one known to be nearly dry. */
const UNKNOWN_LEFT = 50;

/** Percentage left in the tightest window that applies to `model`. */
export function quotaLeft(backend: BackendName, model: string | null, now = Date.now()): number {
  const usage = readings.get(backend)?.usage;
  if (!usage) return UNKNOWN_LEFT;
  const group = quotaGroupOf(backend, model);
  let used: number | null = null;
  for (const window of Object.values(usage.windows)) {
    if (!window || (group && window.group && window.group !== group)) continue;
    const resetsAt = Date.parse(window.resets_at);
    const current = Number.isFinite(resetsAt) && resetsAt <= now ? 0 : window.utilization;
    used = Math.max(used ?? 0, current);
  }
  return used === null ? UNKNOWN_LEFT : Math.max(0, 100 - used);
}

/* ── What already failed for one task ──────────────────────────────────── */

const MISS_TTL_MS = 60 * 60_000;

/** Per task, the pairs that died on it without producing anything. In memory:
 *  a restart that forgets one costs a single attempt. */
const misses = new Map<string, Map<string, number>>();

const pairKey = (backend: string, model: string | null | undefined): string => `${backend}\u0000${model ?? ''}`;

export function notePoolMiss(taskId: string, backend: string, model: string | null | undefined): void {
  const now = Date.now();
  // Finished tasks are never asked about again: expired rows go here.
  for (const [id, pairs] of misses) {
    for (const [key, until] of pairs) if (until <= now) pairs.delete(key);
    if (pairs.size === 0) misses.delete(id);
  }
  const pairs = misses.get(taskId) ?? new Map<string, number>();
  pairs.set(pairKey(backend, model), now + MISS_TTL_MS);
  misses.set(taskId, pairs);
}

export function hasPoolMiss(taskId: string | null | undefined, backend: string, model: string | null | undefined): boolean {
  if (!taskId) return false;
  return (misses.get(taskId)?.get(pairKey(backend, model)) ?? 0) > Date.now();
}

/* ── The choice ────────────────────────────────────────────────────────── */

const RANK: Record<ModelTier, number> = { small: 0, mid: 1, flagship: 2 };

const modelOf = (backend: string, model: string | null | undefined): string | null =>
  (model ?? '').trim() || catalogBackend(backend)?.defaultModel || null;

function levelOf(entries: PoolEntry[], backend: string, model: string | null): ModelTier {
  const listed = entries.find((e) => e.level && e.backend === backend && modelOf(e.backend, e.model) === model);
  return listed?.level ?? tierOf(baseBackendId(backend), model);
}

export type PoolRequest = {
  scope: FallbackScope | undefined;
  from: string | null | undefined;
  fromModel: string | null | undefined;
  /** Critical work waits rather than run on a weaker model than planned. */
  critical?: boolean;
  taskId?: string | null;
  /** Whether a launch on this pair can work right now. */
  available: (backend: BackendName, model: string | null) => boolean;
};

/**
 * The best usable entry, or null when the work has to wait.
 *
 * Same level first, then one level below (never for critical work), then a
 * stronger one. Inside a level, the connection with the most quota left, by
 * steps of ten points so that a trivial gap does not override the person's
 * order, which settles the rest.
 */
export function pickFromPool(request: PoolRequest): { backend: BackendName; model: string | null } | null {
  const entries = llmPool(request.scope);
  const from = request.from ?? '';
  const fromModel = modelOf(from, request.fromModel);
  const wanted = RANK[levelOf(entries, from, fromModel)];
  const ranked: { backend: BackendName; model: string | null; step: number; left: number; order: number }[] = [];
  entries.forEach((entry, order) => {
    const backend = asBackendName(entry.backend);
    if (!backend) return;
    const model = modelOf(backend, entry.model);
    if (backend === from && model === fromModel) return;
    if (hasPoolMiss(request.taskId, backend, model)) return;
    const gap = RANK[entry.level ?? tierOf(baseBackendId(backend), model)] - wanted;
    if (gap < -1 || (gap < 0 && request.critical)) return;
    if (!request.available(backend, model)) return;
    const step = gap === 0 ? 0 : gap < 0 ? 1 : 1 + gap;
    ranked.push({ backend, model, step, left: Math.round(quotaLeft(backend, model) / 10), order });
  });
  ranked.sort((a, b) => a.step - b.step || b.left - a.left || a.order - b.order);
  const best = ranked[0];
  return best ? { backend: best.backend, model: best.model } : null;
}
