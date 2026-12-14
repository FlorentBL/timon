
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskDeletedEvent

> **PluginTaskDeletedEvent** = `Readonly`\<\{ `kind`: `"task_deleted"`; `origin`: [`PluginTaskOrigin`](PluginTaskOrigin.md); `task`: `Readonly`\<\{ `agent_name`: `string`; `id`: `string`; `links`: readonly [`PluginTaskLink`](PluginTaskLink.md)[]; `mirror`: `boolean`; `owner_user_id`: `string` \| `null`; `project`: `string` \| `null`; `status`: `string`; `title`: `string`; `type`: `string`; \}\>; `taskId`: `string`; \}\>

Taken before the delete: the task and its links no longer exist.
