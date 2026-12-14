
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTriggerInfo

> **PluginTriggerInfo** = `object`

Retiring the hand-made triggers a plugin supersedes, API 6
(`ctx.triggers`, permission `triggers:disable`): list, disable, nothing else.
API 10 adds `triggers:read` / `triggers:write` / `triggers:execute`: `get`,
`create`, `remove` and `test` on the triggers the plugin owns.

## Properties

### actionHosts

> **actionHosts**: `string`[]

Host (with port) of each `webhook` action, never the path or query.

***

### enabled

> **enabled**: `boolean`

***

### event

> **event**: `string` \| `null`

Event triggers only: the event kind they listen to (`todo_done`).

***

### id

> **id**: `string`

***

### mine

> **mine**: `boolean`

Created by THIS plugin: `remove` and `test` accept it.

***

### name

> **name**: `string`

***

### slug

> **slug**: `string` \| `null`

Webhook triggers only: the slug of `/api/triggers/hooks/<slug>`.

***

### source

> **source**: `"schedule"` \| `"webhook"` \| `"event"`
