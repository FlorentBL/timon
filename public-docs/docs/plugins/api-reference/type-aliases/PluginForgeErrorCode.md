
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginForgeErrorCode

> **PluginForgeErrorCode** = `"invalid"` \| `"not_found"` \| `"not_configured"` \| `"unavailable"` \| `"forbidden"` \| `"busy"`

`invalid` (input), `not_found` (no such project, issue or pull request, or
one the caller may not reach), `not_configured` (the project does not open
pull requests on GitHub), `unavailable` (the forge did not answer: `gh`
missing, signed out, timed out), `forbidden` (a request without a signed-in
person behind it asked for a proposal), `busy` (too many forge calls of
this plugin at once).
