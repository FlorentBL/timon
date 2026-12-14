
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: PluginPolicyError

What `ctx.host.exec`, `ctx.fetch`, `ctx.missions.spawn` and the provider
services reject with when the operator's plugin policy (`pluginPolicy`)
refuses the call — distinct from an undeclared permission. The class lives in
the daemon, so a plugin cannot `instanceof` it: it tells it by `name`, and
`rule` names what refused.

## Extends

- `Error`

## Properties

### name

> `readonly` **name**: `"PluginPolicyError"`

#### Overrides

`Error.name`

***

### pluginId

> `readonly` **pluginId**: `string`

***

### rule

> `readonly` **rule**: `string`
