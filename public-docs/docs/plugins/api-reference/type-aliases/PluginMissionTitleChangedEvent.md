
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionTitleChangedEvent

> **PluginMissionTitleChangedEvent** = `Readonly`\<\{ `agent`: `string`; `kind`: `"mission_title_changed"`; `missionId`: `string`; `origin`: `MissionTitleOrigin`; `source`: `MissionTitleSource` \| `null`; `title`: `string` \| `null`; \}\>

The mission's title was written. `source` ranks who set it
(`manual` > `preset` > `native` > `generated`; null = cleared) and `origin`
says who caused the write — a plugin's own rename comes back as
`{ kind: 'plugin', id: <its id> }`, so it can ignore its echo.
