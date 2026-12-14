
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: NestedSandboxDeclaration

> **NestedSandboxDeclaration** = `object`

A CLI whose own sandbox cannot run inside Timon's mission fence
(`PermissionStrategy.nestedSandbox`). Kernel sandboxes do not nest: bwrap
needs a mount namespace the fence's `no_new_privs` and Landlock domain
refuse (`bwrap: Failed to make / slave`), and Seatbelt refuses a second
profile (`sandbox_apply: Operation not permitted`). A fenced launch turns
the CLI's sandbox off as declared here, and the fence applies the level
that sandbox would have: under a read-only level, the mission's working
tree is read-only. An unfenced launch is left exactly as the provider built it.

## Properties

### level?

> `readonly` `optional` **level?**: `object`

The option of the launch that names the CLI's sandbox level (`--sandbox`,
as `--sandbox <level>` or `--sandbox=<level>`), the value that turns the
sandbox off, and the levels under which the CLI writes nothing.

#### flag

> `readonly` **flag**: `string`

#### off

> `readonly` **off**: `string`

#### readOnly?

> `readonly` `optional` **readOnly?**: readonly `string`[]

***

### offArgs?

> `readonly` `optional` **offArgs?**: readonly `string`[]

Arguments put in front of a fenced launch's own, that keep the CLI's sandbox off whatever its settings say.
