
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPublicImageErrorCode

> **PluginPublicImageErrorCode** = `"invalid"` \| `"destination_refused"` \| `"not_an_image"` \| `"too_large"` \| `"timeout"` \| `"rate_limited"` \| `"disabled"` \| `"unavailable"`

`invalid` (the URL or an option is malformed), `destination_refused` (a
scheme other than http(s), credentials in the URL, a host that does not
resolve, a private, loopback, link-local or metadata address, at the first
request or after a redirect, or too many redirects), `not_an_image` (the
bytes are no recognised format, or an SVG the call did not ask for),
`too_large` (over `maxBytes`), `timeout` (over the operator's
`pluginPolicy.publicImages.timeoutMs`), `rate_limited` (over this plugin's
quota), `disabled` (the operator turned the capability off, for every
plugin or this one), `unavailable` (the host answered with an error status,
in `status`, or the connection failed).
