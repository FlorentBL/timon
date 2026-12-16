
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkStatus

> **PluginAccountLinkStatus** = `"pending"` \| `"active"` \| `"suspended"` \| `"expired"` \| `"revoked"`

`pending`: asked, not answered yet; it acts on nothing and expires after
24 hours. `active` acts. `suspended`: an accepted link that cannot act now
because the plugin is inactive (disabled, or no longer covered by the
licence) or the account is (disabled, suspended by the licence, no longer
allowed to use this plugin); it acts again when the cause goes, until it
expires. `expired` and `revoked` are final; a declined request is `revoked`.
