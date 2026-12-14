
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpExtensionCards

> **AcpExtensionCards** = `object`

What a handler is lent: the cards, and the signal of the agent's wait.

## Properties

### signal

> `readonly` **signal**: `AbortSignal`

Aborted when the agent no longer waits for this request.

## Methods

### approvePlan()

> **approvePlan**(`plan`, `options?`): `Promise`\<[`AcpCardOutcome`](AcpCardOutcome.md)\<[`AcpPlanVerdict`](AcpPlanVerdict.md)\>\>

Puts a plan to the person: a card with the plan and two choices, approve or reject, plus a remark.

#### Parameters

##### plan

[`AcpPlanApproval`](AcpPlanApproval.md)

##### options?

###### id?

`string` \| `null`

#### Returns

`Promise`\<[`AcpCardOutcome`](AcpCardOutcome.md)\<[`AcpPlanVerdict`](AcpPlanVerdict.md)\>\>

***

### ask()

> **ask**(`questions`, `options?`): `Promise`\<[`AcpCardOutcome`](AcpCardOutcome.md)\<`Readonly`\<`Record`\<`string`, [`AcpCardAnswer`](AcpCardAnswer.md)\>\>\>\>

Opens a question card. `id` ties the card to the request (the agent's own call id, when it sends one).

#### Parameters

##### questions

readonly [`AcpCardQuestion`](AcpCardQuestion.md)[]

##### options?

###### id?

`string` \| `null`

#### Returns

`Promise`\<[`AcpCardOutcome`](AcpCardOutcome.md)\<`Readonly`\<`Record`\<`string`, [`AcpCardAnswer`](AcpCardAnswer.md)\>\>\>\>
