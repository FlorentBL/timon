// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
export type { LaunchStrategy, LifecycleStrategy, LimitsStrategy, LinesCodec, McpStrategy, ModelsStrategy, NativeProviderDefinition, PermissionStrategy, ProcessDriverCodec, ProviderDefinition, ReasoningStrategy, ProcessProviderDefinition, ProviderTransportKind, RemoteDriverCodec, RemoteProviderDefinition, SessionStrategy, UsageStrategy, } from './definition.js';
export type { isRemoteDefinition, PROVIDER_TRANSPORTS } from './definition.js';
export type { openProcessSession, openRemoteSession, ProcessSessionArgs } from './engine.js';
export type { fromLegacy, LegacyLaunch } from './legacy.js';
export type { isLineSessionDriver, LINE_SESSION_DRIVER, LineSessionDriver, LineSessionOptions } from './lines-driver.js';
export type { createLineSplitter, DEFAULT_MAX_LINE_CHARS, LineSplitterOptions } from './line-splitter.js';
export type { dialectFromDefinition } from './native.js';
export type { definitionProblems } from './definition-check.js';
