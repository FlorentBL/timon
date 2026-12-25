/**
 * "codex" provider — Codex CLI, one shot per turn.
 *
 * `codex exec --json` runs non-interactively, takes the prompt as argv (or
 * stdin), emits JSONL events to stdout, then exits. Multi-turn = re-spawn
 * via `codex exec resume <thread_id> <prompt>`.
 *
 * To keep the orchestrator + UI ignorant of Codex's native event shapes,
 * `parseLine` rewrites Codex events into the Claude stream-json vocabulary
 * the rest of TIMON already speaks (`system:init`, `assistant`, `result`,
 * etc.). The mapping is lossy on purpose — we only surface what the UI
 * actually consumes (text, tool calls, usage, errors). See `events.js`.
 *
 * Permissions: Codex has no interactive approval flow in exec mode (the
 * stream is one-way). Sandboxing is hard, configured via `--sandbox`. We
 * map the agent's `permission_mode` to a sandbox mode so the agent config
 * surface stays uniform across backends; `auto` adds Codex's own judge,
 * Auto-review, which approves or refuses what the sandbox would block
 * (`autoReviewArgs`).
 *
 * MCP: Codex reads MCP servers from `<CODEX_HOME>/config.toml`. We write a
 * per-mission CODEX_HOME with a fresh config.toml + linked auth.json
 * (so the ChatGPT subscription cookie is shared across missions but the
 * MCP set is cloistered per agent).
 *
 * MCP elicitation needs nothing here: a server that asks the person to confirm an action
 * (`elicitation/create`, as Google's Workspace servers do before sending a mail) is answered by
 * Codex itself. `codex exec` 0.169 announces `elicitation: { form, url }` at `initialize` and
 * answers `{ action: 'decline' }` within milliseconds, so the tool call ends on the server's
 * refusal instead of hanging. Checked under a throwaway CODEX_HOME, with a local stand-in for the
 * model and an HTTP server that elicits in the stream of its `tools/call`; the call ran only with
 * `default_tools_approval_mode = "approve"`, as Timon writes it (`CODEX_MCP_APPROVAL_TOML`).
 * A host could answer them only through `codex app-server` (`mcpServer/elicitation/request`).
 *
 * Providers: that same config.toml is the injection point for a custom
 * provider (`[model_providers.<id>]`) declared by a profile — see the
 * product's profile table. The provider knows none by heart, it materialises
 * whatever it is handed.
 *
 * Written against `ctx.provider` only (`docs/PROVIDERS-SDK.md` § 11.1, volet 5e): Timon's MCP servers,
 * the mission's private folder, the account a launch runs on, the git folders a sandbox must open, the
 * base environment, the program's version and the pictures the CLI generated all come from the daemon.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { codexApiKey, codexAuthPath, inspectCodexAuth } from './auth.js';
import { exposeCodexAuth, linksElsewhere, returnRefreshedAuth } from './auth-link.js';
import { compactCodexThread } from './compact.js';
import { codexContextSnapshot, codexSentInstructions } from './context.js';
import { mapCodexEvent } from './events.js';
import { codexAccountLevels, codexAccountModels, codexAccountSlugs } from './models-cache.js';
import { createCodexModels } from './models-probe.js';
import { createCodexUsage } from './usage.js';
import { codexLoginDriver } from './login.js';
import { manifestBackend } from './manifest.js';
import { rewindCodexThread } from './rewind.js';

/** What the core reads about this provider (C1, C2): the manifest's entry, the one place it is
 *  written (`manifest.js`; why its values are what they are: `profile.js`). */
const CODEX = manifestBackend('codex');
/** Variables of the daemon's environment that move the folder of the host's sign-in: the CLI's own
 *  error message tells people to set `CODEX_AUTH_DIR`, and a mission must keep finding it there. */
export const CODEX_CREDENTIAL_DIR_ENV = Object.freeze(['CODEX_AUTH_DIR']);

/** How many missions' folders the provider remembers for `enrich`, oldest forgotten first. */
const REMEMBERED_MISSIONS = 256;

/** Exported for the test: `dst` is a symlink that does not lead to `src`. */
export { linksElsewhere };

/** The marker of the sign-in a mission's `auth.json` came from, beside it in the mission's folder. */
const AUTH_SOURCE_MARKER = '.timon-auth-source';

function parseVersion(text) {
    return /(\d+)\.(\d+)\.(\d+)/.exec(text)?.[0] ?? null;
}

function olderThan(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if ((pa[i] ?? 0) !== (pb[i] ?? 0))
            return (pa[i] ?? 0) < (pb[i] ?? 0);
    }
    return false;
}

/** TOML string escaping (JSON is a strict subset of TOML's basic-string
 *  syntax — same convention as `tomlString` in mcp.ts). */
function toml(v) {
    return JSON.stringify(v);
}

/** `[sandbox_workspace_write]` of the per-mission config.toml.
 *
 *  `network_access = true` under workspace-write. Without it, the codex sandbox cuts outbound
 *  networking → the `timon` CLI (and the `timon` MCP server, both HTTP clients of the orchestrator
 *  on localhost) fail with "fetch failed": a GPT agent could neither create nor close a task, nor
 *  notify, nor ask the human anything. (Inert outside workspace-write; under danger-full-access
 *  the network is already open, under read-only it is ignored.)
 *
 *  `writable_roots`: git directories to make writable so that the agent can commit. Codex's
 *  `workspace-write` sandbox mounts the git directory as a READ-ONLY bind, even when `.git`
 *  physically sits inside the writable cwd — a guardrail against history rewriting, enforced by
 *  bwrap/Landlock, hence at kernel level and not bypassable from the agent. Declaring the
 *  directory in `writable_roots` lifts the block — it is the only lever. Without it, a codex agent
 *  (GPT, but also DeepSeek/Kimi through Ollama Cloud, which go through this same provider) can
 *  edit the files of a `code` task but never commit them. The daemon resolves them
 *  (`ctx.provider.git.writableRoots`): git itself, so a worktree, a subfolder and an externalised
 *  `.git` are covered. */
function sandboxToml(gitRoots) {
    return [
        '[sandbox_workspace_write]',
        'network_access = true',
        ...(gitRoots.length > 0 ? [`writable_roots = [${gitRoots.map(toml).join(', ')}]`] : []),
        '',
    ].join('\n');
}

/** Root keys of the file. They MUST come before any table: in TOML, a
 *  key/value pair written after a `[header]` belongs to that table, not to the
 *  root (a pitfall lived through — the key landed in
 *  `[mcp_servers.timon.env]` and codex refused to load the config).
 *
 *  No `experimental_use_freeform_apply_patch` here: codex 0.131 removed that
 *  setting and reports it as unrecognized on every turn, an error the chat
 *  shows above each answer. Every accepted codex (`minCliVersion`) ignores it. */
