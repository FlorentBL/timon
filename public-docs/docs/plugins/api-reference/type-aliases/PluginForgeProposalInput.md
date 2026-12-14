
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginForgeProposalInput

> **PluginForgeProposalInput** = `object`

A comment the plugin proposes on an issue or a pull request. Nothing is
written on the forge: a signed-in person reads it in the "Publish on GitHub"
window, may edit it, and publishes or discards it.

## Properties

### body

> **body**: `string`

At most 8,000 characters, no control character.

***

### key

> **key**: `string`

One key, one proposal: proposing again under the same key returns the
proposal already made, whatever its state. Up to 120 characters, scoped to
the plugin, so two plugins never share one.

***

### sourceRef?

> `optional` **sourceRef?**: `string`

What the proposal comes from (`todo:<id>`…), shown to nobody but the plugin.

***

### target

> **target**: `object`

#### number

> **number**: `number`

#### type

> **type**: `"issue"` \| `"pull"`
