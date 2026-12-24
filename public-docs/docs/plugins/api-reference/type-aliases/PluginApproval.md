
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginApproval

> **PluginApproval** = `object`

An approval waiting on a chain: ids and the step only, never what the step handed over.

## Properties

### id

> **id**: `string`

***

### iteration

> **iteration**: `number`

***

### kind

> **kind**: `"step"` \| `"publish"`

`step`: a closed step's chain waits; `publish`: nothing of the job is pushed before the decision.

***

### missionId

> **missionId**: `string` \| `null`

The step's mission, `null` for a task closed outside one.

***

### project

> **project**: `string` \| `null`

***

### requestedAt

> **requestedAt**: `number`

***

### rootTaskId

> **rootTaskId**: `string`

***

### stepId

> **stepId**: `string`

***

### taskId

> **taskId**: `string`
