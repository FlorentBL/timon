
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskUpdatedEvent

> **PluginTaskUpdatedEvent** = `Readonly`\<\{ `changed`: readonly `string`[]; `kind`: `"task_updated"`; `origin`: [`PluginTaskOrigin`](PluginTaskOrigin.md); `previous`: `Readonly`\<`Record`\<`string`, `unknown`\>\>; `task`: `Readonly`\<[`PluginTask`](PluginTask.md)\>; `taskId`: `string`; \}\>

`changed` names the watched columns that moved (`status`, `title`, `agent_name`…),
 `previous` holds what they were. A write that changed none emits nothing.
