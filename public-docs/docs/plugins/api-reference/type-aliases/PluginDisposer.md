
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginDisposer

> **PluginDisposer** = () => `void` \| `Promise`\<`void`\>

Function returned by an effect and called during unload. It may be async:
the kernel waits for it before considering the plugin unloaded, which is the
only reliable way to close a socket, file, or process.

## Returns

`void` \| `Promise`\<`void`\>
