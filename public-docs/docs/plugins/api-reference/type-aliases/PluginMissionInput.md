
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionInput

> **PluginMissionInput** = `object` & [`PluginMissionSpawnOverrides`](PluginMissionSpawnOverrides.md)

## Type Declaration

### agent

> **agent**: `string`

### images?

> `optional` **images?**: readonly `object`[]

API 31 — first-turn image input, also available with `readOnly`. Up to six
PNG, JPEG, WebP or GIF images of at most 8 MiB each, as standard padded
base64 without a data URL prefix. If the provider reports that it cannot
receive images, Timon sends the brief with a notice instead.

### meta?

> `optional` **meta?**: `unknown`

Free metadata attached to the source. `channel` is enforced by the facade.

### mission

> **mission**: `string`

### title?

> `optional` **title?**: `string`

Display name of the mission (`title_source = 'preset'`, ≤ 200 characters); absent, Timon generates one for a user conversation.
