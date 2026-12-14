
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: NormalizedEvent

> **NormalizedEvent** = `object`

One line of JSONL output, after backend-specific normalization. We keep
Claude's stream-json shape as the "native" event vocabulary across the
orchestrator (everything downstream — DB events table, SSE bus, UI — is
already structured around `type` strings like 'system', 'assistant',
'user', 'result'). The Codex backend rewrites Codex-native events into
this shape, so the UI doesn't need to learn two dialects.

`payload` is the JSON value to persist; `type` is what goes in the events
table's `type` column and on the bus.

## Properties

### payload

> **payload**: `unknown`

***

### type

> **type**: `string`
