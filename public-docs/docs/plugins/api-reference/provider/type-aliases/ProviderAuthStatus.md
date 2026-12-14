
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderAuthStatus

> **ProviderAuthStatus** = `object`

## Properties

### detail

> `readonly` **detail**: `string`

One sentence for the screen: what was found, or what is missing.

***

### ok

> `readonly` **ok**: `boolean`

***

### path?

> `readonly` `optional` **path?**: `string`

Where the credentials were looked for, when the provider can say (`timon doctor` prints it).

***

### signInCommand

> `readonly` **signInCommand**: `string` \| `null`

The command that signs in, when there is one (`agent login`).

***

### source?

> `readonly` `optional` **source?**: `"file"` \| `"environment"` \| `null`

Where they were found: a file, or the environment the mission would get.
