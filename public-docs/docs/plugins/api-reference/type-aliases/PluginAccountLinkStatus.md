
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkStatus

> **PluginAccountLinkStatus** = `"active"` \| `"expired"` \| `"revoked"` \| `"suspended"`

`active` acts; the others refuse with the matching code. `suspended` is an
active link whose account can no longer act here (disabled, deleted,
suspended by the licence, or no longer allowed to use this plugin): it acts
again once the account does, until it expires.
