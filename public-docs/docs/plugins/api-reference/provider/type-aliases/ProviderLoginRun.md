
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderLoginRun

> **ProviderLoginRun** = (`args`, `env`, `timeoutMs?`) => `Promise`\<\{ `code`: `number`; `stdout`: `string`; \}\>

Runs a command of the CLI to its end, with a deadline; never throws. The daemon's: the process gets the system environment plus `env`.

## Parameters

### args

readonly `string`[]

### env

`Readonly`\<`Record`\<`string`, `string`\>\>

### timeoutMs?

`number`

## Returns

`Promise`\<\{ `code`: `number`; `stdout`: `string`; \}\>
