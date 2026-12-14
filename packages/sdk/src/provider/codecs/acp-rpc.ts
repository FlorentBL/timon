// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * JSON-RPC 2.0 as the Agent Client Protocol frames it over stdio: one message
 * per line. This is the codec only — encoding what the client sends, and
 * classifying what the agent sends. Correlating a reply to its request, timeouts
 * and the process's death belong to a transport, and the daemon owns the
 * process; a provider that speaks ACP through `ProviderDefinition` gets pipes
 * and uses these to read and write them.
 *
 * `decodeRpcLine` is total: a banner, a half line, a batch array or a message
 * that fits no shape is `null`, never an exception.
 */
export type RpcId = string | number;
export type RpcMessage = 
/** The agent asks us something and waits for `encodeRpcResult` / `encodeRpcError`. */
{
    kind: 'request';
    id: RpcId;
    method: string;
    params: unknown;
}
/** The agent tells us something (`session/update`); no answer. */
 | {
    kind: 'notification';
    method: string;
    params: unknown;
}
/** The agent answers one of our requests. */
 | {
    kind: 'result';
    id: RpcId;
    result: unknown;
}
/** The agent refuses one of our requests. */
 | {
    kind: 'error';
    id: RpcId;
    code: number;
    message: string;
    data?: unknown;
};
export declare function decodeRpcLine(line: string): RpcMessage | null;
export declare function encodeRpcRequest(id: RpcId, method: string, params?: unknown): string;
/** A notification: no id, no answer expected. */
export declare function encodeRpcNotification(method: string, params?: unknown): string;
/** Answers a request the agent sent. */
export declare function encodeRpcResult(id: RpcId, result: unknown): string;
export declare function encodeRpcError(id: RpcId, code: number, message: string, data?: unknown): string;
