
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAutomationEventMap

> **PluginAutomationEventMap** = `{ [K in Exclude<PluginAutomationEventKind, PluginLegacyPipelineEventKind>]: PluginAutomationEvent extends infer E ? E extends { kind: infer Kd } ? K extends Kd ? E : never : never : never }` & `object`

The events of one kind, for `ctx.events.on(kind, handler)`. The legacy
pipeline kinds are spelled out so each one carries its deprecation.

## Type Declaration

### ~~pipeline\_created~~

> **pipeline\_created**: [`PluginPipelineEvent`](PluginPipelineEvent.md)

#### Deprecated

A legacy pipeline template was created (`ctx.pipelines`); use `ctx.kanban.pipelines`. Still emitted.

### ~~pipeline\_deleted~~

> **pipeline\_deleted**: [`PluginPipelineEvent`](PluginPipelineEvent.md)

#### Deprecated

A legacy pipeline template was deleted (`ctx.pipelines`); use `ctx.kanban.pipelines`. Still emitted.

### ~~pipeline\_run\_started~~

> **pipeline\_run\_started**: [`PluginPipelineRunStartedEvent`](PluginPipelineRunStartedEvent.md)

#### Deprecated

A legacy pipeline template started a run (`ctx.pipelines`); a task follows its Kanban pipeline on its own. Still emitted.

### ~~pipeline\_updated~~

> **pipeline\_updated**: [`PluginPipelineEvent`](PluginPipelineEvent.md)

#### Deprecated

A legacy pipeline template was updated (`ctx.pipelines`); use `ctx.kanban.pipelines`. Still emitted.
