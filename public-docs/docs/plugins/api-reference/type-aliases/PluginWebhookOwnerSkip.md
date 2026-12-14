
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWebhookOwnerSkip

> **PluginWebhookOwnerSkip** = `"not_listening"` \| `"no_secret"` \| `"owner_unavailable"`

Why `ctx.webhooks.asOwner` ran nothing: the plugin does not listen on the
name yet (`on` first), no usable secret was ever set for it, or the account
that set it is gone or lost the plugin.
