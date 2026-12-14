
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteSessionHost

> **RemoteSessionHost** = [`SessionHost`](SessionHost.md) & `object`

What the runner lends a REMOTE driver: the same host, plus the way to say
 the session is over when no `prompt` is there to reject.

## Type Declaration

### end()

> **end**(`outcome`): `void`

Once; later calls are ignored, as is a call after the runner stopped the
 session itself.

#### Parameters

##### outcome

[`SessionEnd`](SessionEnd.md)

#### Returns

`void`

### saveResume()

> **saveResume**(`state`): `void`

Keep what the driver needs to find its session again after the daemon
restarted (`RemoteSessionOpenArgs.resume`), or forget it with `null`.
Persisted at once, so call it right after `emit` for the event it follows
(a `lastSeq` saved before its event is emitted would skip it). Throws a
`TypeError` when the state is not a plain JSON object, weighs more than
`REMOTE_RESUME_MAX_BYTES` once serialized, or carries a credential of the
profile. Ignored once the session is over.

#### Parameters

##### state

[`RemoteResumeState`](RemoteResumeState.md) \| `null`

#### Returns

`void`
