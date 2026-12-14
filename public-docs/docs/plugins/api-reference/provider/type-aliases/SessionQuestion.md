
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionQuestion

> **SessionQuestion** = `object`

One question of a card an agent asks outside a tool use (`SessionHost.ask`):
 the form the `question` tool opens, in protocol-neutral terms.

## Properties

### header?

> `readonly` `optional` **header?**: `string`

A very short label shown above the question.

***

### multiSelect?

> `readonly` `optional` **multiSelect?**: `boolean`

***

### options?

> `readonly` `optional` **options?**: readonly [`SessionQuestionOption`](SessionQuestionOption.md)[]

2 to 4 choices with distinct labels; absent or empty = a free-text
 question. Every question with choices also takes free text.

***

### placeholder?

> `readonly` `optional` **placeholder?**: `string`

Free-text question only: the hint in the empty field.

***

### question

> `readonly` **question**: `string`

The text shown, and the key of its answer: unique within the card. Line
 breaks are kept.
