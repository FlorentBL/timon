
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProjectInput

> **PluginProjectInput** = `object`

Projects, series and task worktrees, API 10. `ctx.projects` (permissions
`projects:read` / `projects:manage`): list, register and edit projects, their
workspaces and role pins, with `project_created` / `project_updated` events (host
half only, `events:subscribe` + `projects:read`) that carry the writer's
`origin`. `ctx.series` (`series:read` / `series:manage`): the fallback plan and
per-role LLM choices of a task series. `ctx.worktrees` (`worktrees:read` /
`worktrees:manage`): where a task's worktree is, force-create it, dispose it
once merged. The `:manage` permissions are sensitive. Errors carry a `code`.

## Properties

### color?

> `optional` **color?**: `string`

`#RRGGBB`; derived from the name when omitted. In `update`, an empty string puts it back on that colour.

***

### createWorkspace?

> `optional` **createWorkspace?**: `boolean`

Create `workspace` when it does not exist yet. Default false.

***

### cwd?

> `optional` **cwd?**: `string`

Absolute path of an existing directory on the host.

***

### icon?

> `optional` **icon?**: `string`

An emoji or short code (32 characters at most), or a picture uploaded to the
 daemon (`/api/uploads/projects/…`); a web address is refused (`invalid`).

***

### kind?

> `optional` **kind?**: `string`

`client` | `perso` — free text, empty clears.

***

### name?

> `optional` **name?**: `string`

***

### slug

> **slug**: `string`

Letters, digits, dots, dashes, underscores; ≤ 64 characters.

***

### speech?

> `optional` **speech?**: `string`

***

### status?

> `optional` **status?**: `string`

***

### workspace?

> `optional` **workspace?**: `string`

An EXISTING workspace (matched ignoring case), unless `createWorkspace`.
