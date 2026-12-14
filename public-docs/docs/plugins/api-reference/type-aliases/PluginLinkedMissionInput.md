
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginLinkedMissionInput

> **PluginLinkedMissionInput** = `object`

A mission started for the account. The agent runs with its own
configuration: the caller chooses no model, backend, permission mode, tool,
skill or MCP server (an extra field is `invalid`). `readOnly` only narrows.

## Properties

### agent

> **agent**: `string`

***

### mission

> **mission**: `string`

***

### readOnly?

> `optional` **readOnly?**: `boolean`

See `PluginMissionSpawnOverrides.readOnly`.

***

### title?

> `optional` **title?**: `string`

Display name, at most 200 characters.
