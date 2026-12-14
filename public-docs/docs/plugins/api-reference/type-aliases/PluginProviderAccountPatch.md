
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProviderAccountPatch

> **PluginProviderAccountPatch** = `object`

What the account provider may change on an account that is not a superadmin.
`password` is hashed by the core and closes the account's other sessions;
`status: 'disabled'` closes them all; `active` re-checks the licence.

## Properties

### name?

> `optional` **name?**: `string`

***

### password?

> `optional` **password?**: `string`

***

### status?

> `optional` **status?**: `"active"` \| `"disabled"`
