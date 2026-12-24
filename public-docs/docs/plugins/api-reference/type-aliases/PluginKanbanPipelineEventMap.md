
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipelineEventMap

> **PluginKanbanPipelineEventMap** = `object`

Kanban pipelines and approvals, API 37. `ctx.kanban.pipelines` reads the
built-ins and the pipelines the plugin owns, and writes only those
(`kanban-pipelines:read` / `kanban-pipelines:write`); `registerStepKind` and
`registerProof` contribute a daemon-run job step and a proof, named
`<plugin-id>:<id>` (`kanban-pipelines:extend`). `ctx.approvals.list` gives
the approvals waiting on the caller's chains (`approvals:read`); deciding
stays a person's gesture. The events `kanban_pipeline_*` and `approval_*`
carry their `origin`.

## Properties

### approval\_pending

> **approval\_pending**: [`PluginApprovalEvent`](PluginApprovalEvent.md)

***

### approval\_resolved

> **approval\_resolved**: [`PluginApprovalEvent`](PluginApprovalEvent.md)

***

### kanban\_pipeline\_created

> **kanban\_pipeline\_created**: [`PluginKanbanPipelineEvent`](PluginKanbanPipelineEvent.md)

***

### kanban\_pipeline\_deleted

> **kanban\_pipeline\_deleted**: [`PluginKanbanPipelineEvent`](PluginKanbanPipelineEvent.md)

***

### kanban\_pipeline\_updated

> **kanban\_pipeline\_updated**: [`PluginKanbanPipelineEvent`](PluginKanbanPipelineEvent.md)
