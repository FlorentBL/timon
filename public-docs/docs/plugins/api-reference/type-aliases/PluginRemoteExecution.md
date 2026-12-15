
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginRemoteExecution

> **PluginRemoteExecution** = `object`

API 32 — the `remote-execution` capability of this machine, what a fleet
publishes so that the sender greys a machine out before sending it work.
`qualified`: a remote mission runs here inside the strict fence (a given
agent can still be refused, for `bypass`, `unix_sockets`, `host_sign_in` or
`home_folder`). `refused`: none runs here, `reason` says why. `unisolated`:
the operator accepted unisolated execution in the configuration file, and
remote missions run like local ones. `detail` is English.

## Properties

### detail

> **detail**: `string` \| `null`

***

### policy

> **policy**: `"isolated"` \| `"unisolated"`

`host.isolation.remoteExecution`, verbatim.

***

### reason

> **reason**: [`RemoteExecutionRefusal`](RemoteExecutionRefusal.md) \| `null`

***

### state

> **state**: `"qualified"` \| `"refused"` \| `"unisolated"`
