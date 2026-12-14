
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderProbeResult

> **ProviderProbeResult** = `object`

## Properties

### code

> `readonly` **code**: `number`

***

### stderr

> `readonly` **stderr**: `string`

***

### stdout

> `readonly` **stdout**: `string`

Capped at 1 MiB each: what a probe prints is a few lines, and a runaway one must not fill the daemon's memory.

***

### timedOut

> `readonly` **timedOut**: `boolean`
