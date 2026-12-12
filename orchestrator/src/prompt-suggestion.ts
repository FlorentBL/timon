/**
 * Normalized event type for the CLI's guess at the person's next prompt
 * (Claude Code's `--prompt-suggestions`: `{"type":"prompt_suggestion","suggestion":"…"}`).
 *
 * EPHEMERAL, like `assistant_delta`: `processEvent` short-circuits it BEFORE
 * `insertEvent`/`appendAgentLog`. A suggestion is stale as soon as the person
 * types or a turn starts, so it only travels on the bus and the SSE stream.
 * Payload: `{ suggestion: string }`.
 */
export const PROMPT_SUGGESTION = 'prompt_suggestion';

/** The suggestion text of such an event's payload, or null when it holds none. */
export function suggestionText(payload: unknown): string | null {
  if (payload === null || typeof payload !== 'object') return null;
  const text = (payload as { suggestion?: unknown }).suggestion;
  return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
}
