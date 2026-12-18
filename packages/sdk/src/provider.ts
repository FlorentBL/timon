/**
 * `@timon-ai/sdk/provider` — what a provider author writes an LLM provider
 * AGAINST: the contract's types and its constants. Nothing else.
 *
 * The BEHAVIOUR is not here. Codecs, the usage-limit detector, the session
 * drivers, the MCP serializers and the ACP client come from the daemon, through
 * `ctx.provider.runtime` (API 12): one copy, the daemon's, so a fix reaches every
 * installed plugin without its author publishing again. Your dialect is built from
 * `ctx.provider.runtime` (its `events`, `jsonLines`, `limits`…), usually by a factory
 * the plugin's `apply` calls (`createMyDialect(ctx.provider.runtime)`), so that your
 * tests can hand it the same object. The conformance bench, `@timon-ai/provider-testing`
 * (a separate test-only package), builds a stand-in `ctx` that carries a copy of the
 * daemon's runtime for tests run outside the daemon.
 *
 * Every module behind this entry point is a type, or a constant of the contract:
 * importing it at run time loads nothing but those constants. The functions and
 * classes it describes (`ProviderRuntime`) are declared only, so a value can only
 * come from `ctx.provider.runtime`. Nothing depends on identity: errors are
 * recognised by `code`, drivers by brand (`LINE_SESSION_DRIVER`), never by `instanceof`.
 *
 * Declare `apiVersion: 12` in the plugin manifest to use `ctx.provider`: from that
 * version the daemon also refuses, at registration, a dialect whose declarations
 * contradict each other (`runtime.check.dialectProblems` tells you the same thing
 * before you ship).
 * @packageDocumentation
 */

/* ── The contract: constants, and the types a dialect is written against ── */
export {
  APPROVAL_SCOPES,
  ASSISTANT_DELTA,
  BACKEND_CAPABILITIES,
  DEFAULT_BACKEND_CAPABILITIES,
  HOST_REQUEST,
  HOST_REQUEST_CANCELLED,
  HOST_REQUEST_COMPLETE,
  HOST_REQUEST_KINDS,
  NO_SESSION_CAPABILITIES,
  PERMISSION_MODELS,
  PROVIDER_RETRY,
  PROVIDER_RETRY_KINDS,
  RATE_LIMIT_REPORTINGS,
  REMOTE_RESUME_MAX_BYTES,
  SESSION_STORES,
} from './provider/types.js';
export type {
  AccountUsage, AnyDialect, ApprovalScope, AssistantDeltaPayload, Backend, BackendCapabilities, BackendCapability,
  BackendLaunchContext, BackendName, BackendProfile, BuildSpawnOpts, Dialect, DiscoveredModel, EnvResolver,
  ElicitationHostRequest, EnvValue, HostRequestAnswer, HostRequestCancelledPayload, HostRequestCompletePayload, HostRequestKind, HostRequestPayload, HostRequestValue, ImageAttachment, LocalEnvPolicy, NativeCompact, NativeCompactContext, NativeCompactResult, NormalizedEvent, OpenSpan, PermissionDecision, PermissionModel,
  PermissionRequest, PermissionWait, ProfileRuntime, ProviderConfig, ProviderRetryKind, ProviderRetryPayload, RateLimitReporting, RegisteredProfile, RemoteDialect,
  RemoteResumeState, RemoteSessionHost, RemoteSessionOpenArgs, RemoteSessionResume, RunNativeCompactOpts, SecretRef, SessionCapabilities,
  SessionAnswer, SessionAskOutcome, SessionAskRequest, SessionDriver, SessionEnd, SessionHost, SessionInfo, SessionOpenArgs,
  SessionQuestion, SessionQuestionOption, SessionStdio, SessionStore, SpanOp,
  SpanState, SpawnResult, TurnOutcome, UsageProbeOptions, UsageWindow,
} from './provider/types.js';
export type { ProviderAgentConfig } from './provider/provider-agent-config.js';
export type {
  ProviderPluginContext, ProviderServices, ProviderSettingValue,
} from './provider/provider-plugin-context.js';
export type {
  ProviderScratchDir, ScratchLinkMethod, ScratchWriteOptions,
} from './provider/scratch-dir.js';
export type { ProviderRuntime } from './provider/provider-runtime.js';
export type {
  ProviderEnvPlan, ProviderMcpOptions, ProviderMcpPlan, ProviderMcpRole, ProviderMcpServer, ProviderRedact, ProviderScratch,
  ProviderAccount, ProviderAccountContext, ProviderAccountOsCredential, ProviderAccountOsCredentialHold, ProviderAccountOsCredentialRemoval, ProviderBinary, ProviderGeneratedMedia, ProviderMedia, ProviderOsCredentials, ProviderProbeOptions, ProviderProbeResult,
  ProviderCredentialStore, ProviderConversation, ProviderConverseOptions, ProviderGit, ProviderServeOptions, ProviderServer,
} from './provider/provider-services.js';
export type { CatalogModel } from './provider/catalog-model.js';
export type {
  DeclaredReasoningControl, ModelReasoning, ReasoningControl,
} from './provider/reasoning-control.js';
export type { SpanKind, SpanStatus } from './provider/span-types.js';
export { SPAN_KINDS, SPAN_STATUSES } from './provider/span-types.js';

