
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpSignIn

> **AcpSignIn** = `object`

What an agent's provider writes for a sign-in (`AcpAgentSpec.signIn`): the
command its own CLI offers, by the method ids it announces, and one for when
none of them is known.

## Properties

### byMethod?

> `readonly` `optional` **byMethod?**: `Readonly`\<`Record`\<`string`, `string`\>\>

By `authMethods[].id`, the most precise reading.

***

### fallback

> `readonly` **fallback**: `string`

When none of the announced ids is known.

***

### socketsDenied?

> `readonly` `optional` **socketsDenied?**: `string`

Said instead of the other two when the launch ran inside a fence that refuses Unix sockets
(`BuildSpawnOpts.unixSocketsDenied`): a sign-in the agent keeps behind one (a keychain over
D-Bus) is then out of its reach, and signing in again would not help. Absent = the same words.
