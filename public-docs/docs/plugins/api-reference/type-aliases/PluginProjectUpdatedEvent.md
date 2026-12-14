
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProjectUpdatedEvent

> **PluginProjectUpdatedEvent** = `Readonly`\<\{ `changed`: readonly `string`[]; `kind`: `"project_updated"`; `origin`: [`PluginProjectOrigin`](PluginProjectOrigin.md); `project`: [`PluginProject`](PluginProject.md); `slug`: `string`; \}\>

Projects, series and task worktrees, API 10. `ctx.projects` (permissions
`projects:read` / `projects:manage`): list, register and edit projects, their
workspaces and role pins, with `project_created` / `project_updated` events (host
half only, `events:subscribe` + `projects:read`) that carry the writer's
`origin`. `ctx.series` (`series:read` / `series:manage`): the fallback plan and
per-role LLM choices of a task series. `ctx.worktrees` (`worktrees:read` /
`worktrees:manage`): where a task's worktree is, force-create it, dispose it
once merged. The `:manage` permissions are sensitive. Errors carry a `code`.
