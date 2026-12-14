
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginCommandInput

> **PluginCommandInput** = `object`

The screen and the conversation, API 10 — host half. `ctx.layout`
(`layout:read`, `layout:propose`, `layout:presets`) reads the arrangement of
the account of the request and asks its owner to change it; `ctx.ui.navigate`
(`layout:propose`) asks them to go to a page; `ctx.onboarding.profile()`
(`onboarding:read`) reads the profile they picked. Every change is a card in
one of that account's own missions that only they can apply, shown as coming
from `plugin:<id>`; the answer is read back with `layout.proposals`. `ctx.chat`
(`chat:media`, `chat:command`) shows a media and proposes a command the owner
may paste into their terminal. A job has no account: every call throws
`no_owner`. Errors are `PluginLayoutError`, with a `PluginLayoutErrorCode`.

## Properties

### command

> **command**: `string`

One line of printable text, ≤ 2000 characters.

***

### missionId

> **missionId**: `string`

***

### note?

> `optional` **note?**: `string`

≤ 300 characters, shown on the card.

***

### sessionId?

> `optional` **sessionId?**: `string`

The terminal session the owner pastes into; the project's by default.
