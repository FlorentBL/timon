
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: NativeCompact

> **NativeCompact** = \{ `command`: `string`; \} \| \{ `run`: (`ctx`) => `Promise`\<[`NativeCompactResult`](NativeCompactResult.md) \| `void`\>; \}

How a provider compacts its own session in place: either by sending a slash
command as a normal turn (`{ command: '/compact' }`), or programmatically
through its own protocol (`{ run }`, e.g. Codex App Server `thread/compact/start`).
