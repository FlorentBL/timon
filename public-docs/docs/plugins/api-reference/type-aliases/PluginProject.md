
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProject

> **PluginProject** = `Readonly`\<\{ `color`: `string` \| `null`; `createdBy`: `string` \| `null`; `cwd`: `string` \| `null`; `icon`: `string` \| `null`; `kind`: `string` \| `null`; `lastActivity`: `number` \| `null`; `mine`: `boolean`; `name`: `string` \| `null`; `ownerUserId?`: `string` \| `null`; `slug`: `string`; `speech`: `string` \| `null`; `status`: `string`; `workspace`: `string` \| `null`; \}\>

A project as a plugin sees it. `cwd` is `null` unless the caller may manage projects.
