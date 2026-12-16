// @ts-check
/**
 * Copilot CLI's own judge, assisted approval: a model reviews each command, path access and URL
 * fetch the allow rules do not cover, approves what it judges safe, and in prompt mode refuses the
 * rest with its reason, which goes back to the agent (`--assisted-approval`, documented at
 * https://docs.github.com/en/copilot/concepts/customizations/allowing-safe-commands). Timon's
 * `auto` is that judge, so `auto` is only offered on a CLI that has it.
 *
 * GitHub asks for Copilot CLI 1.0.104 or later. An older CLI has no such judge: `auto` is not
 * declared, and a launch that still receives it (before the first version check answered) runs the
 * workspace allowlist, the mode a provider without a judge runs by default (`acceptEdits`).
 *
 * @typedef {import('@timon-ai/sdk/provider').PermissionMode} PermissionMode
 * @typedef {import('@timon-ai/sdk/provider').ProviderServices} ProviderServices
 */

/** The oldest Copilot CLI whose assisted approval Timon drives. */
export const ASSISTED_APPROVAL_MIN_VERSION = '1.0.104';

/** Every mode, `auto` being Copilot's assisted approval. */
/** @type {readonly PermissionMode[]} */
export const MODES_WITH_JUDGE = Object.freeze(['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']);

/** A CLI without assisted approval: no `auto` to offer. */
/** @type {readonly PermissionMode[]} */
export const MODES_WITHOUT_JUDGE = Object.freeze(MODES_WITH_JUDGE.filter((mode) => mode !== 'auto'));

/**
 * A version check answered this long ago still holds. `copilot update` (the provider card's
 * button, or a terminal) can bring the judge mid-session: the next launch after this delay sees it.
 */
const VERSION_TTL_MS = 10 * 60 * 1000;

/** @param {string} version */
export function parseVersion(version) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Whether the Copilot CLI that prints `version` has assisted approval. An unreadable version
 * (not installed, an output we do not know) is not a verdict: the judge is assumed, and a CLI that
 * turns out not to know the option fails on its own terms.
 *
 * @param {string | null | undefined} version
 */
export function hasAssistedApproval(version) {
  const found = version ? parseVersion(version) : null;
  const min = /** @type {number[]} */ (parseVersion(ASSISTED_APPROVAL_MIN_VERSION));
  if (!found) return true;
  for (let i = 0; i < 3; i += 1) {
    if (found[i] !== min[i]) return (found[i] ?? 0) > (min[i] ?? 0);
  }
  return true;
}

/**
 * The installed CLI's judge, asked of `copilot --version` and kept `VERSION_TTL_MS`. `onChange`
 * hears every answer that differs from the previous one (the first included, when it says "no"),
 * so the plugin can declare the modes the CLI really has.
 *
 * @param {Pick<ProviderServices, 'binary'>} services
 * @param {{ onChange?: (available: boolean) => void, ttlMs?: number }} [options]
 */
export function createAssistedApprovalProbe(services, options = {}) {
  const ttl = options.ttlMs ?? VERSION_TTL_MS;
  /** @type {{ available: boolean, at: number } | null} */
  let last = null;
  /** @type {Promise<boolean> | null} */
  let inFlight = null;
  /** What was last reported; `true` until a check says otherwise, as the plugin first declares. */
  let reported = true;

  async function read() {
    let version = null;
    try {
      version = await services.binary.version('copilot');
    } catch {
      version = null;
    }
    return hasAssistedApproval(version);
  }

  /** @param {number} [now] */
  async function available(now = Date.now()) {
    if (last && now - last.at < ttl) return last.available;
    if (!inFlight) {
      inFlight = read().then((answer) => {
        last = { available: answer, at: Date.now() };
        inFlight = null;
        if (answer !== reported) {
          reported = answer;
          options.onChange?.(answer);
        }
        return answer;
      });
    }
    return inFlight;
  }

  return { available };
}
