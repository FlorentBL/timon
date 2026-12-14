
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpCardQuestion

> **AcpCardQuestion** = `object`

One question of a card, with the ids the agent uses for it and its options.

## Properties

### header?

> `readonly` `optional` **header?**: `string`

***

### id

> `readonly` **id**: `string`

The agent's id of the question: the answer comes back under it.

***

### multiSelect?

> `readonly` `optional` **multiSelect?**: `boolean`

***

### options?

> `readonly` `optional` **options?**: readonly [`AcpCardOption`](AcpCardOption.md)[]

2 to 4, distinct ids and labels; absent or empty = free text.

***

### placeholder?

> `readonly` `optional` **placeholder?**: `string`

***

### question

> `readonly` **question**: `string`

The text shown (line breaks kept). Distinct texts within a card.
