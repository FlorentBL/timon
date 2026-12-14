
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSqlStatement

> **PluginSqlStatement** = `object`

A prepared statement of the plugin's own database. Parameters bind positionally or by name.

## Methods

### all()

> **all**(...`params`): `Record`\<`string`, `unknown`\>[]

#### Parameters

##### params

...`unknown`[]

#### Returns

`Record`\<`string`, `unknown`\>[]

***

### get()

> **get**(...`params`): `Record`\<`string`, `unknown`\> \| `undefined`

#### Parameters

##### params

...`unknown`[]

#### Returns

`Record`\<`string`, `unknown`\> \| `undefined`

***

### run()

> **run**(...`params`): `object`

#### Parameters

##### params

...`unknown`[]

#### Returns

`object`

##### changes

> **changes**: `number`

##### lastInsertRowid

> **lastInsertRowid**: `number`
