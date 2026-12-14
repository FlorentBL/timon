
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LaunchStrategy

> **LaunchStrategy** = `object`

Builds the command of one launch. The daemon spawns it: a provider describes, it never holds a process.

## Methods

### launch()

> **launch**(`spawn`, `profile`): `Promise`\<[`SpawnResult`](SpawnResult.md)\>

#### Parameters

##### spawn

[`BuildSpawnOpts`](BuildSpawnOpts.md)

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

#### Returns

`Promise`\<[`SpawnResult`](SpawnResult.md)\>
