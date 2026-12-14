
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginForgeIssueDetails

> **PluginForgeIssueDetails** = [`PluginForgeIssue`](PluginForgeIssue.md) & `Readonly`\<\{ `body`: `string`; `bodyTruncated`: `boolean`; `stateReason`: `"completed"` \| `"not_planned"` \| `"reopened"` \| `"duplicate"` \| `null`; \}\>

The GitHub repository of a project, API 19 — host half. `ctx.forge` reads a
project's issues, open pull requests and checks (`forge:read`) and proposes a
comment that a signed-in person publishes or discards (`forge:propose`); the
plugin never holds `gh` nor the project's account. Both sensitive. Every
text from the forge is data written by someone else. Errors carry a `code`.
