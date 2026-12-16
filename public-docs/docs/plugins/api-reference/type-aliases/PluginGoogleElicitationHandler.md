
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleElicitationHandler

> **PluginGoogleElicitationHandler** = (`request`) => `void` \| `Promise`\<`void`\>

Told of a confirmation Google asks for. Its job is to SHOW it to the person
(through the plugin's browser half): what it returns is ignored, and an
accept only counts when the person's own session sends it, through
`answerElicitation` in one of this plugin's routes.

## Parameters

### request

[`PluginGoogleElicitation`](PluginGoogleElicitation.md)

## Returns

`void` \| `Promise`\<`void`\>
