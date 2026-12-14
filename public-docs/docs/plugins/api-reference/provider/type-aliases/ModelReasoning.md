
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ModelReasoning

> **ModelReasoning** = `object`

What is known of a model's thinking, and where it comes from.

## Properties

### catalogEntry?

> `optional` **catalogEntry?**: `string`

The models.dev entry that answered (`provider/model`), source `catalog` only.

***

### controls

> **controls**: [`ReasoningControl`](ReasoningControl.md)[]

***

### source

> **source**: `"declared"` \| `"agent"` \| `"catalog"`

***

### thinks

> **thinks**: `boolean`

False: the model does not think at all. True with no `controls`: it thinks
 and nothing sets it.
