// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
// The forms server was called `timon_permission`, with the tools `ask_user` and
// `ask_series_plan`: an agent asked to "open a Kanban permission request" was drawn to
// `ask_user` by the word "permission". The script's path and `FORM_CARD_TOOL` kept their old
// names on purpose (a config written before the rename, the events of past missions). The
// shim is a standalone script and cannot import this module: the names are written there a
// second time, and a daemon test holds the two together.
/**
 * Names of the forms MCP server and of its tools: every tool that opens a form
 * in the UI and blocks until the person answers.
 *
 * The identifier of a form CARD, `FORM_CARD_TOOL`, is not derived from a tool's
 * public name, and the public name `question` is never mapped onto it: a
 * backend's own tool can be called `question` (opencode has one), and its
 * permission request must stay an Allow/Deny card rather than be read as a
 * malformed form.
 */
/** The MCP server's name, as every dialect registers it. */
export const ASK_MCP_SERVER = 'timon_ask';
/** Its name before the rename. Still recognised wherever a server name is
 *  matched, never registered: the same tools twice would be a duplicate the
 *  model sees. */
export declare const LEGACY_ASK_MCP_SERVER = "timon_permission";
/** A one-off decision: questions with buttons. */
export const ASK_TOOL_QUESTION = 'question';
/** The Kanban planner: how a piece of work runs, and with which models. */
export const ASK_TOOL_KANBAN_PLAN = 'kanban_plan';
/** The Allow/Deny round trip. Called by the harness, never by the model. */
export const ASK_TOOL_REQUEST = 'request';
/** Former tool name → current one. The shim answers both, lists the current. */
export declare const LEGACY_ASK_TOOLS: Readonly<Record<string, string>>;
/** What a form card is called in the daemon, the database and the UI. */
export declare const FORM_CARD_TOOL = "ask_user";
/** Whether a permission request is a form card: something only a human answers,
 *  never an Allow/Deny a policy can settle on their behalf. */
export declare function isFormCardTool(toolName: string): boolean;
/**
 * Set to `1` in the server's environment by every dialect whose harness does
 * NOT call `request` itself: the tool then stays out of `tools/list`. A model
 * that reads "ask the UI for permission" next to the forms picks it to "open a
 * permission request", and no harness is there to give it a meaning.
 *
 * The default is the other way — `request` listed — because the script is read
 * from the install directory at every spawn: a daemon not restarted yet runs
 * the new script with the old environment, and claude's
 * `--permission-prompt-tool` must still find its tool.
 */
export const ASK_MCP_FORMS_ONLY_ENV = 'TIMON_ASK_FORMS_ONLY';
/** Whether `name` is the forms server, under its current or its former name. */
export declare function isAskMcpServer(name: string): boolean;
/** The permission-prompt tool, as `--permission-prompt-tool` wants it. */
export const CLAUDE_PERMISSION_PROMPT_TOOL: string = `mcp__${ASK_MCP_SERVER}__${ASK_TOOL_REQUEST}`;
/**
 * The form tools in claude's naming, current names first then the former ones.
 *
 * Both are pre-allowed: an agent configuration or a resumed session written
 * before the rename may still name the former ones, and a form is already a
 * question to the human — gating it would put an Allow/Deny card in front of
 * the form itself.
 */
export declare function claudeAskToolNames(): string[];
