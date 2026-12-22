
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: PluginAccountLinkError

The error a link refuses with. The class lives in the daemon, so a plugin
cannot `instanceof` it: it tells it by `name`, then reads `code`.

```ts
try {
  await ctx.accountLinks.actFor(linkId).missions.spawn(input, { idempotencyKey });
} catch (err) {
  const e = err as PluginAccountLinkError;
  if (e.name === 'PluginAccountLinkError' && e.code === 'duplicate' && 'result' in e) return e.result as string;
  throw err;
}
```

## Extends

- `Error`

## Properties

### code

> `readonly` **code**: [`PluginAccountLinkErrorCode`](../type-aliases/PluginAccountLinkErrorCode.md)

***

### name

> `readonly` **name**: `"PluginAccountLinkError"`

#### Overrides

`Error.name`

***

### result?

> `readonly` `optional` **result?**: `unknown`

`duplicate` only: what the first call with the same key and the same
input returned. Absent when that input differed, or the first call is
still running.
