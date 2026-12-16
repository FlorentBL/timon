
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountActions

> **PluginAccountActions** = `object`

The actions of one link, from `ctx.accountLinks.actFor(linkId)`. Every call
checks the link again (not revoked, not expired, carrying the action), the
account (active, allowed to use this plugin, holding the right), and the
manifest permission the same action needs elsewhere: `questions:answer`,
`missions:control` (`send`, `kill`), `missions:spawn`, `kanban:write`.

Only the account's OWN rows are reached, whatever else it may read: a
mission it does not own answers `not_found`, like one that does not exist.
Errors of the action itself are those of the matching facade
(`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`).

## Properties

### kanban

> **kanban**: `object`

#### add()

> **add**(`input`): `Promise`\<[`PluginTask`](PluginTask.md)\>

##### Parameters

###### input

[`PluginLinkedTaskInput`](PluginLinkedTaskInput.md)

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

> **send**(`missionId`, `text`): `Promise`\<[`PluginMissionSendResult`](PluginMissionSendResult.md)\>

##### Parameters

###### missionId

`string`

###### text

`string`

##### Returns

`Promise`\<[`PluginMissionSendResult`](PluginMissionSendResult.md)\>

#### spawn()

> **spawn**(`input`): `Promise`\<`string`\>

##### Parameters

###### input

[`PluginLinkedMissionInput`](PluginLinkedMissionInput.md)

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
