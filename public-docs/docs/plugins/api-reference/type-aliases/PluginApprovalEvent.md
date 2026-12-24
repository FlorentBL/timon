
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginApprovalEvent

> **PluginApprovalEvent** = `Readonly`\<\{ `approvalId`: `string`; `approvalKind`: `"step"` \| `"publish"`; `kind`: [`PluginApprovalEventKind`](PluginApprovalEventKind.md); `missionId`: `string` \| `null`; `origin`: `WriteOrigin`; `rootTaskId`: `string`; `status?`: `"approved"` \| `"changes_requested"`; `stepId`: `string`; `taskId`: `string`; \}\>

An approval was asked (by the daemon) or decided (by a person).
