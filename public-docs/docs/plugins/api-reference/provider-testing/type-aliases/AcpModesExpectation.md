
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpModesExpectation

> **AcpModesExpectation** = `object`

What the agent announces in `session/new`, and where each permission mode must leave the session. Every mode
the provider offers must have an entry: the bench fails on one left out, so that a mode added to the provider,
or a provider that offers every mode by default, is a decision written down, not a gap.

## Properties

### announced

> `readonly` **announced**: readonly `string`[]

The ids the agent announces (`modes.availableModes`).

***

### offered?

> `readonly` `optional` **offered?**: readonly `PermissionMode`[]

The permission modes the provider offers: its definition's `permission.supportedModes`. Absent = every mode,
as a definition that declares none offers them all.

***

### opensIn

> `readonly` **opensIn**: `string`

The mode the agent opens a session in (`modes.currentModeId`).

***

### runsIn

> `readonly` **runsIn**: `Readonly`\<`Partial`\<`Record`\<`PermissionMode`, `string`\>\>\>

For each permission mode the provider offers, the agent mode the session runs in once open.
