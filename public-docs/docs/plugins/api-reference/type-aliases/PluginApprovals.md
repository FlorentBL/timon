
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginApprovals

> **PluginApprovals** = `object`

`ctx.approvals` (`approvals:read`). Deciding stays a person's gesture: a
plugin's browser half may call the session routes of the app
(`/api/kanban/approvals/:id/approve|request-changes`) for the person signed
in; the host half has no `resolve`.

## Methods

### list()

> **list**(): `Promise`\<[`PluginApproval`](PluginApproval.md)[]\>

The pending approvals the caller sees: in a request, the chains of tasks
 that account sees; in a job, the chains this plugin owns or, with
 `kanban:read:project`, those of the projects the operator granted it.

#### Returns

`Promise`\<[`PluginApproval`](PluginApproval.md)[]\>
