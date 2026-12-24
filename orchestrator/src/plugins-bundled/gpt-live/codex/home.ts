/**
 * The private `CODEX_HOME` of one voice call: the sign-in of the account the
 * caller's Codex missions run on, a configuration with every tool off, and an
 * empty working folder. Nothing of the user's own Codex setup (MCP servers,
 * plugins, hooks, AGENTS.md) is in it.
 *
 * `auth.json` is a link to the account's file, a copy where no link can be
 * made. The CLI saves a refreshed sign-in by renaming a new file over it, which
 * leaves the account with a spent token: a newer file is written back, as the
 * Codex provider does for its missions. The provider offers no hook to prepare
 * such a home for a process that is not a mission, hence this smaller copy of
 * the rule.
 */
import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { accountConfigDir } from '../../../backends/accounts.js';
import { resolveLaunchBackend } from '../../../backends/account-launch.js';
import { getHostSignIn, hostSignInDir } from '../../../backends/host-sign-in.js';
import { ensurePrivateDir } from '../../../host/private-dir.js';

const AUTH_FILE = 'auth.json';
/** Where the sign-in came from, so a folder left by a crash can give it back. */
const SOURCE_MARKER = '.timon-auth-source';
const MAX_AUTH_BYTES = 1024 * 1024;

const AuthJson = z.object({
  auth_mode: z.string().nullable().optional(),
  tokens: z.object({ access_token: z.string().min(1) }).passthrough().nullable().optional(),
  last_refresh: z.string().nullable().optional(),
}).passthrough();

/**
 * The `auth.json` of the subscription the caller's Codex missions run on: their
 * account, the host sign-in Timon keeps, else the CLI's own. Throws the
 * account's refusal (`BackendAccountError`), never falls back on another one.
 */
export function codexAuthFile(userId: string | null): string {
  const launch = resolveLaunchBackend('codex', userId);
  const dir = launch.account ? accountConfigDir(launch.account.id)
    : getHostSignIn('codex') ? hostSignInDir('codex')
      : resolve(process.env.CODEX_AUTH_DIR || join(homedir(), '.codex'));
  return join(dir, AUTH_FILE);
}

function readAuth(path: string): { bytes: Buffer; json: z.infer<typeof AuthJson> } | null {
  try {
    const bytes = readFileSync(path);
    if (bytes.length === 0 || bytes.length > MAX_AUTH_BYTES) return null;
    const parsed = AuthJson.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success ? { bytes, json: parsed.data } : null;
  } catch {
    return null;
  }
}

/** A ChatGPT sign-in is stored in this file. Its values are never read out. */
export function isChatGptSignIn(authFile: string): boolean {
  const auth = readAuth(authFile);
  return !!auth && auth.json.auth_mode !== 'apikey' && !!auth.json.tokens;
}

/** Every tool off, nothing remembered. `shell_tool` and the rest that must
 *  never be on are `--disable` arguments too (`calls.ts`). */
const CONFIG_TOML = [
  'cli_auth_credentials_store = "file"',
  'forced_login_method = "chatgpt"',
  'project_doc_max_bytes = 0',
  'web_search = "disabled"',
  'approval_policy = "never"',
  'sandbox_mode = "read-only"',
  '[agents]',
  'enabled = false',
  '[features]',
  'goals = false',
  'hooks = false',
  'computer_use = false',
  'browser_use = false',
  'browser_use_external = false',
  'browser_use_full_cdp_access = false',
  'in_app_browser = false',
  'remote_plugin = false',
  'skill_mcp_dependency_install = false',
  'tool_suggest = false',
  'daemon_auto_start = false',
  '[memories]',
  'use_memories = false',
  'generate_memories = false',
  '[history]',
  'persistence = "none"',
  '',
].join('\n');

export type VoiceHome = { dir: string; work: string };

export function createVoiceHome(root: string, authFile: string): VoiceHome {
  ensurePrivateDir(root);
  const dir = ensurePrivateDir(join(root, randomUUID()));
  const work = join(dir, 'work');
  mkdirSync(work, { mode: 0o700 });
  writeFileSync(join(dir, 'config.toml'), CONFIG_TOML, { mode: 0o600 });
  const source = realpathSync(authFile);
  writeFileSync(join(dir, SOURCE_MARKER), source, { mode: 0o600 });
  const dest = join(dir, AUTH_FILE);
  try {
    symlinkSync(source, dest, 'file');
  } catch {
    // Windows without the symbolic-link privilege. Never a hard link: the CLI
    // refuses to save a sign-in that has more than one.
    copyFileSync(source, dest);
    chmodSync(dest, 0o600);
  }
  return { dir, work };
}

/** Gives a sign-in the CLI refreshed back to its account. `false`: it could not be written. */
export function returnRefreshedAuth(dir: string): boolean {
  let source: string;
  try {
    source = readFileSync(join(dir, SOURCE_MARKER), 'utf8');
    const mine = lstatSync(join(dir, AUTH_FILE));
    // Still the link, or gone: the account's file is the one that was written.
    if (mine.isSymbolicLink() || !mine.isFile()) return true;
  } catch {
    return true;
  }
  const dest = join(dir, AUTH_FILE);
  const mine = readAuth(dest);
  const theirs = readAuth(source);
  // No source any more means a sign-out since: nothing is brought back.
  if (!mine || !theirs || mine.bytes.equals(theirs.bytes)) return true;
  const mineAt = Date.parse(mine.json.last_refresh ?? '');
  const theirsAt = Date.parse(theirs.json.last_refresh ?? '');
  const newer = Number.isFinite(mineAt) && Number.isFinite(theirsAt)
    ? mineAt > theirsAt
    : statSync(dest).mtimeMs > statSync(source).mtimeMs;
  if (!newer) return true;
  const temporary = `${source}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, mine.bytes, { mode: 0o600 });
    renameSync(temporary, source);
    return true;
  } catch {
    rmSync(temporary, { force: true });
    return false;
  }
}

/** Removes a call's folder. One holding a sign-in it could not give back stays. */
export function removeVoiceHome(dir: string): void {
  if (!returnRefreshedAuth(dir)) {
    console.warn('[gpt-live] a refreshed Codex sign-in could not be written back, its folder is kept');
    return;
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    console.warn(`[gpt-live] could not remove a voice folder: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
}

/** Folders a daemon that died mid-call left behind. */
export function sweepVoiceHomes(root: string): void {
  let names: string[];
  try { names = readdirSync(root); } catch { return; }
  for (const name of names) removeVoiceHome(join(root, name));
}
