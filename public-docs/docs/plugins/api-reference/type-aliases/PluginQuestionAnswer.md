
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginQuestionAnswer

> **PluginQuestionAnswer** = `Readonly`\<\{ `answers`: `Readonly`\<`Record`\<`string`, [`PluginQuestionAnswerValue`](PluginQuestionAnswerValue.md)\>\>; `note?`: `string`; \}\> \| `Readonly`\<\{ `plan`: `SeriesPlanAnswer`; \}\> \| `Readonly`\<\{ `cancel`: `true`; \}\>

What a plugin answers. `answers` is keyed by the text of each question.
