
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginLinkedTaskInput

> **PluginLinkedTaskInput** = `Pick`\<[`PluginTaskInput`](PluginTaskInput.md), `"title"` \| `"description"` \| `"type"` \| `"project"` \| `"priority"` \| `"scheduledAt"` \| `"base"` \| `"deps"` \| `"groupId"`\> & `object`

A task opened for the account, owned by it and run with the configuration
of its agent and project role: no model, backend, permission mode, tool,
skill, MCP server, fallback, pipeline or mirror (an extra field is
`invalid`). It goes through the project's review chain like any task.

## Type Declaration

### agent

> **agent**: `string`
