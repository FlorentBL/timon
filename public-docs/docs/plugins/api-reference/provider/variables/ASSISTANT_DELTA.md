
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: ASSISTANT\_DELTA

> `const` **ASSISTANT\_DELTA**: `"assistant_delta"` = `'assistant_delta'`

Normalized event type for the partial text of an in-progress reply.

EPHEMERAL BY CONTRACT: `processEvent` short-circuits this type BEFORE
`insertEvent`/`appendAgentLog` — a 3-minute turn produces thousands of
deltas; persisting them would blow up the `events` table (which feeds SSE
replay and summaries). They only travel on the bus and SSE. The full
`assistant` message remains the only persisted source: after a page
reload we fall back to block-by-block display.
