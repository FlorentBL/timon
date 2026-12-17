
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountActionOptions

> **PluginAccountActionOptions** = `object`

Options of an action that starts or says something. `idempotencyKey` is
required: 8 to 128 printable characters, unique per link and per call the
plugin means to make once. Within 24 hours, a call that reuses a key has no
effect and is refused with `duplicate`; the error carries the first call's
result in `result` when the input was the same (a replay), and none when it
differed (a key reused by mistake).

## Properties

### idempotencyKey

> **idempotencyKey**: `string`
