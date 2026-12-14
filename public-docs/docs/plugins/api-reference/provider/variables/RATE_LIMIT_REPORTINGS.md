
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: RATE\_LIMIT\_REPORTINGS

> `const` **RATE\_LIMIT\_REPORTINGS**: readonly \[`"structured"`, `"textual"`, `"none"`\]

What the CLI stream says about a usage limit being hit.

  - `structured`: a dedicated event and/or an exploitable error status
    (`rate_limit_event` with `rateLimitType` + `resetsAt`, `result` carrying
    `api_error_status: 429`). We know WHAT and UNTIL WHEN.
  - `textual`: only a natural-language error sentence comes back. We know
    THAT, never WHEN → `rateLimitType` and `resetsAt` stay null and
    display as "unknown window" (cf. `describeInterruption`).
  - `none`: the CLI says nothing at all. The absence of a signal then
    proves NOTHING — an unexplained death stays `unknown`, never "no
    rate limit".

This value drives no heuristic: `rateLimitFromEvent` applies every known rule
to every dialect (they are mutually exclusive). It is here to qualify
SILENCE, which no probe can do on its own.
