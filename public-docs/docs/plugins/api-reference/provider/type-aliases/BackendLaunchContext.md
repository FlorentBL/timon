
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: BackendLaunchContext

> **BackendLaunchContext** = \{ `agentName`: `string`; `kind`: `"mission"`; `missionId`: `string`; `ownerUserId`: `string` \| `null`; `project`: `string` \| `null`; \} \| \{ `agentName`: `null`; `kind`: `"probe"`; `missionId`: `null`; `ownerUserId`: `null`; `project`: `null`; \}

For WHOM and for WHAT a backend's code is called: the plugin picks the right
connection from it (the gateway of the account that launched the mission).

  - `mission`: a mission is being launched. `ownerUserId` is the mission's
    owner as the daemon recorded it: an account id, `plugin:<id>` for a
    mission a plugin started, or null for one the daemon started itself (a
    Kanban task with no owner, a routine). Only an account id is accepted by
    `ctx.connections.forUser`;
  - `probe`: no mission behind this call — the registry's visibility check
    (every 15 s at most), a usage probe, a daemon one-shot (a summary). Never
    require a user here: answer what SOME mission could get, or the profile
    leaves the menus for everyone.

A fresh frozen object at every call. Never a credential, never the mission's
Timon token.
