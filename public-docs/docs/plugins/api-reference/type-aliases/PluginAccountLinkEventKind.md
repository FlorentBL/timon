
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkEventKind

> **PluginAccountLinkEventKind** = `"account_link_accepted"` \| `"account_link_declined"` \| `"account_link_revoked"` \| `"account_link_suspended"` \| `"account_link_resumed"`

The lifecycle of this plugin's links (`ctx.events.on`, `events:subscribe`
and `accounts:act-for`): accepted or declined by the holder, revoked, and
suspended or resumed when the plugin stops or starts being active. Only the
plugin that holds the link hears of it, so it need not poll.
