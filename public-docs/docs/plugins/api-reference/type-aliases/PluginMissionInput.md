
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionInput

> **PluginMissionInput** = `object` & [`PluginMissionSpawnOverrides`](PluginMissionSpawnOverrides.md)

## Type Declaration

### agent

> **agent**: `string`

### images?

> `optional` **images?**: readonly `object`[]

API 32 — first-turn image input, also available with `readOnly`. Up to six
PNG, JPEG, WebP or GIF images of at most 8 MiB each, as standard padded
base64 without a data URL prefix. If the provider reports that it cannot
receive images, Timon sends the brief with a notice instead.

### meta?

> `optional` **meta?**: `unknown`

Free metadata attached to the source. `channel` is enforced by the facade.

### mission

> **mission**: `string`

### remote?

> `optional` **remote?**: [`PluginRemoteOrigin`](PluginRemoteOrigin.md)

API 32 — the mission is caused by another machine. Timon marks it remote
for its whole life, and for whatever it starts in turn: it runs only
inside the strict fence, whoever owns it, and its Timon token only reads
and notifies. Where this machine cannot apply that fence fully (Windows,
no fence, Landlock below ABI 3, isolation off, an agent in
`bypassPermissions`, a Unix socket exception), the spawn is refused with
`remote_execution_refused`, never run unfenced. Check
`ctx.system.remoteExecution()` before offering the machine to a peer. The
mark only tightens: nothing in `meta` can set or lift it.

### title?

> `optional` **title?**: `string`

Display name of the mission (`title_source = 'preset'`, ≤ 200 characters); absent, Timon generates one for a user conversation.
