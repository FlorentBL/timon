/** Per-process accounting state, held by the running agent. */
export type CostTally = {
  /** Last cumulative cost a `result` of this process reported. */
  processCost: number;
  /** Estimate already added to the column for each API call (`message.id`)
   *  since the last `result`. */
  estimates: Map<string, number>;
};

export function newCostTally(): CostTally {
  return { processCost: 0, estimates: new Map() };
}

type Price = {
  /** USD per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
};

// Standard API list prices in USD per million tokens.
// https://platform.claude.com/docs/en/about-claude/pricing
// Cache writes cost 1.25x input for 5 minutes and 2x for 1 hour.
const PRICES: ReadonlyMap<string, Price> = new Map([
  ['claude-fable-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-mythos-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-fable-5-1', { input: 10, output: 50, cacheRead: 0.25 }],
  ['claude-mythos-5-1', { input: 10, output: 50, cacheRead: 0.25 }],
  ['claude-fable-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-mythos-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus-5', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-8', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-7', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-6', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-5', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-1', { input: 15, output: 75, cacheRead: 1.5 }],
  ['claude-opus-4', { input: 15, output: 75, cacheRead: 1.5 }],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.2 }],
  ['claude-sonnet-4-6', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-sonnet-4-5', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-sonnet-4', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-3-7-sonnet', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ['claude-haiku-4-5', { input: 1, output: 5, cacheRead: 0.1 }],
  ['claude-3-5-haiku', { input: 0.8, output: 4, cacheRead: 0.08 }],
]);

/** The bare model id: no cloud prefix (`us.anthropic.`), no snapshot date
 *  (`-20250929`, `@20250929`), no Bedrock version (`-v1:0`), no context tag. */
function priceKey(model: string): string {
  return model.trim().toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/^(?:[a-z]{2,4}\.)?anthropic\./, '')
    .replace(/-v\d+(?::\d+)?$/, '')
    .replace(/[-@]\d{8}$/, '');
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Cost of one API call from its `message.usage`, or null when the model has
 *  no known price or the event carries no usage. */
export function estimateMessageCost(message: unknown): number | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as { model?: unknown; usage?: unknown };
  if (typeof m.model !== 'string' || !m.usage || typeof m.usage !== 'object') return null;
  const model = priceKey(m.model);
  const price = PRICES.get(model);
  if (!price) return null;
  const u = m.usage as Record<string, unknown>;
  const creation = u.cache_creation && typeof u.cache_creation === 'object'
    ? u.cache_creation as Record<string, unknown>
    : null;
  const write1h = num(creation?.ephemeral_1h_input_tokens);
  const write5m = Math.max(
    num(creation?.ephemeral_5m_input_tokens),
    num(u.cache_creation_input_tokens) - write1h,
  );
  const input = num(u.input_tokens);
  const cacheRead = num(u.cache_read_input_tokens);
  const usd = input * price.input
    + num(u.output_tokens) * price.output
    + cacheRead * price.cacheRead
    + write5m * price.input * 1.25
    + write1h * price.input * 2;
  if (usd === 0) return null;
  // This tier is based on the full prompt, including cached input.
  const multiplier = model === 'claude-haiku-5-5' && input + cacheRead + write5m + write1h > 100_000 ? 5 : 1;
  return usd * multiplier / 1_000_000;
}

/** An `assistant` event: its call's estimate replaces the one already counted
 *  for the same `message.id` (the CLI repeats a message per content block, and
 *  only the last record holds the final output tokens). */
export function assistantCostDelta(tally: CostTally, payload: unknown): number {
  const message = (payload as { message?: unknown } | null)?.message;
  const id = (message as { id?: unknown } | null | undefined)?.id;
  if (typeof id !== 'string' || !id) return 0;
  const estimate = estimateMessageCost(message);
  if (estimate === null) return 0;
  const delta = estimate - (tally.estimates.get(id) ?? 0);
  tally.estimates.set(id, estimate);
  return delta;
}

/** A `result`: what it says the process (or the turn) spent replaces the
 *  estimates made since the previous one. A result that reports nothing new
 *  (a synthetic failure, a backend that prices nothing, a repeated result)
 *  leaves the estimates standing: the calls they price were made. */
export function resultCostDelta(tally: CostTally, payload: unknown): number | null {
  const p = payload as { total_cost_usd?: unknown; cost_scope?: unknown } | null | undefined;
  const cost = p?.total_cost_usd;
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) return null;
  const perTurn = p?.cost_scope === 'turn';
  const spent = perTurn ? cost : Math.max(0, cost - tally.processCost);
  if (!perTurn) tally.processCost = Math.max(tally.processCost, cost);
  // A later cumulative report can still cover these calls. A per-turn
  // report can only cover calls made in that turn.
  if (spent === 0) {
    if (perTurn) tally.estimates.clear();
    return 0;
  }
  let estimated = 0;
  for (const value of tally.estimates.values()) estimated += value;
  tally.estimates.clear();
  return spent - estimated;
}
