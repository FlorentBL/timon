
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# ~~Type Alias: PluginLegacyPipelinePermission~~

> **PluginLegacyPipelinePermission** = `"pipelines:read"` \| `"pipelines:write"` \| `"pipelines:run"`

## Deprecated

The permissions of the legacy `ctx.pipelines`
(`pipelines:read`, `pipelines:write`, `pipelines:run`). Kanban pipelines
replace it: use `ctx.kanban.pipelines` and the `kanban-pipelines:*` permissions. Still
accepted, so a plugin that declares them installs and runs as before.
