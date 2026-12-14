
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RateLimitHit

> **RateLimitHit** = `object`

What is known about a limit reached.

`window` and `resetsAt` are null when the dialect does not expose them
(`rateLimitReporting: 'textual'`, unless its sentence names the reopening):
it is an explicit UNKNOWN, to display as such, never to replace with a
plausible value.

## Properties

### kind

> **kind**: `"rate_limit"` \| `"exhausted"`

Two families that must NOT be handled alike:

  - `rate_limit`: a usage window is full. It reopens BY ITSELF, so a
    time-bounded cooldown is the right answer.
  - `exhausted`: the account has no credit left (HTTP 402, "balance
    exhausted"). Nothing reopens without a human topping the account up,
    so the default 5 h cooldown is doubly wrong — it retries into the wall
    and it suggests a reopening that will never come.

Everything downstream (series fallback, requeue) branches on the same hit;
only the cooldown duration and the notification differ.

***

### pending

> **pending**: `boolean`

The request is QUEUED while waiting for the quota, not rejected. The turn
can still succeed: it is a reason to mark the agent "paused", not
to conclude it died of it. The autopsy reads one as a cause only when the
mission ended still waiting on it.

***

### resetsAt

> **resetsAt**: `number` \| `null`

Reopening of the quota in epoch MILLISECONDS, or null if unknown.

***

### source

> **source**: `"event"` \| `"status"` \| `"text"`

Where the conclusion comes from — useful to judge its reliability.

***

### window

> **window**: `string` \| `null`

Quota window as named by the provider ('five_hour'…), or null.
