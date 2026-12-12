/**
 * The greyed-out "next prompt" the composer may offer once a turn ends
 * (Claude Code's `--prompt-suggestions`).
 *
 * Like `stream-delta.ts`, deliberately pure: the page's SSE handler and the
 * composer both delegate the deciding to these two functions, so the rules can
 * be locked by a test instead of being read off a 7000-line component.
 */

/** Type of the ephemeral event carried by an `event_delta` frame. */
export const PROMPT_SUGGESTION = 'prompt_suggestion';

/**
 * Reads an already deserialised `event_delta` frame. Returns the suggestion of
 * the open mission, or `null` when the frame is another event, belongs to
 * another mission (a replaced EventSource can still deliver a frame in flight)
 * or carries no usable text.
 */
export function routePromptSuggestion(frame: unknown, activeMissionId: string | null): string | null {
  if (frame === null || typeof frame !== 'object') return null;
  const ev = frame as { type?: unknown; missionId?: unknown; payload?: unknown };
  if (ev.type !== PROMPT_SUGGESTION) return null;
  if (!activeMissionId || ev.missionId !== activeMissionId) return null;
  const p = ev.payload as { suggestion?: unknown } | null | undefined;
  if (typeof p?.suggestion !== 'string') return null;
  const text = p.suggestion.trim();
  return text.length > 0 ? text : null;
}

/**
 * What the composer shows: the latest suggestion, only while the field is
 * empty and no turn is running. It is never a draft: nothing sends it.
 */
export function visiblePromptSuggestion(state: {
  suggestion: string | null;
  input: string;
  turnActive: boolean;
}): string | null {
  if (!state.suggestion || state.turnActive || state.input.length > 0) return null;
  return state.suggestion;
}
