/**
 * The Google "agents" OAuth client a package ships with
 * (docs: orchestrator/src/plugins-bundled/google-connector/client.ts).
 *
 * The official pair is never committed: Google's API terms ask us to keep our
 * client credentials to ourselves, and a fork reusing them would act under
 * Timon's verified brand and quota. A build gets it through two environment
 * variables (a CI secret, or the maintainers' vault), writes it to a
 * git-ignored file beside the connector's source, and the daemon release
 * stages that file into its signed `dist/`, where the connector reads it after
 * the environment and the config file. No pair: the build goes on, and the
 * connector is hidden altogether, its row, its page and `ctx.google` alike (a
 * fork brings its own client through `google.agentClient`).
 *
 * The build variables are not the connector's own runtime variables on
 * purpose: a maintainer whose shell carries the dev pair for a daemon run from
 * source must not ship it in a package by accident.
 *
 * No value is ever printed nor quoted in an error. Pure node, no dependency.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const GOOGLE_AGENT_CLIENT_ENV = Object.freeze({
  clientId: 'TIMON_BUILD_GOOGLE_AGENT_CLIENT_ID',
  clientSecret: 'TIMON_BUILD_GOOGLE_AGENT_CLIENT_SECRET',
});

export const GOOGLE_AGENT_CLIENT_FILE = 'agent-client.generated.json';
/** Under orchestrator/: where the build writes it (git-ignored). */
export const GOOGLE_AGENT_CLIENT_SOURCE = ['src', 'plugins-bundled', 'google-connector', GOOGLE_AGENT_CLIENT_FILE];
/** Under the daemon release: beside the compiled client.js, which resolves it from its own URL. */
export const GOOGLE_AGENT_CLIENT_STAGED = ['dist', 'plugins-bundled', 'google-connector', GOOGLE_AGENT_CLIENT_FILE];

// Shapes only, so that a value pasted in the wrong variable (the secret in the
// id, a stray quote or newline) stops the build instead of shipping a client
// Google refuses.
const CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^[A-Za-z0-9_-]{16,}$/;

export function googleAgentClientSource(orchestratorDir) {
  return join(orchestratorDir, ...GOOGLE_AGENT_CLIENT_SOURCE);
}

/** Throws, naming the field and never its value, unless `pair` is a usable client. */
export function checkGoogleAgentClient(pair, origin) {
  if (!pair || typeof pair !== 'object' || Array.isArray(pair)) throw new Error(`${origin}: not a Google client pair`);
  if (typeof pair.clientId !== 'string' || !CLIENT_ID.test(pair.clientId)) throw new Error(`${origin}: the client id is not a Google OAuth client id (<number>-<id>.apps.googleusercontent.com)`);
  if (typeof pair.clientSecret !== 'string' || !CLIENT_SECRET.test(pair.clientSecret)) throw new Error(`${origin}: the client secret is not a Google client secret`);
  return { clientId: pair.clientId, clientSecret: pair.clientSecret };
}

/**
 * The pair the build environment gives, or null when it gives none. An empty
 * variable counts as unset: a workflow passes an empty string for a secret its
 * environment does not hold (a nightly). Half a pair is a mistake, not "none".
 */
export function googleAgentClientFromEnv(env) {
  const clientId = env[GOOGLE_AGENT_CLIENT_ENV.clientId]?.trim() ?? '';
  const clientSecret = env[GOOGLE_AGENT_CLIENT_ENV.clientSecret]?.trim() ?? '';
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) throw new Error(`${GOOGLE_AGENT_CLIENT_ENV.clientId} and ${GOOGLE_AGENT_CLIENT_ENV.clientSecret} go together: set both or neither`);
  return checkGoogleAgentClient({ clientId, clientSecret }, 'the build\'s Google agent client');
}

/**
 * Makes the checkout's generated file match this build: written (owner-only)
 * when it has a pair, removed when it has none, so a reused build worktree
 * never ships the pair of an earlier run. Returns what it did.
 */
export function syncGoogleAgentClient(orchestratorDir, pair) {
  const file = googleAgentClientSource(orchestratorDir);
  if (!pair) {
    const existed = existsSync(file);
    rmSync(file, { force: true });
    return existed ? 'removed' : 'none';
  }
  const checked = checkGoogleAgentClient(pair, 'the build\'s Google agent client');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(checked, null, 2) + '\n', { mode: 0o600 });
  // writeFileSync keeps the mode of a file that already existed.
  chmodSync(file, 0o600);
  return 'written';
}

/**
 * Copies the checkout's generated file into the daemon release, where
 * `sealTree` signs it with the rest of `dist/`. Checked first: a malformed
 * file would be shipped, then ignored by the connector at every start.
 * Returns whether the release carries a pair.
 */
export function stageGoogleAgentClient(stage, orchestratorDir) {
  const source = googleAgentClientSource(orchestratorDir);
  if (!existsSync(source)) return false;
  let parsed;
  // The parser's message may quote the file, secret included.
  try { parsed = JSON.parse(readFileSync(source, 'utf8')); } catch { throw new Error(`${GOOGLE_AGENT_CLIENT_FILE} is not valid JSON`); }
  checkGoogleAgentClient(parsed, GOOGLE_AGENT_CLIENT_FILE);
  const target = join(stage, ...GOOGLE_AGENT_CLIENT_STAGED);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  return true;
}
