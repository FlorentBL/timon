/** The stored shape of the model pool. The daemon validates it again on write
 *  (`orchestrator/src/backend-pool-config.ts`): the two packages are independent. */

export const POOL_LEVELS = ['flagship', 'mid', 'small'] as const;
export type PoolLevel = (typeof POOL_LEVELS)[number];

export const POOL_SCOPES = ['default', 'orchestrator', 'code', 'review', 'merge', 'doc', 'chore', 'research'] as const;
export type PoolScope = (typeof POOL_SCOPES)[number];

export type PoolEntry = { backend: string; model: string; level: PoolLevel };
export type ModelPool = Partial<Record<PoolScope, PoolEntry[]>>;

function readEntry(value: unknown): PoolEntry | null {
  if (!value || typeof value !== 'object') return null;
  const { backend, model, level } = value as Record<string, unknown>;
  if (typeof backend !== 'string' || !backend) return null;
  return {
    backend,
    model: typeof model === 'string' ? model : '',
    level: POOL_LEVELS.find((l) => l === level) ?? 'mid',
  };
}

/** Anything unreadable is an empty pool, which is what the daemon makes of it. */
export function parsePool(raw: string): ModelPool {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return {}; }
  if (!data || typeof data !== 'object') return {};
  const pool: ModelPool = {};
  for (const scope of POOL_SCOPES) {
    const list = (data as Record<string, unknown>)[scope];
    if (!Array.isArray(list)) continue;
    const entries = list.map(readEntry).filter((e): e is PoolEntry => e !== null);
    if (entries.length) pool[scope] = entries;
  }
  return pool;
}

/** `null` when nothing is left: the setting goes back to its default. */
export function serializePool(pool: ModelPool): string | null {
  const kept = POOL_SCOPES.filter((scope) => pool[scope]?.length).map((scope) => [scope, pool[scope]]);
  return kept.length ? JSON.stringify(Object.fromEntries(kept)) : null;
}