function providerRootToml(provider) {
    if (!provider)
        return '';
    return [
        `model_provider = ${toml(provider.id)}`,
        '',
    ].join('\n');
}

/** `[windows]` table of the per-mission config.toml — empty off Windows.
 *
 *  Without `[windows] sandbox`, codex resolves its Windows sandbox to
 *  "disabled", and then refuses every shell command of a `read-only` or
 *  `workspace-write` turn under `approval_policy = never`: "blocked by policy",
 *  before the process even starts (TIM-0062 — a plan-mode agent could not run a
 *  single `Get-Content`). The user's `~/.codex/config.toml` may carry the key,
 *  but the mission home is a fresh one.
 *
 *  `unelevated`, never `elevated`, whatever the user picked for their own
 *  codex: the elevated backend keeps its setup marker and the passwords of the
 *  machine-wide `CodexSandboxOffline`/`Online` accounts per CODEX_HOME. A fresh
 *  mission home would therefore re-provision on every mission (one UAC prompt
 *  nobody answers in an unattended mission), and each provisioning rotates the
 *  passwords the user's own `~/.codex` relies on. Codex rejects junctions on
 *  those directories, so sharing them is not an option either. `unelevated`
 *  only sets ACLs as the current user. */
export function windowsSandboxToml(platform = process.platform) {
    if (platform !== 'win32')
        return '';
    return ['[windows]', `sandbox = ${toml('unelevated')}`, ''].join('\n');
}

/** The git folders the `[sandbox_workspace_write]` table opens, per platform — none on Windows.
 *
 *  Codex protects `<root>/.git` read-only under every writable root, and follows a worktree's
 *  `gitdir:` pointer to protect the folder it names. Every git root we declare therefore sits under,
 *  or on, one of those carve-outs: `.git` under the repository, the worktree's gitdir under the
 *  worktree's own pointer. Linux (bwrap) and macOS (Seatbelt) reopen such a descendant, which is what
 *  lets a codex agent commit. The Windows sandbox cannot: elevated and unelevated alike refuse the
 *  whole turn ("cannot reopen writable descendants under read-only carveouts directly; refusing to run
 *  unsandboxed", codex-cli 0.159), so not one command of a `workspace-write` mission ran in a git
 *  repository (TIM-0121). Without the roots the turn runs; only `git commit` stays refused by codex's
 *  own `.git` guard, which `bypassPermissions` (danger-full-access) lifts. */
export function workspaceWriteRoots(gitRoots, platform = process.platform) {
    return platform === 'win32' ? [] : gitRoots;
}

/** The agent's extra folders (`opts.extraDirs`, checked by the daemon) its `workspace-write`
 *  sandbox must let it write: the `write` ones. A `read` one needs nothing, the sandbox reads the
 *  whole disk, and must stay out of the list, which is the only thing codex makes writable. Not
 *  filtered on Windows like the git roots: an extra folder sits under no `.git` carve-out of codex. */
export function extraWriteRoots(extraDirs) {
    return (extraDirs ?? []).filter((dir) => dir.mode === 'write').map((dir) => dir.path);
}

/** The agent's memory folder (`opts.memoryDir`), which Claude and Copilot get with `--add-dir`:
 *  without it in `writable_roots`, an unfenced `workspace-write` mission could read its memory but
 *  never note a learning in it. A fenced launch runs without codex's sandbox, and the fence grants
 *  the folder itself. Not filtered on Windows either: it sits under no `.git` carve-out. */
export function memoryWriteRoots(memoryDir) {
    return memoryDir ? [memoryDir] : [];
}

/** `[model_providers.<id>]` table of a custom provider.
 *
 *  Two constraints verified empirically on codex-cli 0.130 (see
 *  docs/BACKEND_PROFILES.md):
 *    - some IDs are RESERVED for built-in providers (`ollama` points hard-coded
 *      at http://localhost:11434/v1) and redeclaring them makes loading
 *      config.toml fail → a cloud profile must take another id;
 *    - `wire_api = "chat"` is no longer supported and makes startup fail; only
 *      `"responses"` goes through. */
function providerTableToml(provider) {
    if (!provider)
        return '';
    return [
        `[model_providers.${provider.id}]`,
        `name = ${toml(provider.name)}`,
        `base_url = ${toml(provider.baseUrl)}`,
        `env_key = ${toml(provider.envKey)}`,
        `wire_api = ${toml(provider.wireApi)}`,
        '',
    ].join('\n');
}

/**
 * The plan's servers without the mission's token. Codex does not let its MCP servers inherit its
 * environment, so Timon's servers ask for the variable BY NAME (`env_vars = ["TIMON_API_TOKEN"]`,
 * `serializeCodexMcpToml`'s `forward`), and the file on disk names no credential, as it never did.
 *
 * @param {import('@timon-ai/sdk/provider').ProviderMcpPlan} plan
 */
function withoutToken(plan) {
    const tokenRef = plan.identityEnv.TIMON_API_TOKEN;
    if (tokenRef === undefined)
        return plan.servers;
    return plan.servers.map((server) => server.type === 'stdio'
        ? { ...server, env: Object.fromEntries(Object.entries(server.env).filter(([, value]) => value !== tokenRef)) }
        : server);
}

/**
 * The names of the servers that ask codex for the mission's token: every Timon-composed stdio server
 * whose environment carried it in the plan (Timon's own, forms, the project's browser, computer use,
 * the agent's Chrome window). Read from the plan, not from a list of roles kept here: a role added
 * to the daemon would otherwise start without a token, and the daemon would refuse every call it makes.
 *
 * @param {import('@timon-ai/sdk/provider').ProviderMcpPlan} plan
 * @returns {Set<string>}
 */
function tokenAskers(plan) {
    const tokenRef = plan.identityEnv.TIMON_API_TOKEN;
    const names = new Set();
    if (tokenRef === undefined)
        return names;
    for (const server of plan.servers) {
        if (server.type === 'stdio' && server.role !== 'user' && Object.values(server.env).includes(tokenRef))
            names.add(server.name);
    }
    return names;
}

