
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: NativeProviderDefinition

> **NativeProviderDefinition** = [`ProcessProviderDefinition`](ProcessProviderDefinition.md) & [`LaunchStrategy`](LaunchStrategy.md) \| [`RemoteProviderDefinition`](RemoteProviderDefinition.md)

What a plugin registers (`ctx.provider.registerProvider`): a provider that owns
a process says how to launch it. (`fromLegacy` builds the other kind, from a
dialect, per launch: the dialect's `buildSpawn` is already the daemon's.)
