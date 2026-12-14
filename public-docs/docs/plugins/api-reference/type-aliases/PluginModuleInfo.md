
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginModuleInfo

> **PluginModuleInfo** = `object`

## Properties

### active

> **active**: `boolean`

What the daemon does right now, licence and host capabilities included.

***

### id

> **id**: `string`

***

### missing

> **missing**: `string`[]

Host capabilities it needs and the machine lacks.

***

### reason

> **reason**: `string` \| `null`

Why it is not active, when it is not.

***

### tier

> **tier**: `string`

`core` modules cannot be switched off.

***

### wanted

> **wanted**: `boolean` \| `"auto"`

What the configuration asks for.
