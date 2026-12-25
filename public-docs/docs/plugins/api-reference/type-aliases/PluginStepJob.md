
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStepJob

> **PluginStepJob** = `object`

The job a plugin step runs for: ids and titles only.

## Properties

### id

> **id**: `string`

Stable id of the job: its group, or its single code root.

***

### outputs

> **outputs**: `Record`\<`string`, `Record`\<`string`, `unknown`\>\>

What the earlier plugin steps of this job handed over, by step id.

***

### parts

> **parts**: `object`[]

The job's code roots, oldest first.

#### taskId

> **taskId**: `string`

#### title

> **title**: `string`

***

### pipeline

> **pipeline**: `object`

#### id

> **id**: `string`

#### version

> **version**: `number`

***

### project

> **project**: `string` \| `null`
