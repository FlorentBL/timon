
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: EnvResolver

> **EnvResolver** = (`launch?`) => `Record`\<`string`, `string`\> \| `Promise`\<`Record`\<`string`, `string`\>\>

What a plugin may give as `env` instead of a record: called at EACH spawn,
so a short-lived token is refreshed by the plugin and never frozen by the
daemon. May be async (an OAuth exchange is a network call). `launch` says
for whom (cf. `BackendLaunchContext`); a resolver that takes no argument
keeps working unchanged.

## Parameters

### launch?

[`BackendLaunchContext`](BackendLaunchContext.md)

## Returns

`Record`\<`string`, `string`\> \| `Promise`\<`Record`\<`string`, `string`\>\>
