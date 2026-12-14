// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * "Usage limit reached" detection on a NORMALISED event, for every
 * dialect: the live stream and the after-the-fact autopsy of a mission read
 * the same three shapes (`rate_limit_event`, `result` in 429, and the text
 * message a dialect without a structured status produces).
 *
 * The rules apply to EVERY dialect, without a name test: they are
 * mutually exclusive (a dialect that emits no `rate_limit_event`
 * will never see one), and a new family of CLIs automatically inherits
 * the textual rule. The `Dialect.rateLimitReporting` capability therefore does NOT drive
 * the detection — it DESCRIBES what can be expected of a dialect, and that is
 * what allows saying of a silent death that it is `unknown` rather than
 * "not a rate limit". Necessary, because
 * the autopsy works on persisted events whose original backend
 * is no longer reliably known.
 *
 * Shape reminder: every backend rewrites its native stream into
 * TIMON's normalised event vocabulary (`system` / `assistant` / `result` /
 * `rate_limit_event`), which is what makes a single detection possible.
 */
/**
 * What is known about a limit reached.
 *
 * `window` and `resetsAt` are null when the dialect does not expose them
 * (`rateLimitReporting: 'textual'`, unless its sentence names the reopening):
 * it is an explicit UNKNOWN, to display as such, never to replace with a
 * plausible value.
 */
export type RateLimitHit = {
    /**
     * Two families that must NOT be handled alike:
     *
     *   - `rate_limit`: a usage window is full. It reopens BY ITSELF, so a
     *     time-bounded cooldown is the right answer.
     *   - `exhausted`: the account has no credit left (HTTP 402, "balance
     *     exhausted"). Nothing reopens without a human topping the account up,
     *     so the default 5 h cooldown is doubly wrong — it retries into the wall
     *     and it suggests a reopening that will never come.
     *
     * Everything downstream (series fallback, requeue) branches on the same hit;
     * only the cooldown duration and the notification differ.
     */
    kind: 'rate_limit' | 'exhausted';
    /** Quota window as named by the provider ('five_hour'…), or null. */
    window: string | null;
    /** Reopening of the quota in epoch MILLISECONDS, or null if unknown. */
    resetsAt: number | null;
    /** Where the conclusion comes from — useful to judge its reliability. */
    source: 'event' | 'status' | 'text';
    /**
     * The request is QUEUED while waiting for the quota, not rejected. The turn
     * can still succeed: it is a reason to mark the agent "paused", not
     * to conclude it died of it. The autopsy reads one as a cause only when the
     * mission ended still waiting on it.
     */
    pending: boolean;
};
/** True if a free error message announces a usage limit. */
export declare function isRateLimitText(msg: unknown): boolean;
/** True when a free-form error message announces an account with no credit
 *  left, as opposed to a usage window that will reopen on its own. */
export declare function isExhaustedText(msg: unknown): boolean;
/**
 * Usage limit announced by this event, or null.
 *
 * `pending` (`queued` status on the structured stream side) counts as a hit: the
 * mission is stopped while waiting for the quota, which must be treated as a
 * recoverable pause and not as a failure.
 *
 * `at` is when the event was emitted (epoch ms). It only matters to a notice
 * that gives its reopening as a duration ("Resets in 29m12s") or as a clock time
 * with no date ("try again at 1:56 AM"): the autopsy reads events minutes after
 * the fact, and counting from then would push the retry back by as much, or roll
 * a time just passed over to the next day.
 */
export declare function rateLimitFromEvent(type: string, payload: unknown, at?: number): RateLimitHit | null;
export declare function isOverloadedText(msg: unknown): boolean;
/** True when this event is an error `result` saying the model is overloaded.
 *  Callers test it AFTER `rateLimitFromEvent`: a message that also names a
 *  quota is a quota. */
export declare function isOverloadedEvent(type: string, payload: unknown): boolean;
/**
 * Best hit of a list of events, or null.
 *
 * The most INFORMATIVE one is kept, not the first one met: the same limit
 * often comes up twice (the dedicated event, then the `result` in 429), and the
 * events are read from the most recent to the oldest — taking the first one
 * would always throw away the reopening time, the only info that says
 * when to retry.
 *
 * `pending` hits are IGNORED by default: queueing alone is not a
 * cause of death. Pass `includePending` for an agent's live tracking, where it
 * does mean "paused on the quota".
 */
export declare function bestRateLimit(events: Iterable<{
    type: string;
    payload: unknown;
    timestamp?: number;
}>, opts?: {
    includePending?: boolean;
}): RateLimitHit | null;
