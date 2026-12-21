/**
 * A plugin's profile on the official Responses provider (issue #243, TODO #1288).
 *
 * A third party's profile runs as third party: the subscription CLIs (`claude`, `codex`) are never
 * started for it (`launch-binary.ts`). That left a plugin no way to point the Codex CLI at a gateway
 * whose bearer token lives a few minutes, although the guide promised one. The narrow seam:
 *
 *  - the profile names a provider the release ships that serves the OpenAI Responses API
 *    (`declares.protocols` holds `openai-responses`), sets no command and no sign-in folder of its own,
 *    and declares the endpoint in `providerConfig` (`wireApi: 'responses'`);
 *  - its `env` is a FUNCTION, called at every launch, that returns the value of `providerConfig.envKey`
 *    and nothing else. That variable must be one the provider lets a user-added profile set
 *    (`localEnv`), like a backend file's;
 *  - the official provider keeps everything else: the launch line, the program, its identity check.
 *
 * What does NOT move: the profile stays third party for every other question (the mission's Timon
 * token, the vault slice, the account sign-ins, `ctx.host.exec` and its denylist), its missions keep
 * no sign-in folder, and the daemon's one-shot tasks never run on it.
 *
 * Pure checks here; the registry holds the state.
 */
import type { BackendProfile, RegisteredProfile } from './types.js';

/** The protocol a provider must declare for a plugin's profile to ride on it this way. */
export const MANAGED_PROFILE_PROTOCOL = 'openai-responses';

