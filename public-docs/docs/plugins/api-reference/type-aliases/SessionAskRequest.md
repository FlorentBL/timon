
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionAskRequest

> **SessionAskRequest** = `object`

A card of 1 to 4 questions.

## Properties

### id

> `readonly` **id**: `string` \| `null`

The agent's own id for the request, when it has one: it ties the card to
 it, so the same request never opens two cards.

***

### questions

> `readonly` **questions**: readonly [`SessionQuestion`](SessionQuestion.md)[]
