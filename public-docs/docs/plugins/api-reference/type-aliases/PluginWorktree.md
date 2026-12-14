
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWorktree

> **PluginWorktree** = `Readonly`\<\{ `base`: `string` \| `null`; `branch`: `string` \| `null`; `mergedCommitSha`: `string` \| `null`; `path`: `string` \| `null`; `taskId`: `string`; \}\>

The worktree of a task, as a plugin sees it. Every field but `taskId` is `null` until one exists.
