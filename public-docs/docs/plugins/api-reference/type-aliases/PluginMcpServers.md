
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMcpServers

> **PluginMcpServers** = `ScopedMcpServers`

Agents, messages, skills, MCP servers and the backend catalogue, API 10.

`ctx.agents.delete / rename / setAvatar / docs.*` (with `memoryScope` on
`update`) reach only the agents the plugin created; the docs need
`agents:docs:read` / `agents:docs:write`. `ctx.messages` is the inbox of those
agents (`messages:send` / `messages:read`), `ctx.skills` the Timon skills
(`skills:read` / `skills:write`, never a product skill), `ctx.mcpServers` the
MCP server declarations (`mcp-servers:read` / `mcp-servers:write`, secrets
always read back masked), `ctx.backends.list` the LLM catalogue
(`backends:read`). `agent_created`, `agent_updated` and `agent_deleted`
reach the plugin for the agents it created, with the `origin` of the write
(host half only, `events:subscribe` + `agents:read`). Errors carry a `code`.
`ctx.agents.export` (API 15, `agents:export`) reads the portable definition
of any agent the signed-in account may read, in a request only.
