
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginWebhookHandler

> **PluginWebhookHandler** = (`request`) => `unknown`

Resolving answers 200 — with `{status:'received'}`, or with the returned
value serialized as JSON (API 8; a Discord interaction or a Slack command
expects its reply in the response). Throwing (or exceeding the time limit)
answers 5xx and lets the sender retry the same delivery.

## Parameters

### request

[`PluginWebhookRequest`](PluginWebhookRequest.md)

## Returns

`unknown`
