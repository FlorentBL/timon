
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleToolResult

> **PluginGoogleToolResult** = `Readonly`\<\{ `account`: `string`; `content`: readonly `unknown`[]; `expires_at`: `number`; `isError`: `boolean`; `source`: `"google"`; `structuredContent?`: `Readonly`\<`Record`\<`string`, `unknown`\>\>; \}\>

What Google's MCP server answered (`CallToolResult`), marked as Google
content. A tool-level failure comes back here with `isError: true`, not as
a throw. Content derived from it must be dropped by `expires_at` at the
latest, and at once when the account is `removed`.
