
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PermissionStrategy

> **PermissionStrategy** = `object`

How tool uses are arbitrated.

## Properties

### appliesMode?

> `readonly` `optional` **appliesMode?**: `boolean`

The provider enforces the agent's `permission_mode` (and its grants) itself before
it asks, as Pi's gate does: the UI then says the mode applies, instead of the
generic `protocol` line where the agent's own rules decide what never reaches a
card. Only a session protocol that asks can say it (`model: 'protocol'`, not `byAgent`).

***

### byAgent?

> `readonly` `optional` **byAgent?**: `boolean` \| ((`profileId`) => `boolean`)

The agent arbitrates its own tool uses and never asks Timon (cf.
`SessionCapabilities.permissionsByAgent`), for every profile or per profile.
Only a session protocol can say it: `model: 'protocol'`.

***

### fenceUnixSockets?

> `readonly` `optional` **fenceUnixSockets?**: () => `boolean`

Whether the mission fence opens Unix sockets to this provider's next launch, asked at each
launch: a CLI whose sign-in sits behind one (a keychain over the D-Bus session bus) can then
reach it, once a person allowed it on the provider's page. Heard from a provider the release
ships only: a third-party one would open Docker or ssh-agent to its missions. A throw is a
no. Absent = the fence's own rule (the setting and its exceptions).

#### Returns

`boolean`

***

### model

> `readonly` **model**: [`PermissionModel`](PermissionModel.md)

***

### nestedSandbox?

> `readonly` `optional` **nestedSandbox?**: [`NestedSandboxDeclaration`](NestedSandboxDeclaration.md)

The CLI has a sandbox of its own that cannot run inside Timon's mission
fence, and this is how a fenced launch turns it off: the fence then
applies the level that sandbox would have (`NestedSandboxDeclaration`).
Absent = the CLI has no such sandbox, or none Timon ever turns on.

***

### supportedModes?

> `readonly` `optional` **supportedModes?**: readonly [`PermissionMode`](PermissionMode.md)[]

The only permission modes this provider can honour, `plan` among them. A CLI
that cannot ask for an approval mid-turn and has no judge of its own leaves
`auto` out (Grok: `['plan', 'default', 'acceptEdits', 'bypassPermissions']`).
Timon runs every other mode in `plan`, never higher, except `auto` (see
below): the launch receives the resolved mode, the permission ceiling judges
it, and the screens offer only these. Absent = every mode is honoured as such.

List `auto` ONLY when the CLI has a judge of its own (a classifier or a
reviewing model that decides every action and only sends up the doubtful
ones), and put that judge behind it at launch. A CLI without one leaves
`auto` out and lists `acceptEdits`: an agent set to `auto` then runs in
`acceptEdits` (`AUTO_MODE_FALLBACK`), not in `plan`. An agent with no mode
set resolves as `auto`, the product's default.

***

### unfencedOnlyModes?

> `readonly` `optional` **unfencedOnlyModes?**: readonly [`PermissionMode`](PermissionMode.md)[]

Modes the provider honours only OUTSIDE Timon's mission fence: their judge
lives in the CLI's own sandbox, which a fenced launch turns off
(`nestedSandbox`, required with it). Where the fence applies (Landlock on
Linux, Seatbelt on macOS, isolation not off), these modes leave the
supported list: the screens stop offering them, and an agent set to one
runs as the list resolves it (`auto` in `acceptEdits`). Each must be one of
`supportedModes` (of every mode when that is absent), never `plan`.
Absent = every supported mode is honoured, fenced or not.
