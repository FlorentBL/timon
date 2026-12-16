
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleConsent

> **PluginGoogleConsent** = `Readonly`\<\{ `account`: [`PluginGoogleAccount`](PluginGoogleAccount.md) \| `null`; `url`: `string` \| `null`; \}\>

`url`: the consent to open in a browser on the machine that runs Timon
(Google only sends the browser back to `127.0.0.1`); `null` when the account
already grants this plugin every scope asked, in which case `account` says so.
Once the person consents, the account is granted to this plugin for the
scopes asked, and `google.account.changed` follows.
