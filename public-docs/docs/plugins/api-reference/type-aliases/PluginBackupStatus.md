
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBackupStatus

> **PluginBackupStatus** = `object`

## Properties

### archives

> **archives**: [`PluginBackupArchive`](PluginBackupArchive.md)[]

Newest first.

***

### cron

> **cron**: `string`

Cron expression of the backup routine.

***

### dir

> **dir**: `string`

Folder of the archives, on the machine.

***

### enabled

> **enabled**: `boolean`

***

### keep

> **keep**: `number`

How many archives are kept (setting `TIMON_BACKUP_KEEP`).

***

### lastRunAt

> **lastRunAt**: `number` \| `null`

***

### maxAgeDays

> **maxAgeDays**: `number`

Archives older than this many days are dropped; 0 = no age limit.

***

### nextRunAt

> **nextRunAt**: `number` \| `null`
