
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginForgeMergeState

> **PluginForgeMergeState** = `"behind"` \| `"blocked"` \| `"clean"` \| `"dirty"` \| `"draft"` \| `"has_hooks"` \| `"unstable"` \| `"unknown"`

How the forge sees a pull request against its base: `behind` asks for a
 branch update, `dirty` is a conflict, `blocked` waits for a review or a
 required check, `unknown` while GitHub computes it.
