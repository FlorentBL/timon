
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionInput

> **PluginMissionInput** = `object` & [`PluginMissionSpawnOverrides`](PluginMissionSpawnOverrides.md)

## Type Declaration

### agent

> **agent**: `string`

### meta?

> `optional` **meta?**: `unknown`

Free metadata attached to the source. `channel` is enforced by the facade.

### mission

> **mission**: `string`

### title?

> `optional` **title?**: `string`

Display name of the mission (`title_source = 'preset'`, ≤ 200 characters); absent, Timon generates one for a user conversation.
