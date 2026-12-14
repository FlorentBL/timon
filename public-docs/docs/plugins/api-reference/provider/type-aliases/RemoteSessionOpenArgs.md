
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RemoteSessionOpenArgs

> **RemoteSessionOpenArgs** = `Omit`\<[`SessionOpenArgs`](SessionOpenArgs.md), `"io"` \| `"host"` \| `"mcpEnv"`\> & `object`

What `RemoteDialect.openSession` receives: the arguments of a process
session minus its pipes — there is no process — plus the credentials.

## Type Declaration

### env

> `readonly` **env**: `Readonly`\<`Record`\<`string`, `string`\>\>

The profile's environment, resolved for THIS launch exactly as a CLI
 would receive it at spawn (`RegisteredProfile.env`, run again at every
 launch so a rotated key is seen). It is how a remote driver finds its
 address and key. Never logged, never sent anywhere but where the driver
 authenticates. The mission's own Timon token is NOT in it: it must not
 leave the machine.

### host

> `readonly` **host**: [`RemoteSessionHost`](RemoteSessionHost.md)

### resume?

> `readonly` `optional` **resume?**: [`RemoteSessionResume`](RemoteSessionResume.md)

Present only when the daemon reattaches a mission after a restart. Absent
 = a new launch: `start()` opens (or, with `spawn.resumeSession`, reopens)
 the session as usual. A state the driver cannot use makes `start()`
 reject, with a message the user can read.
