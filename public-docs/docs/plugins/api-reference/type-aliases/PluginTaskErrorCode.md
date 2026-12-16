
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTaskErrorCode

> **PluginTaskErrorCode** = `"invalid"` \| `"not_found"` \| `"conflict"` \| `"forbidden"` \| `"remote_execution_refused"`

`code` of `PluginTaskError`:
 - `invalid`: the input;
 - `not_found`: no such task (or none the caller may see);
 - `conflict`: the ticket is already tied to another task, or the task cannot
   be deleted now (`reason` names why: `task_state`, `task_dependents`…);
 - `forbidden`: the task is visible but not writable by this caller, an
   override was refused, or the account is anonymous. `reason:
   'spawn_policy'`: a task that runs, opened or re-queued by a job, a
   webhook delivery or an event handler, takes the approval and the quota
   of `missions.spawn` (`pluginPolicy.spawn`) — the operator is asked on an
   action card.
 - `remote_execution_refused` (API 33): a task an account link places for
   another machine, where this machine cannot fence remote work strictly.
