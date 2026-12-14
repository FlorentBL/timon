
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionCapabilities

> **SessionCapabilities** = `object`

What THIS agent, in THIS session, will actually do — settled by the
handshake, never read off a backend name.

A driver reports behaviour, not advertisement: an agent's own capability
announcement can be wrong (opencode announces MCP over http/sse only and
runs a stdio server; Hermes announces none and runs one), so `mcp` says
"a stdio MCP server handed to the session works", as the dialect verified.

## Properties

### image

> `readonly` **image**: `boolean`

Image blocks are accepted in a prompt.

***

### loadSession

> `readonly` **loadSession**: `boolean`

A stored session can be reopened, history replayed by the agent.

***

### mcp

> `readonly` **mcp**: `boolean`

MCP servers given at session creation are honoured (stdio).

***

### permissionsByAgent?

> `readonly` `optional` **permissionsByAgent?**: `boolean`

This agent arbitrates its own tool uses and never asks TIMON (opencode
 refuses a write outside its cwd without a word). Absent = false: the
 round trip through `SessionHost.requestPermission` is what guards it. The
 UI reads it to say "permissions handled by the agent" instead of showing
 a card that will never come; nothing is fabricated to stand in for the
 guard the agent does not offer.

***

### resume

> `readonly` **resume**: `boolean`

A stored session can be reopened WITHOUT replaying its history.
