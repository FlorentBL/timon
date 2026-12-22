// @ts-check
/**
 * Qwen Code as a row of the daemon's ACP runtime (`docs/PROVIDERS-SDK.md` § 7.1, § 10.2): the
 * protocol (session driver, permissions through the Allow/Deny card and the classifier, the model
 * probe) is the daemon's, what Qwen Code needs beyond it is a field here. The program and the
 * sign-in folder are its entry of the manifest's `timon.provider.backends` (`manifest.js`).
 *
 * Verified against the real agent, Qwen Code 0.28.4 (the version `minCliVersion` pins in
 * `profile.js`), on a throwaway home and a local stand-in for the model endpoint:
 *  - `qwen --acp` speaks the protocol (`--experimental-acp` was its older name);
 *  - `initialize` announces one auth method, `openai` (an `OPENAI_API_KEY`, billed by the token), and
 *    nothing for Qwen OAuth or the Coding Plan: those are set up inside `qwen` itself, with `/auth`.
 *    Without a sign-in, `session/new` answers -32000 ("Use /auth to sign in or configure a model");
 *  - `session/new` lists the account's models (`models.availableModels`), hence the probe;
 *  - it opens a session in its own `auto` approval mode, where its own classifier decides what to
 *    run without asking, or in whatever mode `tools.approvalMode` of the user's `~/.qwen/settings.json`
 *    names (`yolo` runs every tool unasked). `--approval-mode <mode>` wins over that setting, and in
 *    `default` every edit and every shell command comes to Timon as `session/request_permission`;
 *  - `session/new` announces the modes `plan`, `default`, `auto-edit`, `auto` and `yolo`;
 *  - it also sends a request of its own, `craft/drainMidTurnQueue`, after a tool call: answered
 *    "method not found", the turn goes on.
 *
 * @typedef {import('@timon-ai/sdk/provider').AcpAgentSpec} AcpAgentSpec
 * @typedef {import('@timon-ai/sdk/provider').BuildSpawnOpts} BuildSpawnOpts
 */
import { manifestBackend } from './manifest.js';

const QWEN = manifestBackend('qwen');

/**
 * The sign-in sentence. Never `qwen auth`: that subcommand was removed. `/auth` inside `qwen` offers
 * Qwen OAuth (a chat.qwen.ai plan) and the plans billed by the month (Coding Plan, Token Plan), and
 * also API keys billed by the token, which the person picks or not; Timon never stores any of them.
 */
export const QWEN_SIGN_IN = 'run `qwen` in a terminal on this machine, type `/auth` and sign in with Qwen OAuth or a Coding Plan key, then retry';

/**
 * Qwen Code's own approval mode for each Timon permission mode, both at launch (`--approval-mode`) and as
 * the session mode (`sessionModes`), so that the two never disagree.
 *
 * `auto` is Qwen Code's native judge (docs, "Auto Mode"): reads and edits inside the workspace pass
 * unasked; a shell command, a web fetch, an MCP tool or an edit outside the workspace goes to an LLM
 * classifier that blocks when in doubt. A block fails the tool call with its reason, for the model; the
 * third block in a row, or a classifier that cannot be reached twice, falls back to a manual approval,
 * which reaches Timon as `session/request_permission` and is settled by the daemon's gate like any other.
 *
 * `dontAsk` opens in `default`: every edit and command then asks, and the gate refuses what the mode
 * does not pre-allow; an agent mode would only approve more.
 */
const APPROVAL_MODES = Object.freeze({
  plan: 'plan',
  default: 'default',
  acceptEdits: 'auto-edit',
  auto: 'auto',
  dontAsk: 'default',
  bypassPermissions: 'yolo',
});

/** The sandbox names a mode may still be stored as, read as the mode they mean (as the daemon reads them). */
const SANDBOX_NAMES = Object.freeze({
  'read-only': 'plan',
  'workspace-write': 'auto',
  'danger-full-access': 'bypassPermissions',
});

/**
 * The approval mode a launch opens in. No permission mode set = `default`: every edit and command
 * reaches Timon. A value Timon does not know = `plan`, never higher, as everywhere a mode is resolved.
 * A daemon one-shot (summary, title) is always `plan`: the transcript it reads may carry a prompt
 * injection, and Qwen Code's judge would run what it finds safe without asking anyone.
 *
 * @param {BuildSpawnOpts} spawn
 * @returns {string}
 */
export function qwenApprovalMode(spawn) {
  if (spawn.oneShot === true) return 'plan';
  const mode = spawn.cfg.permission_mode;
  if (mode === undefined || mode === null || mode === '') return 'default';
  const canonical = Object.hasOwn(SANDBOX_NAMES, mode) ? SANDBOX_NAMES[/** @type {keyof typeof SANDBOX_NAMES} */ (mode)] : mode;
  return Object.hasOwn(APPROVAL_MODES, canonical) ? APPROVAL_MODES[/** @type {keyof typeof APPROVAL_MODES} */ (canonical)] : 'plan';
}

/** @type {AcpAgentSpec} */
export const QWEN_AGENT = Object.freeze({
  id: 'qwen',
  // The approval mode always comes with the launch (`launchArgs`): left out, a `yolo` in the user's
  // `tools.approvalMode` would run every tool unasked.
  args: ['--acp'],
  launchArgs: (spawn) => ['--approval-mode', qwenApprovalMode(spawn)],
  permissionsByAgent: false,
  // The same table as the session mode, should a session reopen in another one (`session/load`).
  sessionModes: APPROVAL_MODES,
  modelProbe: 'session-new',
  // No `authenticateWith`: the one method announced is the per-token API key.
  signIn: { byMethod: { openai: QWEN_SIGN_IN }, fallback: QWEN_SIGN_IN },
  // Qwen Code takes `McpServerHttp` entries: affirm it rather than wait for the announcement, so the
  // user's remote servers reach it (and a stdio server may run behind the daemon's relay).
  mcpHttp: 'always',
  binary: /** @type {NonNullable<typeof QWEN.binary>} */ (QWEN.binary),
  declares: { credentialDirs: QWEN.credentialDirs },
});
