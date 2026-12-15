// @ts-check
/**
 * Kimi Code (Moonshot's `kimi`, the TypeScript CLI that replaced the Python kimi-cli) as a row of the
 * daemon's ACP runtime (`docs/PROVIDERS-SDK.md` § 7.1, § 10.2): the protocol (session driver,
 * permissions through the Allow/Deny card and the classifier, the model probe) is the daemon's, what
 * Kimi Code needs beyond it is a field here. The program and the sign-in folder are its entry of the
 * manifest's `timon.provider.backends` (`manifest.js`).
 *
 * Read from the real agent, Kimi Code 0.27.0 (the version `minCliVersion` pins in `profile.js`):
 *  - `kimi acp` speaks the protocol; its only option is `--login`, so nothing about permissions can be
 *    passed at launch, and the session mode carries it all (`sessionModes`);
 *  - `initialize` announces `loadSession`, HTTP and SSE MCP servers, images and embedded context, and one
 *    auth method, `login`, of type `terminal` (`kimi login`, a device-code sign-in to the Kimi account);
 *  - without a sign-in, `session/new` answers -32000 "Authentication required". The data folder is
 *    `~/.kimi-code` (or `KIMI_CODE_HOME`): binary, `config.toml`, credentials, sessions, logs;
 *  - `session/new` announces no `modes` nor `models`: everything is a config option. `model` lists the
 *    account's models (`kimi-code/…`), hence the probe; `thinking` is a thought level with the one value
 *    `on`; `mode` offers `default` (asks before every edit and command), `plan` (read-only), `auto` and
 *    `yolo`. `session/set_config_option` switches both the mode and the model.
 *
 * @typedef {import('@timon-ai/sdk/provider').AcpAgentSpec} AcpAgentSpec
 * @typedef {import('@timon-ai/sdk/provider').PermissionMode} PermissionMode
 */
import { manifestBackend } from './manifest.js';

const KIMI_CODE = manifestBackend('kimi-code');

/**
 * The sign-in sentence. `kimi login` runs the device-code flow of the Kimi account and stores its token
 * under `~/.kimi-code` of the account that runs it: that must be the one Timon runs as. Timon never sees
 * the token, nor stores an API key.
 */
export const KIMI_SIGN_IN = 'run `kimi login` in a terminal on this machine, under the account that runs Timon, then send the message again';

/**
 * Kimi Code's own session mode for each Timon permission mode it is offered in (`KIMI_SUPPORTED_MODES`).
 *
 * `default` asks before every edit and every command: each comes to Timon as `session/request_permission`,
 * and the daemon's gate settles it by the mission's mode. That is how `acceptEdits` and `dontAsk` hold
 * without a Kimi mode of their own: in `acceptEdits` the gate lets edits inside the project through and
 * sends the rest to the card, in `dontAsk` it refuses what the mode does not pre-allow; an agent mode would
 * only approve more.
 *
 * `bypassPermissions` is `yolo`: Kimi approves routine edits and commands by itself and still asks before
 * sensitive actions, which the gate then allows.
 *
 * No `auto`. Kimi's `auto` (its documentation's "Never Ask", formerly Auto) is the fully unattended mode:
 * everything runs, sensitive files and dangerous commands included, and the documentation describes no
 * judge that blocks or asks when in doubt. Timon's Auto stands for such a judge, so it is not offered.
 */
export const KIMI_SESSION_MODES = Object.freeze({
  plan: 'plan',
  default: 'default',
  acceptEdits: 'default',
  dontAsk: 'default',
  bypassPermissions: 'yolo',
});

/**
 * The permission modes a Kimi Code agent is offered in (`PermissionStrategy.supportedModes`): an ACP row has
 * no field for them, the definition carries them (`index.js`). An agent left on `auto`, or given no mode,
 * runs in `acceptEdits`. A daemon one-shot (summary, title) is launched in `plan` (`summary.ts`), which maps
 * to Kimi's read-only `plan`: the transcript it reads may carry a prompt injection.
 *
 * @type {readonly PermissionMode[]}
 */
export const KIMI_SUPPORTED_MODES = Object.freeze(/** @type {PermissionMode[]} */ (['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions']));

/** @type {AcpAgentSpec} */
export const KIMI_CODE_AGENT = Object.freeze({
  id: 'kimi-code',
  args: ['acp'],
  // In `default` and `plan` Kimi Code sends `session/request_permission` for each edit and command.
  permissionsByAgent: false,
  sessionModes: KIMI_SESSION_MODES,
  // Which models an account offers is Kimi's to say. The probe leaves an empty session in Kimi's history.
  modelProbe: 'session-new',
  // No `authenticateWith`: `authenticate login` only checks the token `kimi login` stored and answers
  // -32000 without one; the sentence says how to get it.
  signIn: { byMethod: { login: KIMI_SIGN_IN }, fallback: KIMI_SIGN_IN },
  // `KIMI_CODE_NO_AUTO_UPDATE` is in the profile's `env` (`profile.js`): the model probe gets it too.
  binary: /** @type {NonNullable<typeof KIMI_CODE.binary>} */ (KIMI_CODE.binary),
  declares: { credentialDirs: KIMI_CODE.credentialDirs },
});
