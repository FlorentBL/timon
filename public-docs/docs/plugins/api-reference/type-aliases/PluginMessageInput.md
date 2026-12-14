
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMessageInput

> **PluginMessageInput** = `object`

## Properties

### as?

> `optional` **as?**: `string`

One of the plugin's own agents to write as. Default: `plugin:<id>`.

***

### kind?

> `optional` **kind?**: `"msg"` \| `"request"`

`request` expects an answer and needs `as`. Default `msg`.

***

### payload

> **payload**: `string` \| `Record`\<`string`, `unknown`\>

***

### to

> **to**: `string`

The recipient agent.
