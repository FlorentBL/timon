
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginQuestionAnswerValue

> **PluginQuestionAnswerValue** = `string` \| readonly `string`[] \| `Readonly`\<\{ `choice?`: `string`; `choices?`: readonly `string`[]; `text`: `string`; \}\>

The answer to one question: a label (or any text), the labels of a
multi-select, or the pick and the free text typed beside it — `{ text }`
alone when nothing is ticked, `choices` on a multi-select.
