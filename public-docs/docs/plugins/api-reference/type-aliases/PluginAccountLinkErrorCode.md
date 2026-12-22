
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkErrorCode

> **PluginAccountLinkErrorCode** = `"invalid"` \| `"forbidden"` \| `"link_not_found"` \| `"link_pending"` \| `"link_expired"` \| `"link_revoked"` \| `"link_suspended"` \| `"account_inactive"` \| `"action_not_granted"` \| `"account_right_missing"` \| `"quota_exceeded"` \| `"duplicate"`

Why a link refused. `invalid`: the input is not what the contract accepts
(an unknown field, such as `model`, included). `forbidden`: the caller may
not do this (see `request`), the plugin is not signed, or the operator has
not approved the plugin's spawns (`missions.spawn`, `kanban.add`).
`link_not_found`: no link of this plugin has this id; a link of another
plugin answers the same. `link_pending`: the holder has not accepted it.
`link_expired`, `link_revoked`: as named, final. `link_suspended`: the
plugin is inactive. `account_inactive`: the account cannot act here now
(disabled, suspended by the licence, or no longer allowed to use this
plugin): the link reads `suspended` meanwhile. `action_not_granted`: the
link does not carry this action, or not for this agent.
`account_right_missing`: the account itself lacks the right
(`missions:spawn`, `kanban:write`, writing to agents), or has no
subscription to run the agent on (a link never borrows someone else's).
`quota_exceeded`: too many requests wait for an answer, a ceiling of the
link is reached, or the plugin's own spawn quota is; nothing happened.
`duplicate`: the idempotency key was already used on this link (see
`PluginAccountActionOptions`); nothing happened.
