
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: DiscoveredModel

> **DiscoveredModel** = `object`

A model a dialect's own probe found, with what the agent said about it. The
 levels are the ones THIS model accepts — an agent declares them per model, so
 the slider of the agent editor can follow the model chosen.

## Properties

### contextWindow?

> `optional` **contextWindow?**: `number`

Context window in tokens, when the probe reports one (API 27). A positive integer fills a model the profile gives no window; the profile's figure and the one the user typed both win over it, and anything else is dropped.

***

### slug

> **slug**: `string`

***

### supportedReasoningLevels?

> `optional` **supportedReasoningLevels?**: `string`[]
