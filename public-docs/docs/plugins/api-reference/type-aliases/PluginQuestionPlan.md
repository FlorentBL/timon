
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginQuestionPlan

> **PluginQuestionPlan** = `Readonly`\<\{ `blocs?`: `Readonly`\<`Record`\<`string`, `Readonly`\<`SeriesPlanBlocProposal`\>\>\>; `title`: `string`; `volets`: `ReadonlyArray`\<`Readonly`\<\{ `description`: `string` \| `null`; `group`: `string` \| `null`; `title`: `string`; \}\>\>; \}\>

The Kanban planner an agent opens with `kanban_plan`. `group` is the part's
 group name when the agent proposed one (model settings per group), else `null`.
