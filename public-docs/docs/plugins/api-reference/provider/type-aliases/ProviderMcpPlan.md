
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderMcpPlan

> **ProviderMcpPlan** = `object`

Timon's MCP servers for ONE mission, neutral: the plugin serializes them for its
CLI with `runtime.mcp.serialize*`.

## Properties

### allAccountConnectorsExcluded?

> `readonly` `optional` **allAccountConnectorsExcluded?**: `boolean`

True when every claude.ai account connector Timon knows (and at least one) is excluded, so a CLI
that can switch such connectors off as a whole may do so: its tool rules do not stop it from
sending their server instructions in every request.

***

### commandPolicy

> `readonly` **commandPolicy**: *typeof* `COMMAND_POLICY`

What no agent may run, and the Timon CLI commands a mission needs: decisions of the product.

***

### daemonUrl

> `readonly` **daemonUrl**: `string`

***

### excludedServers?

> `readonly` `optional` **excludedServers?**: readonly `string`[]

Names of account-hosted connectors this agent excluded, without credentials.

***

### identityEnv

> `readonly` **identityEnv**: `Readonly`\<`Record`\<`string`, `string`\>\>

The environment that identifies the mission to the servers above: the daemon's
address, the mission and the agent — and `TIMON_API_TOKEN` as a REFERENCE the
daemon swaps for the token. Absent outside a launch (a probe has no mission,
hence no identity to give).

***

### permissionTool

> `readonly` **permissionTool**: `string` \| `null`

The tool a CLI routes permission requests to, when `permissionPrompt` was asked.

***

### preApprovedTools

> `readonly` **preApprovedTools**: readonly `string`[]

Tools every agent may call without a card (`mcp__<server>__<tool>`); a decision of the product.

***

### scripts

> `readonly` **scripts**: `object`

Where the bundled scripts of the `timon` and forms servers live.

#### forms

> `readonly` **forms**: `string`

#### timon

> `readonly` **timon**: `string`

***

### servers

> `readonly` **servers**: readonly [`ProviderMcpServer`](ProviderMcpServer.md)[]

`timon`, `timon_ask`, the project's `grepai` and browser, then the agent's own servers.
