
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ModelsStrategy

> **ModelsStrategy** = `object`

Model ids the CLI itself says this account may use, or `DiscoveredModel` entries carrying a model's levels and context window; rejects when it cannot tell. Never opens a session to ask.

## Methods

### discover()

> **discover**(`profile`): `Promise`\<(`string` \| [`DiscoveredModel`](DiscoveredModel.md))[]\>

#### Parameters

##### profile

[`ProfileRuntime`](ProfileRuntime.md)

#### Returns

`Promise`\<(`string` \| [`DiscoveredModel`](DiscoveredModel.md))[]\>