/* ── Transports: the shape of a provider ── */
export { PROVIDER_TRANSPORTS } from './provider/engine/definition.js';
export { LINE_SESSION_DRIVER } from './provider/engine/driver-brand.js';
export { DEFAULT_MAX_LINE_CHARS } from './provider/engine/line-splitter.js';
export type {
  LegacyLaunch, LifecycleStrategy, LimitsStrategy, LineSessionOptions, LineSplitterOptions, LinesCodec, McpStrategy,
  LaunchStrategy, ModelsStrategy, NativeProviderDefinition, PermissionStrategy, ProcessDriverCodec, ProcessProviderDefinition,
  ProcessSessionArgs, ProviderDefinition, ReasoningStrategy,
  ProviderTransportKind, RemoteDriverCodec, RemoteProviderDefinition, SessionStrategy, UsageStrategy,
} from './provider/engine/index.js';

/* ── Vocabulary: the types and constants of what a codec produces and the daemon reads ── */
export type {
  ProviderAuthStatus, ProviderBinaryDeclaration, ProviderBinaryIdentity, ProviderBrand, ProviderUnverified, UnverifiedSubject, ProviderDeclarations, ProviderDesktopBuild,
  ProviderAccountsDeclaration, ProviderHostSignInDeclaration, ProviderInstallPlan, ProviderLoginDriver, ProviderLoginIdentity, ProviderLoginPrompt,
  ProviderTokenDriver, ProviderNpmNative, NpmNativeTarget, ProviderModelCache, ProviderCachedModel,
  ProviderLoginRun, ProviderServiceNeed, InstallPlatform, PackageManagerName, TemplateContext,
} from './provider/provider-declarations.js';
export {
  BINARY_IDENTITY_MAX_PATTERN, INSTALL_PLATFORMS, MAX_BRAND_SVG_BYTES, NPM_NATIVE_TARGETS, PACKAGE_MANAGERS, SERVICE_NEEDS, UNVERIFIED_NOTE_MAX_CHARS,
  UNVERIFIED_SUBJECTS,
} from './provider/provider-declarations.js';
export { MODEL_TIERS } from './provider/catalog-model.js';
export type { ModelTier } from './provider/catalog-model.js';
export type { TokenUsage } from './provider/codecs/events.js';
export type { RpcId, RpcMessage } from './provider/codecs/acp-rpc.js';
export {
  RPC_INTERNAL_ERROR, RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND,
} from './provider/acp/wire.js';
export type { AcpMcpServer, AcpRecord, AcpUsage } from './provider/acp/wire.js';
export type { AcpAgentSpec, AcpProviderServices } from './provider/acp/provider.js';
export type { AcpSignIn } from './provider/acp/auth.js';
export type {
  AcpCardAnswer, AcpCardOption, AcpCardOutcome, AcpCardQuestion, AcpExtensionCards, AcpExtensionHandler, AcpPlanApproval, AcpPlanVerdict,
} from './provider/acp/extensions.js';
export type { RateLimitHit } from './provider/rate-limit.js';
export { USAGE_NOT_SIGNED_IN } from './provider/usage-error.js';
export type { McpLaunchHttp, McpLaunchServer, McpLaunchStdio } from './provider/mcp-serialize.js';
export type { RefreshedToken } from './provider/oauth-store.js';

/* ── Names Timon's MCP servers and tools go by, and what each permission model asks of a provider ── */
export {
  ASK_MCP_FORMS_ONLY_ENV, ASK_MCP_SERVER, ASK_TOOL_KANBAN_PLAN, ASK_TOOL_QUESTION, ASK_TOOL_REQUEST,
  CLAUDE_PERMISSION_PROMPT_TOOL,
} from './provider/ask-mcp.js';
export { PERMISSION_MODEL_OBLIGATIONS, PERMISSION_MODES } from './provider/permission-models.js';
export type { NestedSandboxDeclaration, PermissionMode } from './provider/permission-models.js';
