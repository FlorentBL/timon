
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginCommandRequest

> **PluginCommandRequest** = `Readonly`\<\{ `createdAt`: `number`; `id`: `string`; `missionId`: `string`; `resolvedAt`: `number` \| `null`; `status`: `CommandRequestStatus`; \}\>

A command card this plugin raised: its state and the owner's answer (`paste` = they run it, `done` = they ran it and reported back, `deny` = dismissed).
