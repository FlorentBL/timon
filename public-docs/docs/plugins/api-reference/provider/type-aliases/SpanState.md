
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SpanState

> **SpanState** = `object`

Per-mission span state, owned by `RunningAgent` and mutated in place by
`Dialect.spans`. Rebuilt on `--resume` from the mission's `running` spans,
so a turn cut by a crash is closed by the
`result` of the resumed process rather than left open forever.

## Properties

### maxBytes

> **maxBytes**: `number`

Ceiling, in UTF-8 bytes, for `input` / `output` (setting
 `TIMON_TRACE_SPAN_MAX_BYTES`). Carried here so the dialect never has to
 read settings itself — it stays pure and testable.

***

### missionId

> **missionId**: `string`

***

### tools

> **tools**: `Map`\<`string`, [`OpenSpan`](OpenSpan.md)\>

Open `tool` spans by `tool_use_id`, waiting for their `tool_result`.

***

### traceId

> **traceId**: `string`

Causal root, copied onto every span (`missions.trace_id`).

***

### turn

> **turn**: [`OpenSpan`](OpenSpan.md) \| `null`

The enclosing `turn` span, or null between two turns.
