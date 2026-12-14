
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentDeleteOptions

> **PluginAgentDeleteOptions** = `object`

Options of `ctx.agents.delete` (API 15). `purge: true` removes the agent
for good instead of moving it to the agent trash: nothing is left to
restore. Reserved to the agents THIS plugin created, whoever the caller is
(a superadmin included): undoing its own half-made agent is the use, not
erasing somebody else's.

## Properties

### purge?

> `optional` **purge?**: `boolean`
