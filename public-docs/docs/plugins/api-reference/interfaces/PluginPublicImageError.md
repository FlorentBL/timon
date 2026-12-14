
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: PluginPublicImageError

What `ctx.fetchPublicImage` rejects with. The class lives in the daemon, so
a plugin tells it by `name`, then reads `code`.

## Extends

- `Error`

## Properties

### code

> `readonly` **code**: [`PluginPublicImageErrorCode`](../type-aliases/PluginPublicImageErrorCode.md)

***

### name

> `readonly` **name**: `"PluginPublicImageError"`

#### Overrides

`Error.name`

***

### status?

> `readonly` `optional` **status?**: `number`

HTTP status of the answer, for `unavailable` when the host answered.