/**
 * `tool_timeout_sec` of the forms server (`timon_ask`: a question, a plan to approve), in seconds.
 * Codex ends any MCP tool call at its own limit (60 s on older CLIs, 300 s on 0.169: "timed out
 * awaiting tools/call after 300s"), then cancels it, and sends no progress token on `tools/call`, so
 * the bridge's heartbeat cannot keep it open: without this line a question the person had not
 * answered yet was cut on codex's side, the agent went on without the answer, and the card was
 * retired as abandoned. Checked on codex 0.169 with a server that answers after 330 s: cut at 300 s
 * without the line, answer delivered with it. In a conversation a question waits for the person, so the limit is a
 * year, which codex reads as "never". An autonomous mission is still bounded by Timon's own card
 * delay, which answers long before.
 */
export const FORMS_TOOL_TIMEOUT_SEC = 365 * 24 * 60 * 60;

/**
 * The table keys of the servers whose calls wait for a person: the forms server, by role. Keys as
 * `serializeCodexMcpToml` writes them (a character outside a TOML bare key becomes `_`).
 *
 * @param {import('@timon-ai/sdk/provider').ProviderMcpPlan} plan
 * @returns {Set<string>}
 */
function personWaiters(plan) {
    return new Set(plan.servers
        .filter((server) => server.role === 'forms')
        .map((server) => server.name.replace(/[^A-Za-z0-9_-]+/g, '_')));
}

/**
 * Gives the named `[mcp_servers.<key>]` tables a `tool_timeout_sec`. The line goes right under the
 * table's header: in TOML a key belongs to the last header above it, so it can never land in the
 * server's `.env` sub-table.
 *
 * @param {string | null} toml what `serializeCodexMcpToml` wrote
 * @param {Set<string>} keys
 * @param {number} seconds
 * @returns {string | null}
 */
export function withToolTimeout(toml, keys, seconds) {
    if (!toml || keys.size === 0)
        return toml;
    return toml.replace(/^\[mcp_servers\.([A-Za-z0-9_-]+)\]$/gm, (header, key) => (keys.has(key) ? `${header}\ntool_timeout_sec = ${seconds}` : header));
}

/** MIME → file extension for attached images. Codex infers the format from the
 *  content, but a correct extension avoids ambiguity. */
const IMAGE_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

/** Writes the current turn's base64 images as files under
 *  <CODEX_HOME>/images/ and returns their absolute paths. `codex exec` has no
 *  inline base64 input like claude's stream-json: it needs files on disk passed
 *  through `-i <FILE>`. The files live in the per-mission CODEX_HOME, cleaned
 *  up with it when the mission is killed. Unique names (uuid) → no collision
 *  between turns.
 *
 * @param {import('@timon-ai/sdk/provider').ProviderScratchDir} scratch
 * @param {Array<{ media_type: string, data: string }> | undefined} images
 * @returns {string[]}
 */
function writeTurnImages(scratch, images) {
    if (!images || images.length === 0)
        return [];
    const paths = [];
    for (const img of images) {
        const ext = IMAGE_EXT[img.media_type?.toLowerCase()] ?? 'png';
        paths.push(scratch.writeFile(`images/${randomUUID()}.${ext}`, Buffer.from(img.data, 'base64')));
    }
    return paths;
}

/** Positional the CLI reads as "the prompt is on stdin". Documented on both
 *  `codex exec` and `codex exec resume`. */
const STDIN_PROMPT = '-';
/**
 * The features a `readOnlyTools` launch switches off (TODO #469, #471), checked on codex-cli 0.159:
 * `shell_tool` and `unified_exec` are the shell (`exec_command`); `view_image` reads a file from any
 * path; `apps` and `plugins` are the account's ChatGPT connectors and the plugin installer, servers
 * the daemon never vouched for; `image_generation` sends what the mission read out. The web tool
 * (`web__run`) is a configuration key, not a feature: `web_search=disabled`. What stays reads no
 * file: the JS runtime of `exec` has no file system, the rest are Timon's MCP servers. An unknown
 * feature name stops codex at launch, never a launch with a tool left on.
 */
export const READ_ONLY_DISABLED_FEATURES = Object.freeze(['shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins', 'image_generation']);

/**
 * Timon's `auto` is Codex's own judge, Auto-review: what the `workspace-write` sandbox would block (a
 * write outside the writable roots, a command the model runs with `require_escalated`) goes to a
 * reviewer model instead of being refused outright. It approves what the task asked for, refuses what
 * is risky (credential exfiltration, measured), and a refused command comes back to the agent as
 * `declined` with the reviewer's reason. Measured on codex-cli 0.169: +2 to 4.5 s per reviewed action,
 * nothing on what the sandbox already allows. The reviewer runs on the session's own provider: on a
 * third-party endpoint (Ollama Cloud) it is the session's model, and an answer it cannot read refuses
 * the action ("review failure"), it never approves it.
 *
 * Not `--approve-for-me`, which sets the same three things: clap refuses it next to `--sandbox`, and
 * the core finds and rewrites `--sandbox` to put a launch under the mission fence (`nestedSandbox`).
 * Under the fence the sandbox is `danger-full-access`, nothing is ever blocked, so nothing reaches the
 * reviewer: the fence is the only limit. That is why `auto` is declared in `CODEX_UNFENCED_ONLY_MODES`:
 * where the fence applies, Timon offers no Auto for Codex and runs an `auto` agent in `acceptEdits`,
 * which these arguments then never see. MCP calls are never reviewed either: every server
 * of the per-mission config carries `default_tools_approval_mode = "approve"`. Nor is an outbound
 * request: `sandboxToml` opens the network, which the `timon` CLI needs at every call.
 */
const AUTO_REVIEW_ARGS = Object.freeze(['-c', 'approval_policy="on-request"', '-c', 'approvals_reviewer="auto_review"']);

/**
 * The modes Codex is run in (`PermissionStrategy.supportedModes`): every one, `auto` included since
 * Auto-review is the judge behind it, and `dontAsk`, which runs in `workspace-write` as it always did.
 * Declaring them makes an unset mode resolve as `auto` and a mode Timon does not know as `plan`.
 *
 * @type {readonly import('@timon-ai/sdk/provider').PermissionMode[]}
 */
export const CODEX_SUPPORTED_MODES = Object.freeze(['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']);

/**
 * The modes Codex honours only outside Timon's fence (`PermissionStrategy.unfencedOnlyModes`):
 * Auto-review judges what Codex's own sandbox refuses, and the fence turns that sandbox off.
 *
 * @type {readonly import('@timon-ai/sdk/provider').PermissionMode[]}
 */
export const CODEX_UNFENCED_ONLY_MODES = Object.freeze(['auto']);

/**
 * The names in an agent's `disallowed_tools` that switch Codex's web tool off: its own, and Claude
 * Code's web tools, which the daemon refuses a read-only mission by (`READ_ONLY_WEB_TOOLS`). Codex
 * has one tool for both a search and a page it opens.
 */
