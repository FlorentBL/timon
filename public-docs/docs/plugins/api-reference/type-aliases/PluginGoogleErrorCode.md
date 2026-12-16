
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleErrorCode

> **PluginGoogleErrorCode** = `"invalid"` \| `"unavailable"` \| `"not_connected"` \| `"reconnect_required"` \| `"scope_missing"` \| `"forbidden"` \| `"tool_not_allowed"` \| `"elicitation_unavailable"` \| `"upstream"`

Codes of the errors `ctx.google` throws (`err.code`):

- `invalid`: a malformed argument;
- `unavailable`: no Google client in this build, the vault off, or the connector module off;
- `not_connected`: unknown or disconnected account, or one this plugin was never granted;
- `reconnect_required`: Google no longer accepts Timon's access to the account;
- `scope_missing`: a scope the tool needs is declared but not granted
  (`details.missing`, `details.consentUrl` to fix it);
- `forbidden`: the scope is not in the manifest, or the caller may not use this account;
- `tool_not_allowed`: a tool Timon never serves, or one `v1self` does not serve;
- `elicitation_unavailable`: `v1` while nobody can confirm (a job or an
  unattended mission);
- `upstream`: Google failed or could not be reached (`details.status`), never its body.
