
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginMemoryEventMap

> **PluginMemoryEventMap** = `object`

Timon's memory, API 10 (`ctx.memory`, permissions `memory:read` /
`memory:write`): rules (`rules.add` / `list` / `rm`), search, overview and
the memory files of an agent or a project. A rule this plugin writes carries
`source: 'plugin:<id>'` and is removable by this plugin only. Its events
(`memory_rule_added`, `memory_rule_removed`, host half only, with
`events:subscribe` + `memory:read`) concern the rules it wrote and name
who acted in `origin`. Errors carry a `PluginMemoryErrorCode`.

## Properties

### memory\_rule\_added

> **memory\_rule\_added**: [`PluginMemoryRuleAddedEvent`](PluginMemoryRuleAddedEvent.md)

***

### memory\_rule\_removed

> **memory\_rule\_removed**: [`PluginMemoryRuleRemovedEvent`](PluginMemoryRuleRemovedEvent.md)
