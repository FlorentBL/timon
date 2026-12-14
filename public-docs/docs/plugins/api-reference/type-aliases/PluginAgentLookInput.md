
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentLookInput

> **PluginAgentLookInput** = `Omit`\<[`PluginAgentLook`](PluginAgentLook.md), `"acc"`\> & `object`

A look to write: `acc` may be left out (no accessory), `color` is compared
case-insensitively. A pack's part is accepted while its plugin is installed
and enabled and declares it for that field. Any other value, or any other
key, is refused with `invalid` and a message naming the accepted values.

## Type Declaration

### acc?

> `optional` **acc?**: [`PluginAgentLook`](PluginAgentLook.md)\[`"acc"`\]
