
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSyncEffect

> **PluginSyncEffect** = [`PluginDisposer`](PluginDisposer.md) \| `Iterable`\<[`PluginDisposer`](PluginDisposer.md), `void`, `void`\>

Accepted effect body forms — the kernel's Cordis 4.0.1 `Effect`, not a
subset: a disposer, an iterable producing several, or either async form.
Freezing less would force `apiVersion 2` on the first plugin that releases
an asynchronous resource.
