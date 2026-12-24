
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStepField

> **PluginStepField** = `object`

A field a plugin step kind reads (config), hands over (output), or a proof's setting.

## Properties

### label?

> `optional` **label?**: `string`

What the editor shows; the field's name when absent.

***

### required?

> `optional` **required?**: `boolean`

Default `true`.

***

### type

> **type**: [`PluginPipelineFieldType`](PluginPipelineFieldType.md)

***

### values?

> `optional` **values?**: `string`[]

The values of an `enum` field, and only of one.
