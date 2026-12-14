
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMemoryRuleInput

> **PluginMemoryRuleInput** = `object`

Timon's memory, API 10 (`ctx.memory`, permissions `memory:read` /
`memory:write`): rules (`rules.add` / `list` / `rm`), search, overview and
the memory files of an agent or a project. A rule this plugin writes carries
`source: 'plugin:<id>'` and is removable by this plugin only. Its events
(`memory_rule_added`, `memory_rule_removed`, host half only, with
`events:subscribe` + `memory:read`) concern the rules it wrote and name
who acted in `origin`. Errors carry a `PluginMemoryErrorCode`.

## Properties

### agent?

> `optional` **agent?**: `string`

The target of the scope: the agent name, the project slug or the role.

***

### kind?

> `optional` **kind?**: `"pitfall"` \| `"decision"` \| `"preference"`

`pitfall` (default), `decision` or `preference`.

***

### project?

> `optional` **project?**: `string`

***

### role?

> `optional` **role?**: `string`

***

### scope?

> `optional` **scope?**: `"agent"` \| `"project"` \| `"role"` \| `"global"`

`agent` (default), `project`, `role` or `global`.

***

### text

> **text**: `string`

***

### tier?

> `optional` **tier?**: `"normal"` \| `"core"`

`normal` (default) or `core` (superadmin caller only).
