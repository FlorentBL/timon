
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionInfo

> **SessionInfo** = `object`

Result of the handshake.

## Properties

### capabilities

> `readonly` **capabilities**: [`SessionCapabilities`](SessionCapabilities.md)

***

### resumed

> `readonly` **resumed**: `boolean`

False when a `resumeSession` was asked for and the agent could not honour
 it: the driver then opened a fresh session instead of failing, and the
 caller must not claim the conversation continued.

***

### sessionId

> `readonly` **sessionId**: `string`

The provider's id for the session, the same one `extractSessionId` reads
 for the other dialects (persisted, and passed back as `resumeSession`).
