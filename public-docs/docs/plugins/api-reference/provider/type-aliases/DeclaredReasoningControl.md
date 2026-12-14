
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: DeclaredReasoningControl

> **DeclaredReasoningControl** = \{ `max?`: `number`; `min?`: `number`; `type`: `"budget"`; \} \| \{ `type`: `"toggle"`; \} \| \{ `type`: `"none"`; \}

A control declared by hand on a model, for what levels cannot say: a budget,
a switch, or a model that does not think. Levels are declared with
`supportedReasoningLevels`, which the agent editor and every dialect already
read, so they are not repeated here.
