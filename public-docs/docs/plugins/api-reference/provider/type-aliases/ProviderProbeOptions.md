
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderProbeOptions

> **ProviderProbeOptions** = `object`

## Properties

### cwd?

> `readonly` `optional` **cwd?**: `string`

***

### env?

> `readonly` `optional` **env?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Variables for the process, on top of the system whitelist. The daemon's own environment and the mission's token are never inherited.

***

### timeoutMs?

> `readonly` `optional` **timeoutMs?**: `number`

Default 10 000 ms, ceiling 60 000: a probe is a question, not a job.
