import { randomUUID } from 'node:crypto';
import { claudeThinking } from './thinking.js';
import { CLAUDE_TOKEN_ENV, claudeAccountEnv, withSignInEnv } from './token.js';
import { adoptSession, folderAt, needsOwnConfigDir } from './profile-config.js';
import { claudeLoginDriver } from './login.js';
import { claudeTokenDriver } from './setup-token.js';
import { claudeAccountKeychainService, settleAccountKeychain } from './account-keychain.js';
import { manifestBackend } from './manifest.js';

/**
 * A `readOnlyTools` launch offers NO built-in tool: no command, no write, no fetch, and no file read
 * either — a reader could copy a secret off the disk into what the mission writes (TODO #471). Only
 * the servers of `--mcp-config` stay: `--strict-mcp-config` drops the user's, the project's and the
 * account's own. `--tools=` keeps the empty value in one argument, which a Windows `.cmd` shim
 * would drop if it were a separate `""`.
 */
export const NO_TOOLS_ARGS = Object.freeze(['--tools=', '--strict-mcp-config']);

const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';

function minimalArgs(opts, scratch) {
    scratch.writeFile('system-prompt.md', opts.systemPrompt);
    scratch.writeFile('mcp-config.json', '{"mcpServers":{}}');
    scratch.writeFile('minimal-settings.json', JSON.stringify({
        disableClaudeAiConnectors: true,
        disableAllHooks: true,
        autoMemoryEnabled: false,
        forceLoginMethod: 'claudeai',
    }));
    // Not `plan`: Claude Code 2.1.340 answers a plan-mode turn with Sonnet whatever `--model` says, so a
    // Haiku sub-agent ran on Sonnet at about 29 times the cost. `dontAsk` refuses every tool nobody
    // allowed, and none is offered here anyway.
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        '--append-system-prompt-file', scratch.resolve('system-prompt.md'),
        '--setting-sources=', '--settings', scratch.resolve('minimal-settings.json'),
        // A schema is answered through the StructuredOutput tool, which costs turns of its own: with one
        // turn, Sonnet ended on error_max_turns 23 times in 24. No other tool is offered.
        '--no-session-persistence', '--disable-slash-commands', '--max-turns', opts.outputSchema ? '3' : '1', '--permission-mode', 'dontAsk',
        ...NO_TOOLS_ARGS, '--mcp-config', scratch.resolve('mcp-config.json'), '--model', opts.cfg.model];
    if (opts.outputSchema)
        args.push('--json-schema', JSON.stringify(opts.outputSchema));
    return args;
}

/**
 * The agent's extra folders (`opts.extraDirs`, checked by the daemon) as Claude reads them:
 * `--add-dir` for each, so its tools reach the folder without a card, and for a `read` one an
 * `Edit` rule refused on it (Claude's `Edit` rules cover every tool that edits a file), so
 * `acceptEdits` does not let the CLI write there. The fence is what really keeps a `read`
 * folder read-only, a shell command included. With no fence at all (Windows), a `read` folder
 * gets no `--add-dir`: an edit there stays a question for the permission classifier. A path
 * the comma- or space-separated `--disallowedTools` cannot carry gets no rule, only the fence.
 */
export function extraDirArgs(extraDirs, platform = process.platform) {
    const args = [];
    const denied = [];
    for (const dir of extraDirs ?? []) {
        if (dir.mode === 'read' && platform === 'win32')
            continue;
        args.push('--add-dir', dir.path);
        if (dir.mode === 'read' && dir.path.startsWith('/') && !/[\s,()]/.test(dir.path))
            denied.push(`Edit(/${dir.path.replace(/\/+$/, '')}/**)`);
    }
    return { args, denied };
}

/**
 * The product's deny list (`plan.commandPolicy`, `backends/command-policy.ts`) as Claude Code rules,
 * for every guarded mode: a deny rule wins over every allow, over the classifier and over the mode.
 * Without them nothing kept a claude mission from restarting the daemon it runs under once its mode
 * lets project work through (decisions of 05/12/2026). `bypassPermissions` gets none: whoever picks
 * Bypass takes its risk, every command included (decision of 06/12/2026). A `*` ending a command is
 * Claude's own wildcard, with the policy's meaning: any continuation.
 */
export function commandPolicyDenyRules(policy) {
    if (!policy)
        return [];
    return [
        ...policy.denyPrograms.flatMap((program) => [`Bash(${program})`, `Bash(${program} *)`]),
        ...policy.denyCommands.map((command) => `Bash(${command})`),
        ...policy.denyTimonCommands.flatMap((command) => [`Bash(timon ${command})`, `Bash(timon ${command} *)`]),
    ];
}