const WEB_TOOL_NAMES = new Set(['web_search', 'websearch', 'webfetch']);

/** Whether the agent's refusals take the web tool away. */
export function webSearchDisallowed(disallowedTools) {
    return (disallowedTools ?? []).some((name) => typeof name === 'string' && WEB_TOOL_NAMES.has(name.toLowerCase()));
}

/** The arguments that hand the sandbox's refusals to Auto-review: `auto` (or its sandbox name) only. */
export function autoReviewArgs(permissionMode) {
    return permissionMode === 'auto' || permissionMode === 'workspace-write' ? [...AUTO_REVIEW_ARGS] : [];
}

/** Where the `rm` rule of a fenced launch goes, under the mission's `CODEX_HOME`: Codex reads `rules/*.rules` there. */
export const CODEX_RM_RULES_FILE = 'rules/timon-rm.rules';

/** The modes whose fenced launch may delete with `-f`: they write the project, and the fence keeps them to it. */
const RM_RULE_MODES = new Set(['default', 'acceptEdits', 'dontAsk']);

/**
 * The option words that may stand before the target of a refused `rm`: `-r`/`-R`, `-f` and `-v`
 * alone or clustered in any order, their long forms, and what lets `rm` take `/` itself.
 */
const RM_OPTION_WORDS = [
    '-r', '-R', '-f', '-v',
    '-rf', '-fr', '-Rf', '-fR', '-rv', '-vr', '-Rv', '-vR', '-fv', '-vf',
    '-rfv', '-rvf', '-frv', '-fvr', '-vrf', '-vfr',
    '-Rfv', '-Rvf', '-fRv', '-fvR', '-vRf', '-vfR',
    '--recursive', '--force', '--verbose', '--no-preserve-root', '--',
];

/** How many option words a refusal reaches past: a rule has no wildcard, so each count is its own rule. */
const RM_MAX_OPTION_WORDS = 4;

/** Whether one of the agent's refusals takes `rm`, or the shell it runs in, away. */
function refusesRm(disallowedTools) {
    return (disallowedTools ?? []).some((entry) => {
        const rule = /^(?:bash|powershell|shell)(?:\(([\s\S]*)\))?$/i.exec(String(entry).trim());
        if (!rule)
            return false;
        const spec = rule[1]?.trim();
        return !spec || spec === '*' || spec === ':*' || /\brm\b/.test(spec);
    });
}

/**
 * The execpolicy rules that let a mission run `rm -f` and `rm -rf`, or null when it must not.
 *
 * `codex exec` takes any forced `rm` for dangerous and asks for an approval nobody can give;
 * `approval_policy = never` forbids it instead (codex-cli 0.174 to 0.179, #659). Only a rule is read
 * before that check. But an `allow` rule also runs the command OUTSIDE Codex's own sandbox (measured
 * on 0.179.0: it deleted a file outside every writable root), so these rules are only ever written
 * for a launch Timon's fence wraps (`SpawnResult.onFence`), which then is what limits the deletion.
 *
 * Not in `plan`, not in `bypassPermissions` (its fence keeps only Timon's own files), not when the
 * agent refuses `rm`. The product's refused `rm` targets (`/`, `~`, `/*`) stay forbidden, the
 * strictest decision winning, as does any forbidding rule of the machine or the project.
 *
 * A prefix rule reads the words from the first one, with no wildcard: a refused target is only
 * caught right after the options. Behind another target (`rm -rf x /`), another option or more than
 * `RM_MAX_OPTION_WORDS` of them, it is not, and the fence is the limit.
 *
 * @param {{ permissionMode?: string, disallowedTools?: readonly string[], denyCommands?: readonly string[] }} launch
 * @returns {string | null}
 */
export function fencedRmRules({ permissionMode, disallowedTools, denyCommands }) {
    if (!RM_RULE_MODES.has(permissionMode) || refusesRm(disallowedTools))
        return null;
    // A rule compares whole words, so a `*` is only matched as written; `$HOME` is left to the shell.
    const targets = [...new Set((denyCommands ?? []).flatMap((command) => {
        const target = /^rm -rf ([^\s$]+)$/.exec(command)?.[1];
        if (!target)
            return [];
        return target === '~' ? ['~', '~/', '~/*'] : [target];
    }))];
    const rule = (pattern, decision) => `prefix_rule(pattern = ${JSON.stringify(pattern)}, decision = ${toml(decision)})`;
    const refused = targets.length > 0
        ? Array.from({ length: RM_MAX_OPTION_WORDS }, (_, index) => rule(['rm', ...Array(index + 1).fill(RM_OPTION_WORDS), targets], 'forbidden'))
        : [];
    return [rule(['rm'], 'allow'), ...refused, ''].join('\n');
}

function combineSystemAndUser(systemPrompt, message) {
    // No --append-system-prompt in codex exec. We prepend the system prompt
    // to the user message under an "# Instructions" header so the model
    // treats it as durable scaffolding rather than a one-off ask.
    return `# Instructions\n${systemPrompt}\n\n# Task\n${message}`;
}

/**
 * What a resumed turn writes on stdin (#316). `sent` is what the thread already holds of the
 * instructions (`codexSentInstructions`), null when the preamble must be sent whole.
 *
 * The preamble is rebuilt at every turn and part of it moves with the message (the memory rules
 * recalled for it, a permission mode changed mid-mission): hashing it would re-send all of it
 * almost every time. Its new lines go out instead, under a header that does not read as a full
 * preamble (`# Instructions update`), so a compaction still brings the whole one back. When most
 * of it changed (another agent's prompt, a role switch), the whole preamble is cheaper to follow
 * than a patchwork.
 *
 * A replay of a cut turn (`replay`: the thread's last turn ended on an error, which is what Timon's
 * automatic retry and the chat's Retry follow) sends the message alone. The cut turn's own message
 * is in the thread with the instructions it carried, and the lines that moved were recalled for the
 * replay's text ("your previous turn was cut…"), not for the work. They are not lost: still absent
 * from `sent`, they go out with the next turn. Only a thread that no longer holds the preamble at
 * all (a compaction, a lost rollout) gets it whole, replay or not: an agent without its rules costs
 * more than the tokens.
 *
 * @param {string} systemPrompt
 * @param {string} message
 * @param {Set<string> | null} sent
 * @param {{ replay?: boolean }} [turn]
 */
