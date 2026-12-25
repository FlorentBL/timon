
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# ~~Type Alias: PluginPipelineRunStartedEvent~~

> **PluginPipelineRunStartedEvent** = `Readonly`\<\{ `kind`: `"pipeline_run_started"`; `origin`: `AutomationOrigin`; `pipelineId`: `string`; `runId`: `string`; `steps`: `ReadonlyArray`\<`Readonly`\<\{ `stepId`: `string`; `taskId`: `string`; \}\>\>; \}\>

## Deprecated

Run of a legacy pipeline template (`ctx.pipelines`); a task follows its Kanban pipeline on its own. Still emitted.
