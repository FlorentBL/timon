
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: CatalogModel

> **CatalogModel** = `object`

A model that can be offered to the user.

`contextWindow` is DELIBERATELY optional and must stay absent as long as
the value is not known from a reliable source: it depends on the model AND on the
subscription tier, and an invented figure would be worse than not
displaying anything. Consumers (context gauge) must degrade
cleanly when the field is missing, never substitute a default value.

## Properties

### addedAt?

> `optional` **addedAt?**: `number`

Local additions keep their first registration time (milliseconds).

***

### brand?

> `optional` **brand?**: `string`

Brand key of the MODEL, when it differs from the provider's — an
 aggregator serves kimi under its own banner. Declared here, it wins over the
 slug-based guess the UI makes otherwise.

***

### contextWindow?

> `optional` **contextWindow?**: `number`

Context window size in tokens, if known from a reliable source.

***

### contextWindowDeclared?

> `optional` **contextWindowDeclared?**: `boolean`

The user typed `contextWindow` by hand (the provider's page in Settings › AI models › Providers, or the file
 of a provider they added). The context gauge then trusts it over the
 window the runtime reports: the hand-typed figure exists precisely
 because the reported one can be wrong.

***

### hidden?

> `optional` **hidden?**: `boolean`

Hidden entries remain editable but never appear in the active catalogue.

***

### icon?

> `optional` **icon?**: `string`

Pictogram chosen by the user for this model: emoji, or URL served by
 our own upload route (never an arbitrary URL). Wins over
 `brand`.

***

### label

> **label**: `string`

Label in the backend's "model" dropdown.

***

### presetLabel?

> `optional` **presetLabel?**: `string`

Present = the model appears in the quick-preset grid of the
 dialogs (new mission / fork / compact). Absent = menu only.

***

### presetRank?

> `optional` **presetRank?**: `number`

Global sort rank of the presets (all backends together).

***

### reasoning?

> `optional` **reasoning?**: [`ModelReasoning`](ModelReasoning.md)

How this model's thinking is set (levels, budget, switch), and from which
 source: declared levels, the agent, or the embedded models.dev catalogue
 (custom providers only). OUTPUT of the catalogue, filled on every read and
 never stored: a profile declares levels with `supportedReasoningLevels`.
 Unlike that field, it shows no slider by itself — a catalogue entry says
 what the model can do, not what the endpoint honours.

***

### reasoningControl?

> `optional` **reasoningControl?**: [`DeclaredReasoningControl`](DeclaredReasoningControl.md)

A budget, a switch or "does not think", declared by hand where levels
 cannot say it (custom provider form). Ranked with declared levels, which
 win when both are written.

***

### reportedReasoningLevels?

> `optional` **reportedReasoningLevels?**: `string`[]

Effort levels the provider's own model listing reported for this model
 (Anthropic `capabilities.effort`), kept by the connection test of the
 custom provider form. A source of `reasoning` ranked below declared levels;
 it shows no slider by itself.

***

### slug

> **slug**: `string`

Value passed as is to the CLI's `--model` flag.

***

### supportedReasoningLevels?

> `optional` **supportedReasoningLevels?**: `string`[]

Reasoning levels supported by this model (e.g. ["low", "medium", "high", "xhigh"]).
 Absent = no reasoning choice for this model.

***

### tier?

> `optional` **tier?**: [`ModelTier`](ModelTier.md)

Where this model sits in its provider's range, for the automatic fallback.
 Absent = the default model of the profile is a flagship, any other is `mid`.
