
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMissionEvent

> **PluginMissionEvent** = [`PluginMissionStartedEvent`](PluginMissionStartedEvent.md) \| [`PluginMissionTurnCompleteEvent`](PluginMissionTurnCompleteEvent.md) \| [`PluginMissionTitleChangedEvent`](PluginMissionTitleChangedEvent.md) \| [`PluginMissionTranscriptEvent`](PluginMissionTranscriptEvent.md) \| [`PluginMissionTranscriptDeltaEvent`](PluginMissionTranscriptDeltaEvent.md)

Mission control and traces, API 10. `ctx.missions` gains `send`, `kill`,
`fork`, `stopScope` (permission `missions:control`) and `search`, `summarize`
(`missions:transcript`); `spawn` takes `model`, `backend`, `extraSkills`,
`extraMcp`, `allow` (`PluginMissionSpawnOverrides`); `ctx.traces.get` reads a
causal trace (`missions:read`). `ctx.missions.rename` sets a title by hand
(`manual`, `missions:control`). The events `mission_started`, `turn_complete`,
`mission_title_changed` (`missions:read`) and the transcript stream `event` / `event_delta`
(`missions:transcript`) are filtered by the mission's owner. Errors carry a
`PluginMissionErrorCode`.
