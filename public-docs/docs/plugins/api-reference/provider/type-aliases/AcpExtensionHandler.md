
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpExtensionHandler

> **AcpExtensionHandler** = (`params`, `cards`) => `Promise`\<`unknown`\>

Answers one request of the agent. `params` is what the agent sent, unchecked:
validate it. The value returned is the JSON-RPC `result`; a throw is answered
with a generic internal error (its message never reaches the agent). Return
promptly once `cards.signal` aborts: the agent is answered with an error a few
seconds later otherwise.

## Parameters

### params

`unknown`

### cards

[`AcpExtensionCards`](AcpExtensionCards.md)

## Returns

`Promise`\<`unknown`\>