/** The CLI-side provider id is written unquoted as a TOML table key (`[model_providers.<id>]`). */
const PROVIDER_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A control character has no place in a label or a URL, and would be one more thing to escape in a config file.
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function httpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048 || CONTROL_RE.test(value)) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Why `profile`, which sets no command of its own, cannot be a managed Responses profile, in the order
 * a plugin author fixes them; empty when it can. Names fields, never a value. (A profile with its own
 * command runs that command, held to the operator's allowlist: it is not asked.)
 */
export function managedProfileProblems(profile: RegisteredProfile): string[] {
  const problems = responsesProfileProblems(profile);
  if (typeof profile.env !== 'function') {
    problems.push('its `env` is not a function: the token comes from a resolver called at every launch');
  }
  return problems;
}

/**
 * The same question for an entry of a signed provider pack, which has no code. Its `env` is data: the
 * one variable a resolver reads from the pack's own secret setting is named by `settingEnvKeys` (the
 * pack loader binds it, so it is not in `profile.env`). It qualifies when that is exactly
 * `providerConfig.envKey`, and the entry carries no literal or vault reference besides.
 */
export function packManagedProblems(profile: BackendProfile, settingEnvKeys: readonly string[]): string[] {
  const problems = responsesProfileProblems(profile);
  const config: unknown = profile.providerConfig;
  const envKey = config !== null && typeof config === 'object' ? (config as Record<string, unknown>).envKey : undefined;
  if (settingEnvKeys.length === 0) {
    problems.push('its `env` binds no secret setting: the token must come from a `{ "setting": … }` reference to one of the pack\'s secret settings');
  } else if (typeof envKey === 'string' && (settingEnvKeys.length !== 1 || settingEnvKeys[0] !== envKey)) {
    problems.push('its `env` must bind exactly one secret setting, under the name `providerConfig.envKey`');
  }
  if (Object.keys(profile.env ?? {}).length > 0) {
    problems.push('its `env` carries a literal or a vault reference besides the secret setting: a Responses profile receives only the token it declares');
  }
  return problems;
}

/** What a managed Responses profile shares whoever brings it: the endpoint and the missing sign-in folder. */
function responsesProfileProblems(profile: Partial<Pick<BackendProfile, 'credentialDirs' | 'providerConfig'>>): string[] {
  const problems: string[] = [];
  if (profile.credentialDirs !== undefined) problems.push('it sets `credentialDirs`: its missions keep no sign-in folder');
  const config: unknown = profile.providerConfig;
  if (config === undefined || config === null || typeof config !== 'object') {
    problems.push('it declares no `providerConfig` (the Responses endpoint)');
  } else {
    const { id, name, baseUrl, envKey, wireApi } = config as Record<string, unknown>;
    if (typeof id !== 'string' || !PROVIDER_ID_RE.test(id)) problems.push('`providerConfig.id` must be 1 to 40 letters, digits, `-` or `_`');
    if (typeof name !== 'string' || name.length === 0 || name.length > 80 || CONTROL_RE.test(name)) {
      problems.push('`providerConfig.name` must be a label of 1 to 80 characters');
    }
    if (!httpUrl(baseUrl)) problems.push('`providerConfig.baseUrl` must be an http(s) URL');
    if (typeof envKey !== 'string' || !ENV_KEY_RE.test(envKey)) problems.push('`providerConfig.envKey` must be a variable name');
    if (wireApi !== 'responses') problems.push('`providerConfig.wireApi` must be `\'responses\'`');
  }
  return problems;
}

/**
 * The diagnostic of a plugin's profile that would launch `program`, which a plugin may never run, and
 * that is not a managed Responses profile.
 */
export function unsupportedProfileReason(profileId: string, dialectId: string, program: string, problems: readonly string[]): string {
  return `profile \`${profileId}\` cannot launch: on the \`${dialectId}\` provider it would run \`${program}\`, which a plugin's `
    + 'profile never runs. The one supported case is a profile on a provider that serves the OpenAI Responses API, whose '
    + '`env` function returns only the token named by `providerConfig.envKey`; this profile does not qualify because '
    + `${problems.join('; ')}`;
}

/**
 * The same diagnostic for a pack entry. A pack has no `env` function, and the Anthropic path (Claude
 * Code on a pack's endpoint) does not exist: the entry stays inactive with this reason rather than
 * being offered and failing at every mission.
 */
export function unsupportedPackProfileReason(profileId: string, dialectId: string, program: string, problems: readonly string[]): string {
  return `provider pack profile \`${profileId}\` cannot launch: on the \`${dialectId}\` provider it would run \`${program}\`, which a plugin's `
    + 'profile never runs. A pack can use a provider that serves the OpenAI Responses API (the `codex` provider), with `providerConfig` '
    + 'and its token in one secret setting named by `providerConfig.envKey`; '
    + (problems.length ? `this profile does not qualify because ${problems.join('; ')}` : 'this profile does not qualify')
    + '. A profile for another provider, such as an Anthropic endpoint, is added from Settings → Providers instead.';
}

/**
 * The checks that need the live provider, run when the registry activates the profile: it serves the
 * Responses API and lets a profile set `envKey`. `envReason` is the provider's `localEnv` verdict.
 */
export function managedDialectReason(
  dialectId: string, official: boolean, protocols: readonly string[] | undefined, envReason: string | null,
): string | null {
  if (!official) return `the \`${dialectId}\` provider is not one the release ships: a plugin's Responses profile rides only on an official one`;
  if (!protocols?.includes(MANAGED_PROFILE_PROTOCOL)) {
    return `the \`${dialectId}\` provider does not serve the OpenAI Responses API: a plugin's profile cannot ride on it`;
  }
  return envReason;
}

/**
 * What a managed profile's resolver may hand back: exactly `envKey`, a non-empty string. The reason
 * names the declared variable only, never a key the plugin returned (it could be anything).
 */
export function managedEnvReason(provided: Readonly<Record<string, string>>, envKey: string): string | null {
  const keys = Object.keys(provided);
  if (keys.some((key) => key !== envKey)) {
    return `credential resolver returned a variable other than \`${envKey}\`: a Responses profile on an official provider receives only the token it declares`;
  }
  if (!provided[envKey]) return `credential resolver did not return \`${envKey}\``;
  return null;
}
