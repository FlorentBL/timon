
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskAssignedEvent

> **PluginTaskAssignedEvent** = `Readonly`\<\{ `kind`: `"task_assigned"`; `origin`: [`PluginTaskOrigin`](PluginTaskOrigin.md); `previousAgent`: `string`; `task`: `Readonly`\<[`PluginTask`](PluginTask.md)\>; `taskId`: `string`; \}\>

The task's `agent_name` changed (alongside its `task_updated`).
