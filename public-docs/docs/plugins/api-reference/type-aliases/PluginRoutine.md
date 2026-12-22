
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginRoutine

> **PluginRoutine** = `object`

A routine as a plugin sees it.

## Properties

### agent

> **agent**: `string`

***

### createdAt

> **createdAt**: `number`

***

### cron

> **cron**: `string`

Cron expression, in the daemon's time zone.

***

### enabled

> **enabled**: `boolean`

***

### id

> **id**: `string`

***

### lastRunAt

> **lastRunAt**: `number` \| `null`

***

### mine

> **mine**: `boolean`

Created by THIS plugin: `update` and `delete` accept it.

***

### name

> **name**: `string`

***

### nextRunAt

> **nextRunAt**: `number` \| `null`

***

### project

> **project**: `string` \| `null`

***

### prompt

> **prompt**: `string`

***

### strictAgent

> **strictAgent**: `boolean`

Its tasks run on `agent` or not at all, never handed to the holder of their role.

***

### taskType

> **taskType**: `TaskType`
