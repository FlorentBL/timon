
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionEventMap

> **PluginMissionEventMap** = `object`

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

### event

> **event**: [`PluginMissionTranscriptEvent`](PluginMissionTranscriptEvent.md)

***

### event\_delta

> **event\_delta**: [`PluginMissionTranscriptDeltaEvent`](PluginMissionTranscriptDeltaEvent.md)

***

### mission\_started

> **mission\_started**: [`PluginMissionStartedEvent`](PluginMissionStartedEvent.md)

***

### mission\_title\_changed

> **mission\_title\_changed**: [`PluginMissionTitleChangedEvent`](PluginMissionTitleChangedEvent.md)

***

### turn\_complete

> **turn\_complete**: [`PluginMissionTurnCompleteEvent`](PluginMissionTurnCompleteEvent.md)