/**
 * The folders a mission in `auto` edits without asking Claude's classifier: its working directory,
 * its memory folder, its temporary folder and its `write` extra folders, as `Edit` rules (they cover every tool that edits
 * a file). The classifier would let most of these through anyway; a rule spares the round trip
 * and the odd card. The shell gets no such rule: Claude Code cannot bound a `Bash` rule to a folder,
 * and a bare `Bash` allow would skip the classifier for every command. A command it finds
 * doubtful reaches the daemon, which never approves it on its own: a person's card, or a refusal
 * on a mission nobody watches (decision of 05/12/2026). An absolute POSIX path
 * only (`//` is Claude's absolute root); a path a rule's parentheses cannot carry gets none.
 */
export function projectEditRules(opts, platform = process.platform) {
    if (platform === 'win32')
        return [];
    const dirs = [opts.cfg?.cwd, opts.memoryDir, opts.tmpDir, ...(opts.extraDirs ?? []).filter((d) => d.mode === 'write').map((d) => d.path)];
    const rules = [];
    for (const dir of dirs) {
        if (typeof dir !== 'string' || !dir.startsWith('/') || /[()]/.test(dir))
            continue;
        const rule = `Edit(/${dir.replace(/\/+$/, '')}/**)`;
        if (!rules.includes(rule))
            rules.push(rule);
    }
    return rules;
}

/**
 * Appended to every launch that has tools. In `auto`, Claude Code reminds the model on each turn,
 * right before it answers, to make small file changes with sed, heredocs or short scripts: most
 * edits then went through the shell, where Timon's permissions send each command to the classifier
 * (slow, and the odd card) while the edit tools are allowed in the project (`projectEditRules`). A
 * line in the preamble lost to that reminder: this one names it and contradicts it, from the file
 * the CLI appends to its own system prompt. Worded to hold in every mode, so a mode change mid-session
 * leaves nothing stale; a mission with no built-in tool gets none (nothing to edit with).
 */
export const FILE_EDIT_GUIDANCE = [
    '# Editing files in Timon',
    '',
    'Claude Code may remind you, in auto mode, to make small file changes with sed, heredocs or short scripts',
    'instead of the dedicated tools. In Timon, do not follow that reminder: create and change files only with',
    'Read, Edit, Write and MultiEdit (NotebookEdit for a notebook), never with `sed -i`, `cat > file`, a heredoc,',
    '`tee`, a Python or `node -e` script that writes a file, or any other shell command. Timon allows the edit tools',
    'inside your project without asking, while every shell command goes through a permission check: a shell edit',
    'is slower and may stop on a card. Use the shell to run things (tests, git, builds, the project\'s own scripts and',
    'generators) and to read (`cat`, `grep`, `ls`).',
].join('\n');

const RESUME_WARNING = 'The job may still be running. Its Timon token works until the mission ends; if the mission ended and was reopened since, its Timon calls get HTTP 401. Check its output and any changes before retrying.';

// The CLI can deliver a task notification to the model internally, before Timon sees its stream.
export const BACKGROUND_GUIDANCE = [
    '# Background jobs in Timon',
    '',
    'Prefer the foreground for Timon CLI and API calls. A background job keeps its access while the mission runs, and loses it (HTTP 401) once the mission ends, even if it is reopened later.',
    `A task marked unfinished_at_resume lost its connection to the session. ${RESUME_WARNING}`,
].join('\n');

/** A tool-free mission needs neither shell nor editing instructions. */
export function appendedSystemPrompt(opts) {
    const base = opts.systemPrompt ?? '';
    if (opts.readOnlyTools)
        return base;
    return [base.trimEnd(), FILE_EDIT_GUIDANCE, BACKGROUND_GUIDANCE].filter(Boolean).join('\n\n') + '\n';
}

/** The calls claude's `PreToolUse` hook checks: every tool that writes a file, and the shell. */
export const WRITE_GUARD_MATCHER = 'Edit|MultiEdit|Write|NotebookEdit|Bash|PowerShell';
/** A person may take their time on the card the hook waits for; past this claude would run the call. */
export const WRITE_GUARD_TIMEOUT_S = 86_400;
/** What the forms server's environment carries besides the runtime's own variables. */
const FORMS_IDENTITY_ENV = new Set(['TIMON_ORCH_URL', 'TIMON_MISSION_ID', 'TIMON_AGENT', 'TIMON_API_TOKEN', 'TIMON_ASK_FORMS_ONLY']);