export function resumedTurnInput(systemPrompt, message, sent, turn = {}) {
    if (!sent)
        return combineSystemAndUser(systemPrompt, message);
    if (turn.replay)
        return message;
    const lines = systemPrompt.split('\n').map((l) => l.trim()).filter(Boolean);
    const added = [...new Set(lines.filter((l) => !sent.has(l)))];
    if (added.length === 0)
        return message;
    if (added.length * 2 > new Set(lines).size)
        return combineSystemAndUser(systemPrompt, message);
    return '# Instructions update\n'
        + 'Your instructions changed since they were sent. The lines below are new: they replace any earlier instruction they contradict, and everything else still stands.\n\n'
        + `${added.join('\n')}\n\n# Task\n${message}`;
}

/**
 * The Codex provider, written against `ctx.provider` only.
 *
 * @param {import('@timon-ai/sdk/provider').ProviderServices} services `ctx.provider`
 * @param {{ warn(...args: unknown[]): void }} log `ctx.log`
 * @returns {import('@timon-ai/sdk/provider').NativeProviderDefinition}
 */
export function createCodexProvider(services, log) {
    const { runtime } = services;
    const { getCodexAccountUsage, getCodexUsage } = createCodexUsage(runtime);
    const { discover: discoverModels } = createCodexModels(services, CODEX.binary.names[0]);
    /** `codex --version`, once per daemon lifetime; null when unknown. */
    let cliVersion;
    /** Where each mission's CODEX_HOME is and when its running turn started: the `result` goes looking for the rollout and the pictures there.
     *  `failed` is set by that `result`: the next launch of the mission replays a cut turn. */
    const turns = new Map();
    const remember = (missionId, entry) => {
        turns.delete(missionId);
        turns.set(missionId, entry);
        for (const old of turns.keys()) {
            if (turns.size <= REMEMBERED_MISSIONS)
                break;
            turns.delete(old);
        }
    };

    /**
     * Refuses to spawn a CLI older than the profile's `minCliVersion`, with the
     * command that fixes it. An unreadable version (no binary, odd output) is
     * not a verdict: the spawn goes ahead and fails on its own terms.
     */
    async function assertCliVersion(cmd, min) {
        if (!min)
            return;
        if (cliVersion === undefined) {
            try {
                cliVersion = parseVersion(await services.binary.version(CODEX.binary.names[0]) ?? '');
            }
            catch {
                cliVersion = null;
            }
        }
        if (cliVersion && olderThan(cliVersion, min)) {
            throw new Error(`${cmd} CLI ${cliVersion} is older than ${min}, the oldest version known to accept the current model list. `
                + 'Update it (npm install -g @openai/codex@latest) and send the message again.');
        }
    }

    /** Said once per daemon: on Windows without the privilege every mission copies, which is expected. */
    let copyAnnounced = false;
    /**
     * Exposes the sign-in at `authSrc` in a mission's folder for the coming turn (`exposeCodexAuth`)
     * and records where it came from. Returns the real path of that sign-in: the only file a refresh
     * made in the mission is ever written back to. The marker only says whether the last turn ran on
     * the same sign-in; it never names a file to write.
     */
    function exposeSignIn(authSrc, { dest, marker, link, writeMarker }) {
        const source = realpathSync(authSrc);
        let previousSource;
        try { previousSource = readFileSync(marker, 'utf8'); }
        catch { /* A mission adopted from the old dialect has no source marker yet. */ }
        const method = exposeCodexAuth({ dest, source, sameSource: previousSource === source, link, warn: (text) => log.warn(text) });
        if (method === 'copy' && !copyAnnounced) {
            copyAnnounced = true;
            log.warn('codex: auth.json is copied into mission homes (no symbolic link possible): a sign-in a mission refreshes is copied back at the end of its turn');
        }
        writeMarker(source);
        return source;
    }

    /** Writes a sign-in the CLI refreshed in the mission's folder back to its source. Never throws. */
    function returnSignIn(home, source) {
        if (!home || !source)
            return;
        try {
            if (returnRefreshedAuth(join(home, 'auth.json'), source) === 'failed')
                log.warn('codex: the mission refreshed its sign-in but it could not be written back to its source; the next turn tries again');
        }
        catch (error) {
            log.warn(`codex: the mission's sign-in could not be compared with its source (${error instanceof Error ? error.message : error})`);
        }
    }

    /**
     * Builds (or refreshes) the per-mission CODEX_HOME and returns its folder. Idempotent —
     * re-callable on follow-up turns of the same mission. The base Timon config (network + the
     * timon/timon_ask MCP servers, the project's index and browser, the agent's own servers) is
     * always written, and the profile's provider block (if there is one) is added without touching it.
     */
    async function ensureCodexHome(opts, profile, { useAuthFile, accountAuth }) {
        const scratch = await services.scratch.mission(opts);

        // auth.json → the sign-in of the host (or of the subscription account). A symlink keeps the
        // mission in step with the host's token refreshes. On Windows creating one needs a privilege
        // most accounts lack, and the old silent `catch` let the mission start without credentials:
        // codex answered 401 and the tester had no clue (TIM-0009). `scratch.link` walks symbolic
        // link, hard link, copy, and failing all three is an error worth reading; a hard link is
        // turned into a copy, and a copy the CLI refreshed goes back to its source (`auth-link.js`).
        // A subscription account (TODO #52) links its own sign-in instead. A link left by an
        // earlier turn on another sign-in is replaced, including a copy, and nothing of it is
        // written anywhere: only the sign-in this turn runs on ever receives a refresh.
        const authSrc = accountAuth ?? codexAuthPath();
        let authSource = null;
        if (useAuthFile && existsSync(authSrc)) {
            authSource = exposeSignIn(authSrc, {
                dest: scratch.resolve('auth.json'),
                marker: scratch.resolve(AUTH_SOURCE_MARKER),
                link: () => scratch.link(authSrc, 'auth.json'),
                writeMarker: (source) => scratch.writeFile(AUTH_SOURCE_MARKER, source),
            });
        }

        // The agent's opt-in servers come after Timon's in the plan; the daemon already removed from
        // them the ids that would produce a second `[mcp_servers.grepai]` table, invalid for the codex
        // CLI's parser. `permissionPrompt` stays off: codex has no `--permission-prompt-tool`, so the
        // forms server only serves its forms (a question, the Kanban planner).
        const plan = await services.mcp(opts);
        const askers = tokenAskers(plan);
        const servers = withToolTimeout(runtime.mcp.serializeCodexMcpToml(withoutToken(plan), {
            forward: (server) => (askers.has(server.name) ? ['TIMON_API_TOKEN'] : []),
        }), personWaiters(plan), FORMS_TOOL_TIMEOUT_SEC);
        // config.toml. Rewritten every spawn so MCP toggles take effect on the next turn without
        // surgery. The provider's root key first (a TOML constraint), then the Windows sandbox, the
        // base Timon config, the servers, and the custom provider block — each stays independent.
        const gitRoots = workspaceWriteRoots(opts.cfg.cwd ? services.git.writableRoots(opts.cfg.cwd) : []);
        scratch.writeFile('config.toml', [
            providerRootToml(profile.providerConfig),
            windowsSandboxToml(),
            sandboxToml([...gitRoots, ...extraWriteRoots(opts.extraDirs), ...memoryWriteRoots(opts.memoryDir)]),
            servers ?? '',
            providerTableToml(profile.providerConfig),
        ].join('\n'));

        // `image_gen` writes here (`$CODEX_HOME/generated_images`) and announces nothing: the folder is
        // the only trace, so the turn's `result` goes looking for it (see `enrich`), and the agent may
        // show a picture from it (`chat_show_media`).
        const generated = scratch.resolve('generated_images');
        mkdirSync(generated, { recursive: true });
        services.media.allowShow(opts.missionId, generated);
        // The `rm` rule of an earlier turn goes: it is only safe under the fence, which the daemon
        // decides for this launch after the command is built (`onFence`).
        scratch.remove('rules');
        return { scratch, authSource, commandPolicy: plan.commandPolicy };
    }

    return {
        id: 'codex',
        // One turn = one process; the next turn is `codex exec resume <thread_id>`.
        transport: { kind: 'process-per-turn' },
        codec: {
            kind: 'lines',
            parseLine(line) {
                let parsed;
                try {
                    parsed = JSON.parse(line);
                }
                catch {
                    return [];
                }
                return mapCodexEvent(parsed);
            },
            extractSessionId: runtime.events.extractInitSessionId,
            writeUserInput() {
                // One-shot backend: follow-ups re-spawn via launch. The orchestrator
                // never calls this for codex — images included, since they are handled in
                // launch (written to files and passed through `-i`) on every turn,
                // initial and resume alike.
            },
        },
        /* No `maxPromptBytes`: the prompt goes out through STDIN (`codex exec -`,
           see launch), never through argv. It used to travel as a positional
           argument, and Linux refuses any argument beyond MAX_ARG_STRLEN = 128 KiB
           — E2BIG, spawn dead before the CLI starts. That forced a ~48 KB cap on
           the message, which in turn forced a LOSSY summary on every backend
           switch out of a conversation of any length: the transport was deciding
           what the context could be. It no longer does. */
        async launch(opts, profile) {
            // Read before this launch replaces the mission's entry (`remember`).
            const replay = turns.get(opts.missionId)?.failed === true;
            const { env: base } = await services.env(opts);
            const env = { ...base, ...profile.env };
            let apiKey;
            // A subscription account (TODO #52) runs on its own sign-in only: no key
            // from the environment may stand in for it, nor the host's login. The base
            // profile carries an account too when Timon keeps the host's sign-in.
            const account = services.account.of(profile);
            const accountAuth = account ? join(account.configDir, 'auth.json') : undefined;
            if (account && !existsSync(accountAuth)) {
                throw new Error(profile.id.includes('@')
                    ? `The codex account "${account.name}" is not signed in yet: sign it in before running missions on it.`
                    : 'The Codex sign-in kept by Timon is missing: sign in again from the Codex page (Settings, Providers).');
            }
            // A missing local login is a configuration error before any CLI starts,
            // not a provider bounce: it must not trip the shared backend breaker.
            if (!profile.providerConfig && !account) {
                const auth = inspectCodexAuth(env);
                if (!auth.ok)
                    throw new Error(auth.detail);
                if (auth.source === 'environment')
                    apiKey = codexApiKey(env);
            }
            const { scratch, authSource, commandPolicy } = await ensureCodexHome(opts, profile, { useAuthFile: !apiKey && !profile.providerConfig, accountAuth });
            const imagePaths = writeTurnImages(scratch, opts.images);
            remember(opts.missionId, { home: scratch.path, since: Date.now(), authSource, minimalContext: opts.minimalContext });
            await assertCliVersion(profile.cmd, profile.minCliVersion);
            const args = ['exec', '--json', '--skip-git-repo-check'];
            if (opts.minimalContext) {
                args.push('--ephemeral', '--ignore-user-config', '--ignore-rules', '-c', 'project_doc_max_bytes=0',
                    '-c', 'forced_login_method="chatgpt"', '-c', 'memories.use_memories=false', '-c', 'memories.generate_memories=false',
                    '--disable', 'multi_agent', '--disable', 'goals', '--disable', 'hooks');
                if (opts.outputSchema) {
                    scratch.writeFile('output-schema.json', JSON.stringify(opts.outputSchema));
                    args.push('--output-schema', scratch.resolve('output-schema.json'));
                }
            }
            // The user's own context is already out: CODEX_HOME (config, global AGENTS.md, memories, rules)
            // is the mission's. What is left is the project's AGENTS.md, which the CLI reads from the cwd.
            if (opts.userContext === false && !opts.minimalContext)
                args.push('-c', 'project_doc_max_bytes=0');
            // exec-level options: they must come before the `resume` subcommand.
            if (opts.readOnlyTools) {
                // No shell, no write and no file read, whatever the agent's mode: the read-only sandbox
                // refuses `apply_patch`, and the two features ARE the shell tool (`exec_command`).
                args.push('--sandbox', 'read-only');
                for (const feature of READ_ONLY_DISABLED_FEATURES)
                    args.push('--disable', feature);
                args.push('-c', 'web_search=disabled');
            }
            else {
                args.push('--sandbox', runtime.permissions.sandboxLevelForPermissionMode(opts.cfg.permission_mode));
                args.push(...autoReviewArgs(opts.cfg.permission_mode));
                if (webSearchDisallowed(opts.cfg.disallowed_tools))
                    args.push('-c', 'web_search=disabled');
            }
            if (opts.cfg.model)
                args.push('--model', opts.cfg.model);
            if (opts.cfg.reasoningEffort)
                args.push('-c', `model_reasoning_effort=${opts.cfg.reasoningEffort}`);
            // `-` in place of the positional prompt: both `exec` and `exec resume`
            // then read the instructions from stdin, which the runner closes right
            // after writing (one-shot backend → `proc.stdin.end()`).
            if (opts.resumeSession) {
                // codex exec [opts] resume <id> - [-i FILE ...]
                args.push('resume', opts.resumeSession, STDIN_PROMPT);
            }
            else {
                // codex exec [opts] - [-i FILE ...]
                args.push(STDIN_PROMPT);
            }
            // `-i` AFTER the positional prompt: `exec`'s `-i` is variadic (<FILE>...)
            // and would swallow the prompt if it came first. One `-i <path>` repeated
            // per image works for both branches (variadic exec + single-value resume).
            // Codex (fresh and resume alike) then sees the image.
            for (const p of imagePaths)
                args.push('-i', p);
            const rmRules = opts.readOnlyTools ? null : fencedRmRules({
                permissionMode: opts.cfg.permission_mode,
                disallowedTools: opts.cfg.disallowed_tools,
                denyCommands: commandPolicy?.denyCommands,
            });
            return {
                ...(rmRules ? {
                    onFence: (fenced) => {
                        if (fenced)
                            scratch.writeFile(CODEX_RM_RULES_FILE, rmRules);
                    },
                } : {}),
                cmd: profile.cmd,
                args,
                cwd: opts.cfg.cwd,
                // CODEX_HOME first (per mission, non-negotiable), then the profile's env
                // — typically the key that the provider's `env_key` makes the CLI read.
                env: {
                    CODEX_HOME: scratch.path, ...profile.env, ...(apiKey ? { CODEX_API_KEY: apiKey } : {}),
                    // Blanked: an inherited key would override the account's sign-in.
                    ...(account ? { CODEX_API_KEY: '' } : {}),
                },
                // A resumed thread already holds the preamble from its first turn: sending it again
                // appended another ~5k-token copy on every follow-up (#316). Only what changed since
                // goes out, or the whole of it after a compaction, which can drop that first message:
                // the rollout says so. A resume that falls back to a fresh thread (rollout lost) is
                // relaunched with resumeSession null, so it gets the full preamble again. The replay
                // of a cut turn adds nothing to the instructions (#1367).
                initialStdin: opts.resumeSession
                    ? resumedTurnInput(opts.systemPrompt, opts.message, codexSentInstructions(scratch.path, opts.resumeSession), { replay })
                    : combineSystemAndUser(opts.systemPrompt, opts.message),
            };
        },
        session: {
            // The rollout lives in the per-mission CODEX_HOME: the next turn resumes the thread
            // (`exec resume`), a killed mission included — the daemon keeps the folder until its
            // retention purge (TIM-0111). Measured on codex-cli 0.159.0 (#607): a new process resumes
            // the thread after a clean exit and after a SIGTERM mid-turn, the killed turn's message
            // included. So a closed mission wakes in place, like grok's. Should the rollout be missing
            // all the same (purged, or a backend switch), `notFound` makes the orchestrator replay
            // that turn on a fresh thread and keeps the failure out of the circuit breaker.
            store: 'per-mission',
            resumable: true,
            /** `codex exec resume` exits within ~150 ms naming the thread it cannot find:
             *  `thread/resume failed: no rollout found for thread id <id> (code -32600)`. */
            notFound(stderr) {
                return /no rollout found for thread id/i.test(stderr);
            },
            /** A chat rewind forks the thread at the last kept turn through `codex app-server` (`rewind.js`). */
            rewind(ctx) {
                return rewindCodexThread(services.binary, ctx);
            },
            compact: {
                async run(ctx) {
                    if (!ctx?.scratch) {
                        throw new Error('codex native compaction requires a mission scratch directory');
                    }
                    const profile = ctx.profile;
                    const env = { ...(ctx.env ?? {}), ...(profile?.env ?? {}) };
                    let apiKey;
                    const account = profile ? services.account.of(profile) : undefined;
                    const accountAuth = account ? join(account.configDir, 'auth.json') : undefined;
                    if (account && !existsSync(accountAuth)) {
                        throw new Error(`The codex account "${account.name}" is not signed in yet: sign it in before running missions on it.`);
                    }
                    if (!profile?.providerConfig && !account) {
                        const auth = inspectCodexAuth(env);
                        if (!auth.ok)
                            throw new Error(auth.detail);
                        if (auth.source === 'environment')
                            apiKey = codexApiKey(env);
                    }
                    const useAuthFile = !apiKey && !profile?.providerConfig;
                    const authSrc = accountAuth ?? codexAuthPath(env);
                    let authSource = null;
                    if (useAuthFile && existsSync(authSrc)) {
                        const dest = join(ctx.scratch, 'auth.json');
                        const marker = join(ctx.scratch, AUTH_SOURCE_MARKER);
                        // No hard link here: the CLI refuses to persist a sign-in whose file has two.
                        authSource = exposeSignIn(authSrc, {
                            dest,
                            marker,
                            link: () => {
                                try { symlinkSync(realpathSync(authSrc), dest); return 'symlink'; }
                                catch { copyFileSync(authSrc, dest); return 'copy'; }
                            },
                            writeMarker: (source) => writeFileSync(marker, source, 'utf8'),
                        });
                    }
                    const spawnEnv = {
                        ...(ctx.env ?? {}),
                        CODEX_HOME: ctx.scratch,
                        ...(profile?.env ?? {}),
                        ...(apiKey ? { CODEX_API_KEY: apiKey } : {}),
                        ...(account ? { CODEX_API_KEY: '' } : {}),
                    };
                    try {
                        return await compactCodexThread(services.binary, { ...ctx, env: spawnEnv }, profile?.cmd ?? CODEX.binary.names[0]);
                    }
                    finally {
                        // The compaction's own model call may have refreshed the sign-in.
                        returnSignIn(ctx.scratch, authSource);
                    }
                },
            },
        },
        // `codex exec` is one-way: no approval round trip with a person during the turn. Rights
        // are frozen at spawn time by `--sandbox` (see sandboxLevelForPermissionMode) — no
        // Allow/Deny card, no classifier of Timon's. In `auto`, Codex's own reviewer decides what
        // the sandbox would block (`autoReviewArgs`), inside the CLI. The `timon_ask` MCP server is
        // still injected, but only for its forms (a question, the Kanban planner), not to
        // arbitrate a tool use.
        //
        // Codex's sandbox is bwrap on Linux and Seatbelt on macOS, and neither starts inside Timon's
        // mission fence (`bwrap: Failed to make / slave`, `sandbox_apply: Operation not permitted`,
        // codex-cli 0.167). A fenced launch runs `--sandbox danger-full-access`, and the fence applies
        // the level instead: `read-only` keeps the working tree read-only, `workspace-write` writable.
        // So under the fence, an `auto` mission keeps the network, writes the main repository's `.git`
        // from a worktree and its memory folder (all granted by the fence), and nothing of codex's own
        // "blocked by policy" remains. Unfenced (Windows, a fence switched off or missing), codex's
        // sandbox is the only limit: `sandboxToml` opens the network, the git folders (not on
        // Windows, see `workspaceWriteRoots`), the writable extra folders and the memory folder.
        //
        // Auto-review lives on the sandbox's refusals, so it only judges an unfenced `auto` mission.
        // Fenced, `danger-full-access` refuses nothing and the reviewer is never asked (measured on
        // codex-cli 0.169). Keeping `workspace-write` under the fence would not help: its sandbox
        // fails on every command there (exit 101), so every command, `ls` included, would wait for
        // the reviewer.
        //
        // `auto` is listed: Auto-review is the judge behind it (`autoReviewArgs`). An unset mode
        // resolves as `auto`, the `workspace-write` an agent with no mode always ran in here. It is
        // also unfenced-only: where the fence applies, the core withdraws it and runs `acceptEdits`.
        permission: {
            model: 'sandbox',
            supportedModes: [...CODEX_SUPPORTED_MODES],
            unfencedOnlyModes: [...CODEX_UNFENCED_ONLY_MODES],
            nestedSandbox: { level: { flag: '--sandbox', off: 'danger-full-access', readOnly: ['read-only'] } },
        },
        // A throttle or quota surfaces as `turn.failed`/`error`, normalised into a
        // `result:error` carrying a plain text message: never a window nor a
        // reopening time (see `rate-limit.ts`).
        limits: { reporting: 'textual' },
        mcp: { timon: true },
        // The models the CLI itself offers (`codex debug models`): the cache file below is only as fresh as
        // the person's own last `codex` run, and is never written on an API key sign-in.
        models: { discover: discoverModels },
        usage: {
            // `options.force`: a person's ↻ (`UsageProbeOptions`), which skips the cache and a cached failure.
            async probe(profile, options) {
                const force = options?.force === true;
                // A third-party provider shares the dialect but not the ChatGPT account's quota.
                const account = services.account.of(profile);
                if (account)
                    return getCodexAccountUsage(account.configDir, { force });
                if (profile.providerConfig || Object.keys(profile.env).length > 0)
                    return null;
                return getCodexUsage({ force });
            },
        },
        lifecycle: {
            /** Forgets what is held in memory for the mission. The per-mission folder (config.toml + rollout)
             *  is the daemon's: it outlives a kill, so the thread stays resumable (TIM-0111). */
            dispose(missionId) {
                const turn = turns.get(missionId);
                // Disposable launches skip enrichment and remove the home as soon as the process exits.
                if (turn?.minimalContext) returnSignIn(turn.home, turn.authSource);
                turns.delete(missionId);
            },
            /** A turn's `result` gains the context snapshot its summed usage cannot give: `context_tokens`
             *  (latest call) and the window the runtime reported, in the `modelUsage` shape the chat already
             *  reads — and the pictures `image_gen` wrote. */
            enrich(ev, missionId) {
                if (ev.type !== 'result')
                    return ev;
                const turn = turns.get(missionId);
                if (!turn)
                    return ev;
                turn.failed = ev.payload?.is_error === true;
                // The turn is over: a sign-in the CLI refreshed in the mission's copy goes back now,
                // before another mission or the host spends the refresh token it replaced.
                returnSignIn(turn.home, turn.authSource);
                const snap = codexContextSnapshot(turn.home);
                let media = [];
                try {
                    media = services.media.adoptSync(missionId, join(turn.home, 'generated_images'), turn.since);
                }
                catch (error) {
                    // A picture lost is not a turn lost.
                    log.warn(`codex: generated pictures could not be adopted (${error instanceof Error ? error.message : error})`);
                }
                if (!snap && media.length === 0)
                    return ev;
                const payload = ev.payload;
                return {
                    ...ev,
                    payload: {
                        ...payload,
                        ...(snap ? { context_tokens: snap.tokens } : {}),
                        ...(snap?.model && snap.window ? { modelUsage: { [snap.model]: { contextWindow: snap.window } } } : {}),
                        ...(media.length ? { generated_media: media } : {}),
                    },
                };
            },
        },
        declares: {
            binary: CODEX.binary,
            credentialDirs: CODEX.credentialDirs,
            credentialDirEnv: CODEX_CREDENTIAL_DIR_ENV,
            spans: 'stream-json',
            // No hosted connector: the agent only has the MCP servers TIMON declared in
            // the per-mission config.toml.
            hostedConnectors: false,
            /**
             * What a user-added profile may set on this provider (`LocalEnvPolicy`).
             *
             * `OPENAI_` is the family an OpenAI-compatible host reads. `BACKEND_` is
             * Timon's own: `providerConfig.envKey` must be UNIQUE per backend (the key is
             * granted `global`, so every backend's variable sits in the same environment),
             * hence the form files `BACKEND_<ID>_API_KEY`. Nothing on the machine reads
             * that family but the provider block we write for the CLI, which is what
             * makes it safe to open whole. `CODEX_HOME` is not here — it is where the CLI
             * reads its configuration, MCP servers included.
             */
            localEnv: { names: [], prefixes: ['OPENAI_', 'BACKEND_'], renameUnder: 'BACKEND_' },
            // codex nests MCP tools under `exec`, renamed `mcp__timon_browser__*`,
            // while its own web search sits at the top level: told only "the
            // `timon-browser` MCP tools", GPT opened pages with web search instead of
            // Timon's browser in most runs measured on codex-cli 0.159 (TODO #241).
            browserToolsHint: "- **Browser** = Timon's browser, NOT web search. Its tools are `mcp__timon_browser__*`; "
                + 'from `exec` call them as `tools.mcp__timon_browser__navigate_page({ url })`, then `take_snapshot`, '
                + '`click`, `fill`, `take_screenshot`. To go to, open, read, check or search a site, use them; your built-in '
                + 'web search (`web.run`, `open_page`) is not that browser and only finds pages. A browser error is reported '
                + 'as is, never worked around with web search.',
            // A local presence check, not a provider request or a token-expiry verdict.
            authStatus(env) {
                const report = inspectCodexAuth(env);
                return { ok: report.ok, detail: report.detail, signInCommand: report.ok ? null : 'codex login', path: report.path, source: report.source };
            },
            // The models the CLI lists for the signed-in account, read from the file it keeps beside its login.
            modelCache: { slugs: codexAccountSlugs, levels: codexAccountLevels, models: codexAccountModels },
            // The host's own sign-in can be kept by Timon too (`accounts.host`): signed in from the browser with
            // the accounts' driver, into a folder of Timon's, whose `auth.json` the base profile's missions then
            // link instead of `~/.codex`'s. No long-lived token: the ChatGPT sign-in refreshes itself.
            accounts: { login: codexLoginDriver, host: {} },
            // An endpoint that speaks the OpenAI Responses API is reached through this CLI.
            protocols: ['openai-responses'],
        },
    };
}
