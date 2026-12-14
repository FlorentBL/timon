
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTriggerTestOptions

> **PluginTriggerTestOptions** = `object`

Retiring the hand-made triggers a plugin supersedes, API 6
(`ctx.triggers`, permission `triggers:disable`): list, disable, nothing else.
API 10 adds `triggers:read` / `triggers:write` / `triggers:execute`: `get`,
`create`, `remove` and `test` on the triggers the plugin owns.

## Properties

### execute?

> `optional` **execute?**: `boolean`

Off by default: a test shows what would happen, it does not do it. Needs `triggers:execute`.

***

### headers?

> `optional` **headers?**: `Record`\<`string`, `string`\>

***

### payload?

> `optional` **payload?**: `unknown`
