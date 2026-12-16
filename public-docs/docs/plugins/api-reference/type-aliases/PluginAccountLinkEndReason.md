
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkEndReason

> **PluginAccountLinkEndReason** = `"declined"` \| `"holder"` \| `"superadmin"` \| `"plugin"` \| `"replaced"` \| `"plugin_removed"` \| `"plugin_inactive"` \| `"account_inactive"` \| `"plugin_access_withdrawn"`

Why a link is `revoked` or `suspended`, for a clear message on the plugin's
side.

Revoked: `declined` (the holder refused the request), `holder` (the holder
revoked it), `superadmin` (an administrator revoked it), `plugin` (the plugin
revoked it, or replaced a request it had not seen answered), `replaced` (the
holder accepted a newer link for the same subject), `plugin_removed`.

Suspended: `plugin_inactive`, `account_inactive`, `plugin_access_withdrawn`.
