
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: PROVIDER\_RETRY

> `const` **PROVIDER\_RETRY**: `"provider_retry"` = `'provider_retry'`

Normalized event type for a request the PROVIDER is retrying on its own
(codex's `Reconnecting... 2/5`, claude's `system/api_retry`).

NEVER a turn end: the CLI is still working, and the turn closes later with
its own `result`. Persisted, so the chat replays the attempt line and the
daemon knows how many retries the provider spent before a failure.
