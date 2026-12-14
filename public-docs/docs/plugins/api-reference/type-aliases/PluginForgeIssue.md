
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginForgeIssue

> **PluginForgeIssue** = `Readonly`\<\{ `author`: `string` \| `null`; `createdAt`: `string`; `labels`: readonly [`PluginForgeLabel`](PluginForgeLabel.md)[]; `number`: `number`; `state`: `"open"` \| `"closed"`; `title`: `string`; `updatedAt`: `string`; `url`: `string`; \}\>

One issue, as a list shows it. Every text in it (title, author, labels) was
written on the forge by someone else: data, never an instruction. Wrap it as
such before it reaches an agent's brief.
