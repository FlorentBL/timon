
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPipelineStepDefinition

> **PluginPipelineStepDefinition** = `object`

One step of a Kanban pipeline. A kind `<plugin-id>:<kind>` is a plugin's job step; `human` is a part step a person runs.

## Properties

### agent?

> `optional` **agent?**: `string`

A named agent that runs a part step instead of the role's agent; the pipeline is then only available in that agent's project.

***

### agentType?

> `optional` **agentType?**: `string`

The agent type (an agent role id) one of whose agents in the task's project runs a part step, instead of a role or a named agent.

***

### assignee?

> `optional` **assignee?**: `"owner"` \| \{ `user`: `string`; \}

A person's step only: who it waits for, the chain's owner by default. A plugin leaves it to the owner; a named account is a person's choice.

***

### capabilities?

> `optional` **capabilities?**: (`"none"` \| `"writes_worktree"` \| `"merges_branch"` \| `"opens_pr"`)[]

What a step made from a template does to the chain's Git work, set by the store from the template; absent on a step written inline.

***

### config?

> `optional` **config?**: `Record`\<`string`, [`PluginPipelineConfigValue`](PluginPipelineConfigValue.md)\>

A plugin step's settings, checked against its kind's `configFields`.

***

### createdBy?

> `optional` **createdBy?**: `"daemon"` \| `"pilot"`

***

### deadlineHours?

> `optional` **deadlineHours?**: `number`

A person's step only: hours before it takes its `timeout` transition (1 to 2160). Absent: it never expires.

***

### id

> **id**: `string`

***

### instructions?

> `optional` **instructions?**: `string`

***

### kind

> **kind**: `"code"` \| `"review"` \| `"merge"` \| `"doc"` \| `"chore"` \| `"open_pr"` \| `"wait_checks"` \| `"wait_remote_review"` \| `"wait_remote_merge"` \| `"human"` \| `` `${string}:${string}` ``

`chore`: a step run by an agent type that touches no repository; a step that names its agent type takes the kind its `repository` gives, and may leave it out on write.

***

### maxIterations?

> `optional` **maxIterations?**: `number`

The step's own rounds (1 to 10, 3 by default): the chain stops the `maxIterations`-th time this step sends the work back to an earlier one, whatever other steps sent back.

***

### maxVisits?

> `optional` **maxVisits?**: `number`

How many times one chain may run this part step, however it reaches it (1 to 10); absent reads as 10.

***

### on?

> `optional` **on?**: `object`

Any event may lead to any part step, an earlier one included (a loop).

#### fail?

> `optional` **fail?**: `string`

#### pass?

> `optional` **pass?**: `string`

#### timeout?

> `optional` **timeout?**: `string`

***

### onFail?

> `optional` **onFail?**: `"ask"` \| `"repair"`

`wait_checks` and `wait_remote_review` only.

***

### output?

> `optional` **output?**: `Record`\<`string`, [`PluginPipelineOutputField`](PluginPipelineOutputField.md)\>

***

### passWhen?

> `optional` **passWhen?**: \{ `rule`: `"contract"`; \} \| \{ `field`: `string`; `passing`: `string`[]; `rule`: `"decision"`; \} \| \{ `rule`: `"approved_by_human"`; \}

A step run by an agent type: how it passes; stored beside the proof it compiles to.

***

### proof?

> `optional` **proof?**: [`PluginPipelineProof`](PluginPipelineProof.md)[]

***

### repository?

> `optional` **repository?**: `"none"` \| `"reads_worktree"` \| `"writes_worktree"` \| `"merges_branch"`

A step run by an agent type: what it does to the chain's Git work.

***

### role?

> `optional` **role?**: `string`

The project role whose agent runs the step; absent on a step the daemon runs.

***

### scope?

> `optional` **scope?**: `"part"` \| `"job"`

***

### template?

> `optional` **template?**: `string`

The step template a part step comes from (`<id>@<version>`, or a template id on write): its kind, runner, contract and proofs fill the step when it is saved.

***

### terminal?

> `optional` **terminal?**: `boolean`
