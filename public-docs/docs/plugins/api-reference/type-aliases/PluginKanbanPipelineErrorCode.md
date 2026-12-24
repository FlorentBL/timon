
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginKanbanPipelineErrorCode

> **PluginKanbanPipelineErrorCode** = `"invalid"` \| `"not_found"` \| `"forbidden"` \| `"conflict"` \| `"denied"`

`invalid` (the definition is refused, `issues` names each field by path),
`not_found` (unknown, or not this plugin's to see), `forbidden` (a built-in,
or a pipeline another owner has), `conflict` (the id is taken, or the
pipeline changed since the version sent), `denied` (a step chooses an LLM,
which is a person's choice).
