
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderConverseOptions

> **ProviderConverseOptions** = `object`

## Properties

### env?

> `readonly` `optional` **env?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Variables for the process, on top of the system whitelist. The daemon's own environment and the mission's token are never inherited.

***

### timeoutMs?

> `readonly` `optional` **timeoutMs?**: `number`

Default 20 000 ms, ceiling 600 000: short probes stay near the default, while protocol operations such as session compaction can request a longer budget. The daemon stops the process when the time is up.
