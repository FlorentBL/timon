
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountActions

> **PluginAccountActions** = `object`

The actions of one link, from `ctx.accountLinks.actFor(linkId)`. Every call
checks the link again (accepted, not revoked, expired or suspended, carrying
the action), the account (active, allowed to use this plugin, holding the
right), and the manifest permission the same action needs elsewhere:
`questions:answer`, `missions:control` (`send`, `kill`), `missions:spawn`,
`kanban:write`.

Only the account's OWN rows are reached, whatever else it may read: a
mission it does not own answers `not_found`, like one that does not exist.
Errors of the action itself are those of the matching facade
(`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`), among them
`remote_execution_refused` for the work of a `remote` link.

A mission or task started here belongs to the account, carries
`account_link: <linkId>` in its source, and stops (mission) or is held
(task) while the plugin is inactive, like the plugin's own work.

## Properties

### kanban

> **kanban**: `object`

#### add()

> **add**(`input`, `opts`): `Promise`\<[`PluginTask`](PluginTask.md)\>

##### Parameters

###### input

[`PluginLinkedTaskInput`](PluginLinkedTaskInput.md)

###### opts

[`PluginAccountActionOptions`](PluginAccountActionOptions.md)

##### Returns

`Promise`\<[`PluginTask`](PluginTask.md)\>

***

### missions

> **missions**: `object`

#### kill()

> **kill**(`missionId`): `Promise`\<\{ `outcome`: `"killed"` \| `"closed"`; \}\>

##### Parameters

###### missionId

`string`

##### Returns

`Promise`\<\{ `outcome`: `"killed"` \| `"closed"`; \}\>

#### send()

> **send**(`missionId`, `text`, `opts`): `Promise`\<[`PluginMissionSendResult`](PluginMissionSendResult.md)\>

##### Parameters

###### missionId

`string`

###### text

`string`

###### opts

[`PluginAccountActionOptions`](PluginAccountActionOptions.md)

##### Returns

`Promise`\<[`PluginMissionSendResult`](PluginMissionSendResult.md)\>

#### spawn()

> **spawn**(`input`, `opts`): `Promise`\<`string`\>

##### Parameters

###### input

[`PluginLinkedMissionInput`](PluginLinkedMissionInput.md)

###### opts

[`PluginAccountActionOptions`](PluginAccountActionOptions.md)

##### Returns

`Promise`\<`string`\>

***

### questions

> **questions**: `object`

#### resolve()

> **resolve**(`questionId`, `answer`): `Promise`\<`Readonly`\<\{ `id`: `string`; `status`: `"answered"` \| `"cancelled"`; \}\>\>

##### Parameters

###### questionId

`string`

###### answer

[`PluginQuestionAnswer`](PluginQuestionAnswer.md)

##### Returns

`Promise`\<`Readonly`\<\{ `id`: `string`; `status`: `"answered"` \| `"cancelled"`; \}\>\>