function hookWord(word, platform) {
    // Both Windows shells read a double-quoted path; forward slashes spare the backslashes.
    if (platform === 'win32')
        return `"${word.replace(/\\/g, '/')}"`;
    return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * The settings that install the write guard (`bin/write-guard-hook.mjs`, TODO #1239): a
 * `PreToolUse` hook run before every write tool and shell command, in every guarded permission
 * mode, that asks the daemon whether the call writes into another project's folder. A launch in
 * `bypassPermissions` gets no hook (`buildArgs`): the daemon would only let the call through, after
 * an HTTP round trip on every command. It runs on the
 * Node the forms server runs on, from the script next to the forms server's. `null` when there is
 * no forms server (a launch without Timon's MCP) or when the runtime needs a variable a Windows
 * shell line cannot set (Electron's binary as Node): the hook would start the app, not the script.
 */
export function writeGuardSettings(servers, platform = process.platform) {
    const forms = (servers ?? []).find((s) => s.role === 'forms' && s.type === 'stdio');
    const script = forms?.args?.[0];
    if (!forms || typeof forms.command !== 'string' || typeof script !== 'string')
        return null;
    const runtimeEnv = Object.entries(forms.env ?? {}).filter(([key]) => !FORMS_IDENTITY_ENV.has(key));
    if (runtimeEnv.length > 0 && platform === 'win32')
        return null;
    const cut = Math.max(script.lastIndexOf('/'), platform === 'win32' ? script.lastIndexOf('\\') : -1);
    const hookScript = `${script.slice(0, cut + 1)}write-guard-hook.mjs`;
    const prefix = runtimeEnv.map(([key, value]) => `${key}=${hookWord(String(value), platform)} `).join('');
    const command = `${prefix}${hookWord(forms.command, platform)} ${hookWord(hookScript, platform)}`;
    return { hooks: { PreToolUse: [{ matcher: WRITE_GUARD_MATCHER, hooks: [{ type: 'command', command, timeout: WRITE_GUARD_TIMEOUT_S }] }] } };
}

/** Claude Code's switch for deferred tool loading (`ToolSearch`). */
export const TOOL_SEARCH_ENV = 'ENABLE_TOOL_SEARCH';

/** Whether `url` is Anthropic's own API, the one endpoint known to expand `tool_reference` blocks. */
function anthropicHost(url) {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'anthropic.com' || host.endsWith('.anthropic.com');
    }
    catch {
        return false;
    }
}

/** Whether a launch with environment `env` talks to another endpoint than Anthropic's own API. */
export function thirdPartyEndpoint(env, inherited = process.env) {
    const base = env?.ANTHROPIC_BASE_URL || inherited.ANTHROPIC_BASE_URL;
    return !!base && !anthropicHost(base);
}

/**
 * Tool search off on any endpoint that is not Anthropic's own. With it on, the CLI declares MCP
 * tools as deferred and sends their schema as a `tool_reference` block once `ToolSearch` selects
 * them: only Anthropic's API expands that block. A compatible endpoint (Z.ai, Kimi, a local
 * server, a proxy) leaves it as it is, so the model never sees the schema, never calls the tool,
 * and searches again in a loop. Off, every tool is declared in full from the first request. A
 * value the profile sets itself is kept.
 */
export function withToolSearchEnv(env, inherited = process.env) {
    if (!thirdPartyEndpoint(env, inherited))
        return env;
    if (env && typeof env[TOOL_SEARCH_ENV] === 'string')
        return env;
    return { ...(env ?? {}), [TOOL_SEARCH_ENV]: 'false' };
}

/**
 * The toolset Timon's `timon` server lists for a launch with environment `env` (after
 * `withToolSearchEnv`). With tool search off, every one of its ~160 tool schemas reaches the model
 * in full at each request, on endpoints that are mostly small-window models (GLM, Kimi, a local
 * server): the core set then, the rest opened on demand with `tool_get`. With tool search on, the
 * CLI already defers them and the core would only add a step. On these endpoints an opened tool is
 * callable from the next turn, not this one: `tool_get`'s answer says so.
 */
export function claudeToolset(env) {
    return env?.[TOOL_SEARCH_ENV] === 'false' ? 'core' : 'full';
}

/** What the core reads about this provider (C1, C2); why its values are what they are: `profile.js`. */
const CLAUDE = manifestBackend('claude');

/**
 * A chat rewind (docs/specs/rewind.md): resume the session at the last message the CLI wrote
 * before the cut. Only `assistant` and `user` rows the CLI emitted carry the transcript's
 * `uuid` (the `user` row Timon logs itself has none; `system` and `result` uuids are not in the
 * transcript). That message must belong to the session the cut was spoken in: one from an
 * older session lacks what came after it, so summary mode (a throw) is the honest answer.
 * Nothing the CLI wrote and nothing the user wrote left: a fresh session.
 */
export async function claudeRewind({ sessionId, events }) {
    for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i];
        if (ev.type !== 'assistant' && ev.type !== 'user')
            continue;
        let payload;
        try {
            payload = JSON.parse(ev.payload);
        }
        catch {
            continue;
        }
        if (typeof payload?.uuid !== 'string' || !payload.uuid)
            continue;
        if (payload.session_id !== sessionId)
            throw new Error('the last message before the cut belongs to another session');
        return { resume: sessionId, resumeAt: payload.uuid };
    }
    if (events.some((ev) => ev.type === 'user'))
        throw new Error('no message of the CLI before the cut');
    return { resume: null };
}

/**
 * A `control_request` the CLI sends its host and waits on (stream-json control protocol, read on
 * Claude Code 2.1.334). An MCP elicitation (`request.subtype` `elicitation`: a server asks the person
 * to confirm or fill something in, as Google's Workspace servers do before a sensitive action)
 * becomes a `host_request` the daemon routes to the person. Any other subtype becomes a
 * `host_request` of a kind the daemon does not know, which it declines at once: `unknown` remembers
 * its id so that answer goes back as an error response, and the CLI never waits on a request nobody
 * reads. `null` for a line that is not a request (no id).
 */
export function hostRequestEvent(obj, unknown) {
    const requestId = typeof obj.request_id === 'string' && obj.request_id ? obj.request_id : null;
    const request = obj.request !== null && typeof obj.request === 'object' ? obj.request : {};
    if (!requestId)
        return null;
    if (request.subtype === 'elicitation') {
        const mode = request.mode === 'url' ? 'url' : 'form';
        const schema = request.requested_schema;
        // A field of the wrong type is left out: the daemon then declines the request as unreadable.
        return { type: 'host_request', payload: {
            type: 'host_request', kind: 'elicitation', requestId,
            ...(typeof request.mcp_server_name === 'string' ? { serverName: request.mcp_server_name } : {}),
            ...(typeof request.message === 'string' ? { message: request.message } : {}),
            mode,
            requestedSchema: schema !== null && typeof schema === 'object' && !Array.isArray(schema) ? schema : null,
            ...(mode === 'url' && typeof request.url === 'string' ? { url: request.url } : {}),
            ...(mode === 'url' && typeof request.elicitation_id === 'string' && request.elicitation_id ? { elicitationId: request.elicitation_id } : {}),
        } };
    }
    unknown.add(requestId);
    const subtype = typeof request.subtype === 'string' ? request.subtype.slice(0, 40) : 'unknown';
    return { type: 'host_request', payload: { type: 'host_request', kind: `claude:${subtype}`, requestId } };
}

/**
 * A `control_cancel_request`: the CLI no longer waits on its request `request_id` (the MCP call
 * that raised the elicitation was aborted, or timed out on the CLI's side). It becomes a
 * `host_request_cancelled` event: the daemon closes the card and sends no answer. `null` without
 * an id.
 */
export function hostRequestCancelledEvent(obj) {
    const requestId = typeof obj.request_id === 'string' && obj.request_id ? obj.request_id : null;
    if (!requestId)
        return null;
    return { type: 'host_request_cancelled', payload: { type: 'host_request_cancelled', requestId } };
}

/**
 * The `system` message `elicitation_complete`: the external step of a `url` mode elicitation is
 * over (MCP `notifications/elicitation/complete`, which names the elicitation by its
 * `elicitation_id`, not by the request id). It becomes a `host_request_complete` event: the daemon
 * marks the card done and answers nothing. `null` without an id.
 */
export function hostRequestCompleteEvent(obj) {
    const elicitationId = typeof obj.elicitation_id === 'string' && obj.elicitation_id ? obj.elicitation_id : null;
    if (!elicitationId)
        return null;
    return { type: 'host_request_complete', payload: { type: 'host_request_complete', kind: 'elicitation', elicitationId } };
}

/**
 * The `control_response` that answers the CLI's request `requestId`: the user's answer for an
 * elicitation, an error for a request this provider does not handle (`unsupported`).
 */
export function controlResponseFrame(requestId, answer, unsupported = false) {
    const response = unsupported
        ? { subtype: 'error', request_id: requestId, error: 'Timon does not handle this control request' }
        : { subtype: 'success', request_id: requestId, response: {
            action: answer.action,
            ...(answer.action === 'accept' && answer.content ? { content: answer.content } : {}),
        } };
    return JSON.stringify({ type: 'control_response', response }) + '\n';
}

/** The persistent Claude stream-json protocol, entirely against ctx.provider. */
/** `options.platform` and `options.log`: what tests inject; the plugin passes its own log. */
export function createClaudeProvider(services, token, usage, options = {}) {
 const platform = options.platform ?? process.platform;
 const log = options.log;
 const runtime = services.runtime;
 const { streamJsonUser, partialTextDelta } = runtime.streamJson;
 const { extractInitSessionId, providerRetryEvent } = runtime.events;
 const { streamJsonSpans } = runtime.spans;
 const { getClaudeUsage, getClaudeAccountUsage, rememberAccountKeychain, claudeAuthStatus } = usage;
 const { claudeSpawnEnv, readClaudeToken } = token;
const CONTROL_TIMEOUT_MS = 10_000;
const pendingControl = new Map();
function settleControl(requestId, ok) {
    const p = pendingControl.get(requestId);
    if (!p)
        return false;
    pendingControl.delete(requestId);
    p.settle(ok);
    return true;
}
/** Ids of the CLI's control requests of a subtype Timon does not handle: answered with an error. */
const unsupportedRequests = new Set();
/** Must not throw, and writes nothing once stdin is closed: the daemon also answers a dying process. */
function answerHostRequest(io, requestId, answer) {
    const unsupported = unsupportedRequests.delete(requestId);
    const stdin = io?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable || stdin.writableEnded)
        return;
    try {
        stdin.write(controlResponseFrame(requestId, answer, unsupported), (err) => {
            if (err)
                log?.warn(`[provider-claude] the answer to control request ${requestId.slice(0, 8)} was not written: ${err.message}`);
        });
    }
    catch (err) {
        log?.warn(`[provider-claude] the answer to control request ${requestId.slice(0, 8)} was not written: ${err instanceof Error ? err.message : String(err)}`);
    }
}

/** `endpoint`: what the launch's environment says of its API (`toolset`, `thirdParty`), read by `buildSpawn`. */
async function buildArgs(opts, thinkingArgs, endpoint) {
 const toolset = endpoint.toolset;
 const cfg = opts.cfg;
 const scratch = await services.scratch.mission(opts);
 scratch.writeFile('system-prompt.md', appendedSystemPrompt(opts));
 const args = ['--input-format', 'stream-json', '--output-format', 'stream-json',
   '--append-system-prompt-file', scratch.resolve('system-prompt.md'), '--verbose', '--include-partial-messages'];
 if (cfg.model) args.push('--model', cfg.model);
 // Off by default: the CLI makes one more short request after each turn (checked on 2.1.337's `--help`).
 if (opts.promptSuggestions) args.push('--prompt-suggestions');
 args.push(...thinkingArgs);
 if (cfg.permission_mode) args.push('--permission-mode', cfg.permission_mode);
 const mode = cfg.permission_mode ?? 'auto';
 const unguarded = mode === 'bypassPermissions';
 const prompts = opts.timonMcp !== false && !unguarded;
 const plan = await services.mcp(opts, { permissionPrompt: prompts, ...(toolset === 'core' ? { toolset } : {}) });
 args.push('--allowedTools', [...new Set([...(cfg.allowed_tools ?? []), ...plan.preApprovedTools])].join(','));
 // MCP children inherit the mission token. It must never enter argv; user secrets live in a private file.
 const roles = ['user', 'forms', 'timon', 'grepai', 'browser', 'chrome', 'computer'];
 const servers = [...plan.servers].sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role)).map((server) => {
   if (server.role === 'user' || server.type !== 'stdio') return server;
   const env = { ...server.env };
   delete env.TIMON_API_TOKEN;
   delete env.TIMON_MISSION_ID;
   delete env.TIMON_AGENT;
   return { ...server, env };
 });
 const config = JSON.parse(runtime.mcp.serializeMcpJson(servers) ?? '{"mcpServers":{}}');
 if (config.mcpServers.grepai?.env && !Object.keys(config.mcpServers.grepai.env).length) delete config.mcpServers.grepai.env;
 const mcpJson = JSON.stringify(config);
 // An external server may carry sealed credentials. They are materialised only by the daemon's scratch writer.
 if (servers.some((s) => s.role === 'user')) {
   scratch.writeFile('mcp-config.json', mcpJson);
   args.push('--mcp-config', scratch.resolve('mcp-config.json'));
 } else args.push('--mcp-config', mcpJson);
 if (plan.permissionTool) args.push('--permission-prompt-tool', plan.permissionTool);
 // A write into another project's folder waits for a person (TODO #1239), in every guarded mode.
 // In `bypassPermissions` the hook is not installed: a change of mode relaunches the CLI
 // (`relaunchWithPermissionMode`), so a mission that leaves bypass gets it back. Inline where the
 // fence may add its own `--settings` (merged by the core), a file on Windows, where a `.cmd` shim
 // would mangle the quotes of a JSON argument and no fence runs.
 const guard = opts.readOnlyTools || unguarded ? null : writeGuardSettings(plan.servers, platform);
 // Rules with spaces, which the comma- or space-separated `--allowedTools` / `--disallowedTools`
 // could split: they travel in the settings. A mission with no built-in tool needs none.
 // Bypass blocks no command (decision of 06/12/2026): the product's list stays off its launch.
 const deny = opts.readOnlyTools || unguarded ? [] : commandPolicyDenyRules(plan.commandPolicy);
 const allow = !opts.readOnlyTools && mode === 'auto' ? projectEditRules(opts, platform) : [];
 const permissions = deny.length || allow.length
   ? { permissions: { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } }
   : {};
 // `--disallowedTools` hides the tools of an excluded claude.ai connector but not its server
 // instructions, which are sent in every request (#318). Claude Code's only switch is all-or-nothing
 // (`disableClaudeAiConnectors`, Claude Code 2.1.321), so it is set only when the agent excludes every connector,
 // or when the model is not Anthropic's (`endpoint.thirdParty`): the account's mail, files and chats are not
 // handed to another vendor's model, and their schemas, never deferred there, do not fill its window.
 const cutConnectors = plan.allAccountConnectorsExcluded || endpoint.thirdParty;
 const noUserContext = opts.userContext === false;
 const settings = {
   ...(guard ?? {}), ...permissions, ...(cutConnectors ? { disableClaudeAiConnectors: true } : {}),
   ...(noUserContext ? { autoMemoryEnabled: false } : {}),
 };
 // No user, project or local source: the CLI then loads no CLAUDE.md (the config folder's nor the
 // project's), no hook, skill or plugin and no settings file of its own. What `--settings` carries
 // (the write guard, the fence's own, a scoped launch's) is a flag source and still applies.
 // One argument, as in `minimalArgs`: a Windows `.cmd` shim would drop a separate `""`.
 if (noUserContext) args.push('--setting-sources=');
 if (Object.keys(settings).length && platform === 'win32') {
   scratch.writeFile('write-guard-settings.json', JSON.stringify(settings));
   args.push('--settings', scratch.resolve('write-guard-settings.json'));
 } else if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings));
 // ListAgents and SendMessage reach every Claude Code session of the machine, whatever the account
 // folder: an agent would see and write into sessions that are not Timon's, past its teams and permissions.
 // RemoteTrigger (cloud agents) and PushNotification (the account's phones) leave Timon the same way:
 // Timon has its own missions, routines and notifications.
 const disallowed = new Set([
   ...(cfg.disallowed_tools ?? []),
   'AskUserQuestion', 'Task', 'Agent', 'advisor',
   'ListAgents', 'SendMessage', 'RemoteTrigger', 'PushNotification',
   ...extraDirArgs(opts.extraDirs, platform).denied,
 ]);
 for (const name of plan.excludedServers ?? []) {
   const slug = name.replace(/[.\s]+/g, '_').replace(/[^A-Za-z0-9_-]/g, '');
   disallowed.add(`mcp__${slug}__*`);
 }
 // A mission that must run no shell and read or write no file: the built-in set is emptied, so a tool
 // a later CLI adds (or `PowerShell` on Windows) stays off too. MCP tools are not built-ins and stay.
 if (opts.readOnlyTools) args.push(...NO_TOOLS_ARGS);
 args.push('--disallowedTools', [...disallowed].join(','));
 return args;
}
function withThinkingEnv(env, thinking) {
    return Object.keys(thinking).length ? { ...(env ?? {}), ...thinking } : env;
}
// The variable as well as the setting: a scoped read-only launch replaces the `--settings` this
// provider wrote, and the memory under the config folder must stay unread there too.
function withNoAutoMemory(env, off) {
    return off ? { ...(env ?? {}), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : env;
}
const legacy = {
    id: 'claude',

    localEnv: { names: [], prefixes: ['ANTHROPIC_'] },
    defaultCmd: 'claude',
    persistentProcess: true,
    finishMissionOnExit: true,



    sessionResumable: true,


    sessionStore: 'global',


    permissionModel: 'mcp-bridge',


    rateLimitReporting: 'structured',

    thinkingControls: ['levels', 'budget', 'toggle'],


    hostedConnectors: true,

    // `options.force`: a person's ↻ (`UsageProbeOptions`), which skips the 60 s cache and a cached failure.
    async accountUsage(profile, options) {
        const force = options?.force === true;
        const account = services.account.of(profile);
        if (account) {
            // The base profile on an account is the host's sign-in kept by Timon: its long-lived
            // token, when one is kept, runs its missions (`buildSpawn`), so it measures it too.
            const hostKept = !profile.id.includes('@');
            // macOS: the entry a launch has not moved yet (or could not), read where it is, never moved from here.
            const readKeychain = platform === 'darwin'
                ? () => services.account.readOsCredential(profile, claudeAccountKeychainService(account.configDir), { fresh: force })
                : undefined;
            return getClaudeAccountUsage(account.configDir, { force, platform, readKeychain, ...(hostKept ? { fallbackToken: readClaudeToken } : {}) });
        }
        if (Object.keys(profile.env).length > 0)
            return null;
        return getClaudeUsage({ force });
    },
    async buildSpawn(opts, profile) {
        const thinking = claudeThinking(opts.cfg.reasoningEffort, await services.modelReasoning(profile, opts.cfg.model));
        const account = services.account.of(profile);
        // macOS keeps an account's sign-in in the keychain, which the fence lets the CLI read but
        // not update: for a fenced launch it moves into the account's folder first (`account-keychain.js`).
        if (account && platform === 'darwin') {
            const entry = services.account.osCredential(profile, claudeAccountKeychainService(account.configDir), opts.missionId);
            const outcome = entry ? await settleAccountKeychain({ entry, configDir: account.configDir, runtime }) : 'none';
            // Outside the fence the CLI keeps the keychain up to date itself: nothing to say.
            if (outcome !== 'none' && outcome !== 'moved' && outcome !== 'unfenced') {
                log?.warn(`[provider-claude] the sign-in of account ${account.id} stays in the macOS keychain (${outcome}): a fenced mission may fail to renew it`);
            }
            // Handed to the gauge at once: its next probe measures with it rather than asking the keychain again.
            if (entry && outcome !== 'none' && outcome !== 'moved') rememberAccountKeychain(account.configDir, await entry.read());
        }
        let env = account ? claudeAccountEnv(account.configDir) : claudeSpawnEnv(profile.env);
        // The base profile on an account is the host's own sign-in, kept by Timon in a folder of its
        // own: a long-lived token, when one is kept, still runs it, and a session the CLI kept in
        // `~/.claude` before the switch is brought along for `--resume`.
        if (account && !profile.id.includes('@')) {
            const value = readClaudeToken();
            if (value) env = { ...env, [CLAUDE_TOKEN_ENV]: value };
            if (opts.resumeSession) adoptSession({ dir: folderAt(account.configDir), cwd: opts.cfg.cwd, sessionId: opts.resumeSession });
        }
        // Never `~/.claude` for another profile than `claude`: the user's subscription sign-in is there.
        if (!account && needsOwnConfigDir(profile)) {
            const dir = services.scratch.profile(profile);
            if (opts.resumeSession) adoptSession({ dir, cwd: opts.cfg.cwd, sessionId: opts.resumeSession });
            env = { ...(env ?? {}), CLAUDE_CONFIG_DIR: dir.path };
        }
        // A read-only mission's environment keeps no grant of its agent: the key the CLI signs in
        // with comes back through the spec. An ordinary mission already has it underneath.
        if (!opts.minimalContext)
            env = withSignInEnv(env, (await services.env(opts)).env);
        // A minimal-context launch (a tool-free sub-agent) runs on the subscription only, with no tool and no MCP server.
        const spawnEnv = opts.minimalContext ? {
            ...env, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
            ...(opts.maxOutputTokensPerRequest !== undefined ? {
                CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(opts.maxOutputTokensPerRequest),
            } : {}),
        } : withNoAutoMemory(withToolSearchEnv(withThinkingEnv(env, thinking.env)), opts.userContext === false);
        // After the environment: the endpoint it names decides the toolset of the `timon` server and the connectors.
        const args = opts.minimalContext
            ? minimalArgs(opts, await services.scratch.mission(opts))
            : await buildArgs(opts, thinking.args, { toolset: claudeToolset(spawnEnv), thirdParty: thirdPartyEndpoint(spawnEnv) });
        if (opts.resumeSession)
            args.push('--resume', opts.resumeSession);
        // Hidden flags, print mode only (verified on 2.1.323): the session up to that message, forked so the original stays whole.
        if (opts.resumeSession && opts.resumeAt)
            args.push('--resume-session-at', opts.resumeAt, '--fork-session');
        if (opts.memoryDir)
            args.push('--add-dir', opts.memoryDir);
        // The mission's `TMPDIR`, removed with it: part of the workspace, so `acceptEdits` and the
        // classifier treat a scratch file there like one in the project instead of asking.
        if (opts.tmpDir)
            args.push('--add-dir', opts.tmpDir);
        args.push(...extraDirArgs(opts.extraDirs, platform).args);
        return {
            cmd: profile.cmd,
            args,
            cwd: opts.cfg.cwd,
            ...(opts.minimalContext && opts.outputSchema ? { structuredOutputTool: STRUCTURED_OUTPUT_TOOL } : {}),
            env: spawnEnv,
            initialStdin: streamJsonUser(opts.message, opts.images),
        };
    },
    writeUserInput(proc, text, images) {
        proc.stdin.write(streamJsonUser(text, images));
    },
    parseLine(line) {
        let parsed;
        try {
            parsed = JSON.parse(line);
        }
        catch {

            return [];
        }



        if (parsed === null || typeof parsed !== 'object')
            return [];
        const obj = parsed;
        const type = typeof obj.type === 'string' ? obj.type : 'unknown';




        if (type === 'control_response') {
            const resp = obj.response;
            const rid = typeof resp?.request_id === 'string'
                ? resp.request_id
                : typeof obj.request_id === 'string' ? obj.request_id : null;
            if (rid && settleControl(rid, resp?.subtype === 'success'))
                return [];
        }
        if (type === 'control_request') {
            const event = hostRequestEvent(obj, unsupportedRequests);
            if (event)
                return [event];
        }
        if (type === 'control_cancel_request') {
            const event = hostRequestCancelledEvent(obj);
            if (event) {
                unsupportedRequests.delete(event.payload.requestId);
                return [event];
            }
        }





        if (type === 'system' && obj.subtype === 'elicitation_complete') {
            const event = hostRequestCompleteEvent(obj);
            if (event)
                return [event];
        }
        if (type === 'stream_event')
            return partialTextDelta(obj);
        // The CLI's guess at the next prompt (`--prompt-suggestions`). The daemon keeps it off the
        // record: it only travels to the chat. Anything but a text is no suggestion.
        if (type === 'prompt_suggestion')
            return typeof obj.suggestion === 'string' && obj.suggestion.trim()
                ? [{ type: 'prompt_suggestion', payload: { suggestion: obj.suggestion.trim() } }]
                : [];
        if (type === 'system' && obj.subtype === 'task_notification'
            && obj.status === 'stopped' && obj.reason === 'unfinished_at_resume') {
            const summary = typeof obj.summary === 'string' && obj.summary ? `${obj.summary} ` : '';
            return [{ type, payload: { ...obj, summary: summary + RESUME_WARNING } }];
        }
        // The CLI retries a failed API request itself and says so on each
        // attempt. Read as a `provider_retry`, the turn goes on in the chat
        // instead of looking stalled, and the daemon counts what was spent.
        if (type === 'system' && obj.subtype === 'api_retry') {
            const status = typeof obj.error_status === 'number' ? obj.error_status : null;
            const words = typeof obj.error === 'string' && obj.error ? obj.error : null;
            return [providerRetryEvent({
                attempt: typeof obj.attempt === 'number' ? obj.attempt : null,
                max: typeof obj.max_retries === 'number' ? obj.max_retries : null,
                delayMs: typeof obj.retry_delay_ms === 'number' ? obj.retry_delay_ms : null,
                status,
                cause: [status !== null ? `HTTP ${status}` : null, words].filter(Boolean).join(' ') || 'API request failed',
            })];
        }
        return [{ type, payload: parsed }];
    },
    spans: streamJsonSpans,
    extractSessionId: extractInitSessionId,






    isSessionNotFoundError(stderr) {
        return stderr.includes('No conversation found with session ID')
            || stderr.includes('No message found with message.uuid of');
    },

    async setModel(proc, model) {
        if (!proc.stdin || proc.stdin.destroyed || !proc.stdin.writable)
            return false;
        const requestId = randomUUID();
        const frame = JSON.stringify({
            type: 'control_request',
            request_id: requestId,
            request: { subtype: 'set_model', model },
        }) + '\n';
        return new Promise((resolve) => {
            let done = false;
            const finish = (ok) => {
                if (done)
                    return;
                done = true;
                clearTimeout(timer);
                resolve(ok);
            };
            const timer = setTimeout(() => {
                pendingControl.delete(requestId);
                finish(false);
            }, CONTROL_TIMEOUT_MS);


            timer.unref?.();
            pendingControl.set(requestId, { settle: finish });
            try {
                proc.stdin.write(frame, (err) => {
                    if (!err)
                        return;
                    pendingControl.delete(requestId);
                    finish(false);
                });
            }
            catch {
                pendingControl.delete(requestId);
                finish(false);
            }
        });
    },
};

 return {
  id: 'claude', transport: { kind: 'stdio-persistent' },
  launch: legacy.buildSpawn,
  codec: { kind: 'lines', parseLine: legacy.parseLine, extractSessionId: legacy.extractSessionId, writeUserInput: legacy.writeUserInput, answerHostRequest },
  // `/compact` as a stream-json user message compacts the live session in place
  // (verified on Claude Code 2.1.310, 28/10/2026): `system/status` compacting,
  // `system/compact_boundary`, then a `result` with an empty text.
  session: { store: 'global', resumable: true, notFound: legacy.isSessionNotFoundError, setModel: legacy.setModel, compact: { command: '/compact' }, rewind: claudeRewind },
  // Inside Timon's mission fence, Claude Code's own sandbox (bwrap, Seatbelt) cannot start: a
  // `sandbox.enabled` from the user's or the project's settings is overridden for a fenced launch,
  // and the fence confines the tools instead. Command-line settings rank above both.
  permission: { model: 'mcp-bridge', nestedSandbox: { offArgs: ['--settings', '{"sandbox":{"enabled":false}}'] } },
  limits: { reporting: 'structured' }, mcp: { timon: true },
  reasoning: { controls: ['levels', 'budget', 'toggle'] }, usage: { probe: legacy.accountUsage },
  // The binary and the sign-in folder: the manifest's entry, the one place they are written (`manifest.js`).
  declares: { binary: CLAUDE.binary,
    credentialDirs: CLAUDE.credentialDirs, hostedConnectors: true, spans: 'stream-json', localEnv: legacy.localEnv,
    // The launch cuts the claude.ai connectors on an endpoint that is not Anthropic's (`buildArgs`): the
    // model there must not be told it has them. Same test as the launch, on what the profile declares.
    hostedConnectorsFor: (env) => !thirdPartyEndpoint(env),
    accounts: { login: claudeLoginDriver, host: { token: claudeTokenDriver(token, usage) } }, protocols: ['anthropic'], oneShot: { model: 'sonnet' },
    // Async: on macOS the sign-in lives in the keychain.
    authStatus: claudeAuthStatus },
 };
}
