
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderAgentConfig

> **ProviderAgentConfig** = `object`

What a provider may read of the agent a mission runs for: the stable subset
of `AgentConfig` that dialects have actually used to build a launch, without the rest of the
agent record (hierarchy, delegation rights, avatar…), which no provider has
any business with and which changes with the product.

`AgentConfig` is assignable to it: the daemon passes its own record as is.

## Properties

### allowed\_tools?

> `optional` **allowed\_tools?**: `string`[]

***

### browser\_profile\_id?

> `optional` **browser\_profile\_id?**: `string` \| `null`

undefined inherits; null disables browsing; an id is an explicit assignment.

***

### cwd?

> `optional` **cwd?**: `string`

***

### disallowed\_tools?

> `optional` **disallowed\_tools?**: `string`[]

***

### excluded\_mcp\_servers?

> `optional` **excluded\_mcp\_servers?**: `string`[]

External MCP ids the operator disabled for this agent.

***

### mcp\_servers?

> `optional` **mcp\_servers?**: `string`[]

TIMON-managed MCP server ids attached to the agent.

***

### model?

> `optional` **model?**: `string`

Model the mission was resolved to (task override, role, agent default).

***

### no\_account\_connectors?

> `optional` **no\_account\_connectors?**: `boolean`

Hides every claude.ai account connector, whether or not Timon has discovered it.

***

### permission\_mode?

> `optional` **permission\_mode?**: `string`

***

### project?

> `optional` **project?**: `string`

Project slug; absent when the agent runs outside any project.

***

### reasoningEffort?

> `optional` **reasoningEffort?**: `string` \| `null`

Thinking level, or null for the model's default.
