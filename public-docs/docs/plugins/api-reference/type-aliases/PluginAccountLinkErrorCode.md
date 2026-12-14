
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkErrorCode

> **PluginAccountLinkErrorCode** = `"invalid"` \| `"forbidden"` \| `"link_not_found"` \| `"link_expired"` \| `"link_revoked"` \| `"account_inactive"` \| `"action_not_granted"` \| `"account_right_missing"`

Why a link refused. `invalid`: the input is not what the contract accepts
(an unknown field, such as `model`, included). `forbidden`: the caller may
not do this (see `confirm`), or the plugin is not signed. `link_not_found`:
no link of this plugin has this id. `link_expired`, `link_revoked`: as named.
`account_inactive`: the account cannot act here now. `action_not_granted`:
the link does not carry this action. `account_right_missing`: the account
itself lacks the right (`missions:spawn`, `kanban:write`).
