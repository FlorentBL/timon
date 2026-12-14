
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RpcId

> **RpcId** = `string` \| `number`

JSON-RPC 2.0 as the Agent Client Protocol frames it over stdio: one message
per line. This is the codec only — encoding what the client sends, and
classifying what the agent sends. Correlating a reply to its request, timeouts
and the process's death belong to a transport, and the daemon owns the
process; a provider that speaks ACP through `ProviderDefinition` gets pipes
and uses these to read and write them.

`decodeRpcLine` is total: a banner, a half line, a batch array or a message
that fits no shape is `null`, never an exception.
