// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
// Every module reached here is free of the database, the host adapter, the settings and
// the licence (a daemon test pins it), because the conformance bench imports it directly
// and runs without a daemon.
/**
 * The behaviour a provider is written with, handed to a plugin by the daemon as
 * `ctx.provider.runtime`: the daemon's own copy, so a fix to a codec, to the
 * usage-limit detector or to a session driver reaches every installed plugin at
 * once. `@timon-ai/sdk/provider` keeps what has no behaviour — types and the
 * contract's constants — and the test-only package `@timon-ai/provider-testing`
 * builds a stand-in `ctx` that holds a copy of this object for tests run outside
 * the daemon.
 *
 *  - Identity never decides. A plugin may hold a different copy of a class (the
 *    bench's), so errors are recognised by `code` and drivers by brand.
 *  - Redaction is not here: it needs the secrets only the daemon knows
 *    (`ctx.provider.redact`).
 *  - Every namespace is frozen, so a plugin cannot replace a function other
 *    plugins call. This is hygiene, not containment: a plugin runs in the
 *    daemon's process.
 */
import type { definitionProblems, dialectFromDefinition, fromLegacy, LineSessionDriver, openProcessSession, openRemoteSession, createLineSplitter } from './engine/index.js';
import type { mcpScriptPaths } from './mcp-paths.js';
import type { declarationProblems, expandDirectory } from './provider-declarations.js';
import type { streamJsonSpans } from './stream-json-spans.js';
import type { dialectProblems } from './dialect-check.js';
import type { encodeJsonLine, parseJsonLine, parseJsonObjectLine } from './codecs/json-lines.js';
import type { partialTextDelta, streamJsonUser } from './codecs/stream-json.js';
import type { assistantDeltaEvent, assistantTextEvent, assistantThinkingEvent, extractInitSessionId, providerRetryEvent, providerRetryKind, resultErrorEvent, resultSuccessEvent, systemInitEvent, toolResultEvent, toolUseEvent } from './codecs/events.js';
import type { decodeRpcLine, encodeRpcError, encodeRpcNotification, encodeRpcRequest, encodeRpcResult } from './codecs/acp-rpc.js';
import type { acpInitEvent, extractAcpSessionId, AcpEventMapper } from './acp/events.js';
import type { AcpTransport, AcpTransportError, AcpRpcError } from './acp/transport.js';
import type { AcpSessionDriver } from './acp/driver.js';
import type { signInAdvice } from './acp/auth.js';
import type { acpTransportOver } from './acp/conversation-transport.js';
import type { discoverAcpModels, forgetAcpModels } from './acp/models.js';
import type { defineProvider as defineAcpProvider } from './acp/provider.js';
import type { bestRateLimit, isExhaustedText, isOverloadedEvent, isOverloadedText, isRateLimitText, rateLimitFromEvent } from './rate-limit.js';
import type { accountUsage, accountUsageProblems, percentOf, usageWindow } from './account-usage.js';
import type { isUsageNotSignedInError, UsageNotSignedInError } from './usage-error.js';
import type { credentialValues, parseResumeState, serializeResumeState } from './remote-session.js';
import type { mcpEnvPairs, serializeAcpMcpServers, serializeCodexMcpToml, serializeGrokMcpToml, serializeMcpJson } from './mcp-serialize.js';
import type { claudeAskToolNames } from './ask-mcp.js';
import type { sandboxLevelForPermissionMode } from './permission-models.js';
import type { modelIdsFromList, modelIdsFromSessionNew, normalizeDiscoveredModels } from './model-ids.js';
import type { exchangeRefreshToken, expiryMs, hhmm, isExpired, serializeRefresh, writeStoreAtomically } from './oauth-store.js';
export declare const providerRuntime: Readonly<{
    /** The normalised event vocabulary: what the daemon's readers expect. */
    events: Readonly<{
        systemInitEvent: typeof systemInitEvent;
        assistantTextEvent: typeof assistantTextEvent;
        assistantThinkingEvent: typeof assistantThinkingEvent;
        toolUseEvent: typeof toolUseEvent;
        toolResultEvent: typeof toolResultEvent;
        resultSuccessEvent: typeof resultSuccessEvent;
        resultErrorEvent: typeof resultErrorEvent;
        assistantDeltaEvent: typeof assistantDeltaEvent;
        extractInitSessionId: typeof extractInitSessionId;
        providerRetryEvent: typeof providerRetryEvent;
        providerRetryKind: typeof providerRetryKind;
    }>;
    /** One JSON object per line. */
    jsonLines: Readonly<{
        encodeJsonLine: typeof encodeJsonLine;
        parseJsonLine: typeof parseJsonLine;
        parseJsonObjectLine: typeof parseJsonObjectLine;
    }>;
    /** The stream-json dialect claude, grok and their kin speak. */
    streamJson: Readonly<{
        partialTextDelta: typeof partialTextDelta;
        streamJsonUser: typeof streamJsonUser;
    }>;
    /** Declaring Timon's MCP servers to a CLI, in the text format each one reads. */
    mcp: Readonly<{
        serializeMcpJson: typeof serializeMcpJson;
        serializeCodexMcpToml: typeof serializeCodexMcpToml;
        serializeGrokMcpToml: typeof serializeGrokMcpToml;
        serializeAcpMcpServers: typeof serializeAcpMcpServers;
        mcpEnvPairs: typeof mcpEnvPairs;
        claudeAskToolNames: typeof claudeAskToolNames;
        CODEX_MCP_APPROVAL_TOML: string;
        scriptPaths: typeof mcpScriptPaths;
    }>;
    /** The usage-limit detector. The daemon applies it to every provider's stream; a plugin may ask the same question. */
    limits: Readonly<{
        rateLimitFromEvent: typeof rateLimitFromEvent;
        bestRateLimit: typeof bestRateLimit;
        isRateLimitText: typeof isRateLimitText;
        isExhaustedText: typeof isExhaustedText;
        isOverloadedText: typeof isOverloadedText;
        isOverloadedEvent: typeof isOverloadedEvent;
    }>;
    /** Account gauges, and the error that says "not signed in" (recognised by `code`, never `instanceof`). */
    usage: Readonly<{
        accountUsage: typeof accountUsage;
        accountUsageProblems: typeof accountUsageProblems;
        percentOf: typeof percentOf;
        usageWindow: typeof usageWindow;
        UsageNotSignedInError: typeof UsageNotSignedInError;
        isUsageNotSignedInError: typeof isUsageNotSignedInError;
        USAGE_NOT_SIGNED_IN: "not_signed_in";
    }>;
    /** Remote sessions: what a driver may keep for a restart, and how to read it back. */
    resume: Readonly<{
        credentialValues: typeof credentialValues;
        serializeResumeState: typeof serializeResumeState;
        parseResumeState: typeof parseResumeState;
    }>;
    permissions: Readonly<{
        sandboxLevelForPermissionMode: typeof sandboxLevelForPermissionMode;
    }>;
    /** Reading the list of models an agent reports. */
    models: Readonly<{
        modelIdsFromList: typeof modelIdsFromList;
        modelIdsFromSessionNew: typeof modelIdsFromSessionNew;
        normalizeDiscoveredModels: typeof normalizeDiscoveredModels;
    }>;
    /** The OAuth refresh-token store: exchange, expiry arithmetic, atomic write. */
    oauth: Readonly<{
        EXPIRY_MARGIN_MS: number;
        exchangeRefreshToken: typeof exchangeRefreshToken;
        expiryMs: typeof expiryMs;
        hhmm: typeof hhmm;
        isExpired: typeof isExpired;
        serializeRefresh: typeof serializeRefresh;
        writeStoreAtomically: typeof writeStoreAtomically;
    }>;
    /** Driving a session over a process's pipes (the daemon owns the process). */
    engine: Readonly<{
        LineSessionDriver: typeof LineSessionDriver;
        openProcessSession: typeof openProcessSession;
        openRemoteSession: typeof openRemoteSession;
        fromLegacy: typeof fromLegacy;
        dialectFromDefinition: typeof dialectFromDefinition;
        createLineSplitter: typeof createLineSplitter;
    }>;
    /** Trace spans for the stream-json vocabulary: `declares.spans: 'stream-json'` means this. */
    spans: Readonly<{
        streamJsonSpans: typeof streamJsonSpans;
    }>;
    /** Reading what a provider declared (folder templates). */
    declarations: Readonly<{
        expandDirectory: typeof expandDirectory;
    }>;
    /** JSON-RPC as ACP frames it. */
    rpc: Readonly<{
        decodeRpcLine: typeof decodeRpcLine;
        encodeRpcRequest: typeof encodeRpcRequest;
        encodeRpcNotification: typeof encodeRpcNotification;
        encodeRpcResult: typeof encodeRpcResult;
        encodeRpcError: typeof encodeRpcError;
    }>;
    /** the Agent Client Protocol client, over pipes the daemon hands the plugin. */
    acp: Readonly<{
        AcpTransport: typeof AcpTransport;
        AcpTransportError: typeof AcpTransportError;
        AcpRpcError: typeof AcpRpcError;
        AcpSessionDriver: typeof AcpSessionDriver;
        AcpEventMapper: typeof AcpEventMapper;
        acpInitEvent: typeof acpInitEvent;
        extractAcpSessionId: typeof extractAcpSessionId;
        signInAdvice: typeof signInAdvice;
        RPC_AUTH_REQUIRED: number;
        /** The Agent Client Protocol over a conversation `binary.converse` opened: the daemon owns the process, the provider speaks the protocol. */
        transportOver: typeof acpTransportOver;
        /**
         * The models an ACP agent reports, asked of the agent itself (`session/new`) through a conversation the provider opens
         * (`open: () => ctx.provider.binary.converse(...)`); cached 12 h, because each probe leaves an empty session in the agent's history.
         */
        discoverModels: typeof discoverAcpModels;
        forgetModels: typeof forgetAcpModels;
        /** An ACP agent written as data: `defineProvider(ctx.provider, { id, args, binary })` is a registrable provider. */
        defineProvider: typeof defineAcpProvider;
    }>;
    /** The registration checks the daemon applies, to run before shipping. */
    check: Readonly<{
        dialectProblems: typeof dialectProblems;
        definitionProblems: typeof definitionProblems;
        declarationProblems: typeof declarationProblems;
    }>;
}>;
export type ProviderRuntime = typeof providerRuntime;
