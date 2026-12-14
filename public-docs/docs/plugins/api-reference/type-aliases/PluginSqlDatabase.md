
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSqlDatabase

> **PluginSqlDatabase** = `object`

The plugin's own SQLite database (API 15, permission `storage:sql`): a file of
its own under its data folder, migrated by the core from the manifest's
`migrations` folder before `apply`. Synchronous, like the queries it runs.
`ATTACH`, `DETACH` and `load_extension` are refused.

## Methods

### prepare()

> **prepare**(`sql`): [`PluginSqlStatement`](PluginSqlStatement.md)

#### Parameters

##### sql

`string`

#### Returns

[`PluginSqlStatement`](PluginSqlStatement.md)

***

### transaction()

> **transaction**\<`T`\>(`fn`): `T`

Runs `fn` in one transaction: everything or nothing.

#### Type Parameters

##### T

`T`

#### Parameters

##### fn

() => `T`

#### Returns

`T`
