
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProjectPatch

> **PluginProjectPatch** = `Partial`\<`Omit`\<[`PluginProjectInput`](PluginProjectInput.md), `"slug"` \| `"cwd"`\>\> & `object`

Fields of `PluginProjectInput` to change; an empty string clears `workspace`, `speech`, `icon`, `kind`,
and puts `color` back on the colour drawn from the name. A field left out keeps its value.

## Type Declaration

### cwd?

> `optional` **cwd?**: `string`

Accepted only while the project has no working directory yet.
