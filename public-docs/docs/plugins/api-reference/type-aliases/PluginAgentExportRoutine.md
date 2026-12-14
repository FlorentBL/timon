
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentExportRoutine

> **PluginAgentExportRoutine** = `object`

A routine of an agent, as `ctx.agents.export` reads it: a `schedule`
trigger whose first action is a task for this agent. Its prompt is the
routine's instruction; nothing else of the trigger (secret, filter, other
actions) is read.

## Properties

### cron

> **cron**: `string`

***

### enabled

> **enabled**: `boolean`

***

### name

> **name**: `string`

***

### prompt

> **prompt**: `string`

***

### tz

> **tz**: `string` \| `null`

IANA time zone of the schedule; `null` = the daemon's.
