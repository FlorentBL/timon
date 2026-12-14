
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RegisteredProfile

> **RegisteredProfile** = `Omit`\<[`BackendProfile`](BackendProfile.md), `"envFrom"` \| `"requiredEnv"` \| `"env"`\> & `object`

What a plugin may describe. Neither `envFrom` nor `requiredEnv`, which would
read the daemon's environment; nor a vault reference, which would take an
entry out without going through the plugin's `secrets:read` permission.

`env` is either fixed NON-secret values, or a FUNCTION called at every
mission launch: that is where a plugin reads `ctx.secrets` or refreshes a
short-lived token. A value computed at registration would be frozen for the
plugin's whole life.

On a provider the release ships that runs a CLI no plugin may run (`claude`,
`codex`), a profile with no `cmd` launches only as a Responses profile
(API 28): the provider serves the OpenAI Responses API, `providerConfig`
declares the endpoint with `wireApi: 'responses'`, and `env` is a function
that returns exactly `{ [providerConfig.envKey]: token }`. The provider keeps
the launch line and the program; the profile stays third party for the rest
(no Timon token, no vault, no sign-in folder). Anything else is refused at
registration from API 28 on, and kept inactive with its reason before.

## Type Declaration

### env?

> `optional` **env?**: `Record`\<`string`, `string`\> \| [`EnvResolver`](EnvResolver.md)
