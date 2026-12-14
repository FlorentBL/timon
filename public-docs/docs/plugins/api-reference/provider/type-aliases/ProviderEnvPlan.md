
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderEnvPlan

> **ProviderEnvPlan** = `object`

The base environment of a mission's process.

## Properties

### env

> `readonly` **env**: `Readonly`\<`Record`\<`string`, `string`\>\>

What the daemon would give the CLI of this mission before its own spec: the
system variables, the identity pointers (`TIMON_MISSION_ID`, `TIMON_API`…) and
the variables the provider declared `passthroughEnv`. Never `TIMON_API_TOKEN`
(it travels as a reference, `ProviderMcpPlan.identityEnv`). For a provider
shipped inside the product it also holds the vault slice the mission was
granted; for any other, never a vault value nor the daemon's environment.

***

### project

> `readonly` **project**: `string` \| `null`

The project the mission works for, from the agent's declaration or the cwd.
