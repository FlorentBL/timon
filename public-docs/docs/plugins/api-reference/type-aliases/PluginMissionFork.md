
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionFork

> **PluginMissionFork** = `object`

Mission control and traces, API 10. `ctx.missions` gains `send`, `kill`,
`fork`, `stopScope` (permission `missions:control`) and `search`, `summarize`
(`missions:transcript`); `spawn` takes `model`, `backend`, `extraSkills`,
`extraMcp`, `allow` (`PluginMissionSpawnOverrides`); `ctx.traces.get` reads a
causal trace (`missions:read`). `ctx.missions.rename` sets a title by hand
(`manual`, `missions:control`). The events `mission_started`, `turn_complete`,
`mission_title_changed` (`missions:read`) and the transcript stream `event` / `event_delta`
(`missions:transcript`) are filtered by the mission's owner. Errors carry a
`PluginMissionErrorCode`.

## Properties

### cached

> **cached**: `boolean`

***

### missionId

> **missionId**: `string`

***

### summary?

> `optional` **summary?**: `string`

The summary the fork was seeded with — transcript content, so only with `missions:transcript`.
