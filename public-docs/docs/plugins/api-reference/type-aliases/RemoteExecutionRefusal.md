
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteExecutionRefusal

> **RemoteExecutionRefusal** = `"windows"` \| `"off"` \| `"no_fence"` \| `"landlock_abi"` \| `"partial_fence"` \| `"bypass"` \| `"unix_sockets"` \| `"host_sign_in"` \| `"home_folder"`

API 32 — why this machine refuses missions another machine causes:
`windows` (no fence; refused whatever the configuration says), `off`
(isolation turned off), `no_fence` (no ready fence), `landlock_abi` (below
ABI 3, a mission can empty files it may only read), `partial_fence` (the
namespace fence of a kernel without Landlock, not qualified), `bypass` (the
agent runs unguarded), `unix_sockets` (a Unix socket exception applies),
`host_sign_in` (the operator's own sign-in of the AI tool), `home_folder`
(the agent works in the whole home). The last three only come from a launch.
