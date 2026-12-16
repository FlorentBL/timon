
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginProjectMembershipSource

> **PluginProjectMembershipSource** = `object`

API 31 — the source of project memberships (`ctx.projectMembership`,
sensitive permission `projects:membership-source`, signed plugins only).

The core keeps the decision and the refusal at every door; the source only
answers "which projects does this account belong to, and in which role",
synchronously, from the plugin's own data, with groups already resolved (a
project named twice keeps the highest role). A source that throws gives no
membership. One source at a time, released when the plugin unloads.

The first `register` switches the install to members-only, for good: from
then on an account reaches a project only as its owner, a member, a holder of
`projects:access:all` or a superadmin, and a source that goes away reopens
nothing. A plugin that takes over an install where every account saw every
project gives the existing accounts their memberships BEFORE registering.

## Methods

### access()

> **access**(`userId`, `project`): [`PluginProjectAccess`](PluginProjectAccess.md)

How the core decides `userId`'s access to `project` now (a superadmin account reads `operator`).

#### Parameters

##### userId

`string`

##### project

`string`

#### Returns

[`PluginProjectAccess`](PluginProjectAccess.md)

***

### enforced()

> **enforced**(): `boolean`

Whether the install is members-only (a source registered once).

#### Returns

`boolean`

***

### register()

> **register**(`fn`): [`PluginProjectMembershipHandle`](PluginProjectMembershipHandle.md)

#### Parameters

##### fn

(`userId`) => readonly `Readonly`\<\{ `project`: `string`; `role`: [`PluginProjectRole`](PluginProjectRole.md); \}\>[]

#### Returns

[`PluginProjectMembershipHandle`](PluginProjectMembershipHandle.md)

***

### roles()

> **roles**(): `Readonly`\<`Record`\<[`PluginProjectRole`](PluginProjectRole.md), readonly [`PluginProjectAction`](PluginProjectAction.md)[]\>\>

What each role allows, read from the core: an editor shows it instead of copying it.

#### Returns

`Readonly`\<`Record`\<[`PluginProjectRole`](PluginProjectRole.md), readonly [`PluginProjectAction`](PluginProjectAction.md)[]\>\>
