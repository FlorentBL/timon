
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginOwnTrigger

> **PluginOwnTrigger** = [`PluginTriggerInfo`](PluginTriggerInfo.md) & `object`

A trigger this plugin owns: its definition too. No secret, ever.

## Type Declaration

### actions

> **actions**: `TriggerAction`[]

### config

> **config**: `Record`\<`string`, `unknown`\>

### createdAt

> **createdAt**: `number`

### filter

> **filter**: `unknown`

### grants

> **grants**: `string`[]

Permissions frozen on it: what its actions may do.

### lastRunAt

> **lastRunAt**: `number` \| `null`

### mine

> **mine**: `true`

### nextRunAt

> **nextRunAt**: `number` \| `null`

### updatedAt

> **updatedAt**: `number`

### url

> **url**: `string` \| `null`

Webhook triggers only: `/api/triggers/hooks/<slug>`.
