/**
 * The stored shape of the model pool (`backend-pool.ts`). Apart from the pool
 * itself so that the settings registry can check a write without loading the
 * backends, which read their own settings.
 */
import { z } from 'zod';

export const POOL_SETTING = 'TIMON_LLM_POOL';

const entrySchema = z.object({
  backend: z.string().min(1).max(200),
  model: z.string().max(200).nullish(),
  /** What the person says this model is worth. Providers do not all declare it. */
  level: z.enum(['flagship', 'mid', 'small']).nullish(),
}).strict();

const listSchema = z.array(entrySchema).max(30);

/** `default` serves every scope with no list of its own. */
const poolSchema = z.object({
  default: listSchema.optional(),
  orchestrator: listSchema.optional(),
  code: listSchema.optional(),
  review: listSchema.optional(),
  merge: listSchema.optional(),
  doc: listSchema.optional(),
  chore: listSchema.optional(),
  research: listSchema.optional(),
}).strict();

export type PoolEntry = z.infer<typeof entrySchema>;
export type PoolConfig = z.infer<typeof poolSchema>;

export function parsePool(raw: string): PoolConfig | null {
  if (!raw.trim()) return {};
  try {
    const parsed = poolSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Why a value cannot be stored as the pool, or null. */
export function poolSettingError(raw: string): string | null {
  return parsePool(raw) ? null
    : `${POOL_SETTING} must be a JSON object of lists ({"default":[{"backend","model","level"}]})`;
}
