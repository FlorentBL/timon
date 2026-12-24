
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginInfo

> **PluginInfo** = `object`

## Properties

### author

> **author**: `string` \| `null`

***

### builtin

> **builtin**: `boolean`

Shipped with the product: can be disabled, never uninstalled.

***

### description

> **description**: `string` \| `null`

***

### id

> **id**: `string`

***

### kind

> **kind**: `string`[]

***

### label

> **label**: `string` \| `null`

***

### reason

> **reason**: `string` \| `null`

Why it is not running, when it is not: a [PluginSkipReason](PluginSkipReason.md) when `state` is `skipped`.

***

### route

> **route**: `string` \| `null`

***

### signed

> **signed**: `boolean` \| `null`

Third-party only: Ed25519 admission.

***

### source

> **source**: `"bundled"` \| `"third-party"`

***

### state

> **state**: `string`

What the daemon does with it right now.

***

### tier

> **tier**: `string` \| `null`

`core` modules cannot be switched off; `null` for a third-party plugin.

***

### version

> **version**: `string`

Empty for a bundled module.

***

### wanted

> **wanted**: `boolean` \| `"auto"` \| `null`

Bundled only: what the configuration asks for.
