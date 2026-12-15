/**
 * Which missions run confined because of WHO they act for (multi-user audit of
 * 13/12/2026, P0 "before giving the right to launch a mission").
 *
 * Every mission runs under the daemon's OS account, whoever started it. On a
 * single-account install the person who starts it IS the operator: what the
 * fence lets it reach is a choice they made about their own machine. On an
 * install with several accounts it is not: an Employee who may start missions
 * would otherwise read what the operator's account can read, through the CLI's
 * shell, whatever their Timon permissions say.
 *
 * So a mission whose owner is an account the operator did not trust runs
 * CONFINED (`FenceTarget.confined`, `host/isolation.ts`):
 * - inside the fence whatever `host.isolation.filesystem` says, and refused
 *   where this machine cannot apply it, or applies it only partly
 *   (`confinementGuaranteeProblem`): never a silent fallback to an unfenced launch;
 * - with the strict fence of a guarded mission even in full access: no Unix
 *   socket (Docker, ssh-agent and the session bus act outside the fence), no
 *   credential folder;
 * - with the user's home closed but for its working folder, its repository,
 *   its extra folders and where its CLI and runtime are installed
 *   (`confinedToolchain`), and the folders of the other projects closed;
 * - on a subscription account, never on the host CLI's own folder
 *   (`~/.claude`…), which holds the operator's sign-in and conversations.
 *
 * Trusted, and so launched as before: a superadmin, a plugin's job (the plugin
 * is part of the daemon), a mission with no owner (single-account installs and
 * the daemon's own work), and every account when the operator set
 * `host.isolation.accounts` to `trusted` in the configuration file, which a
 * mission can neither read nor write.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { TimonConfig } from './config/schema.js';
import type { FenceMechanism } from './host/types.js';

export type ConfinementReason =
  /** No owner: the daemon's own work, or an install that never had accounts. */
  | 'no-owner'
  /** `plugin:<id>` owns what a plugin's job starts: the plugin runs inside the daemon. */
  | 'plugin'
  | 'trusted-by-config'
  | 'superadmin'
  /** An account the operator did not trust. */
  | 'account'
  /** An owner id no account answers to: confined, never trusted by default. */
  | 'unknown-account';

export type AccountConfinement = { readonly confined: boolean; readonly reason: ConfinementReason };

/** What the decision reads of an account: only whether it is a superadmin. */
export type ConfinementAccount = { readonly is_superadmin: boolean };

/** `plugin:<id>`, the owner of a plugin's job (`users/api-tokens.ts`, `PLUGIN_OWNER_PREFIX`). */
const PLUGIN_OWNER = /^plugin:/;

/**
 * Whether a mission owned by `ownerUserId` runs confined. Fails closed: an
 * owner no account answers to is confined.
 */
export function accountConfinement(
  ownerUserId: string | null | undefined,
  cfg: Pick<TimonConfig, 'host'>,
  findAccount: (id: string) => ConfinementAccount | undefined,
): AccountConfinement {
  if (!ownerUserId) return { confined: false, reason: 'no-owner' };
  if (PLUGIN_OWNER.test(ownerUserId)) return { confined: false, reason: 'plugin' };
  if (cfg.host.isolation.accounts === 'trusted') return { confined: false, reason: 'trusted-by-config' };
  const account = findAccount(ownerUserId);
  if (!account) return { confined: true, reason: 'unknown-account' };
  if (account.is_superadmin) return { confined: false, reason: 'superadmin' };
  return { confined: true, reason: 'account' };
}

/**
 * Landlock ABI from which a fenced mission cannot truncate a file it may only
 * read (kernel 6.2). Below it, a confined mission could empty the operator's
 * files, other projects included, without reading them.
 */
export const CONFINED_LANDLOCK_MIN_ABI = 3;

/** Landlock ABI from which signals to processes outside the fence are refused (kernel 6.12). */
export const LANDLOCK_SIGNAL_SCOPE_ABI = 6;

/**
 * Why the fence this machine applies does not hold for a confined mission, or
 * `null` when it does. What it requires: no file outside the policy can be
 * read, written or emptied. What it does not require, and the documentation
 * says: signals (Landlock before ABI 6, Seatbelt) and the network.
 *
 * The namespace fence of a Linux kernel without Landlock reports ABI 0 under
 * the `landlock` mechanism: it is refused with its own cause, not as a Landlock
 * ABI 0, until it has been qualified on a real kernel for other accounts.
 */
export function confinementGuaranteeProblem(mechanism: FenceMechanism, abi: number, fallback?: 'namespaces'): string | null {
  if (fallback === 'namespaces') {
    return 'this kernel has no Landlock, and the namespace fence Timon uses instead is not qualified for other accounts\' missions yet';
  }
  if (mechanism === 'landlock' && abi < CONFINED_LANDLOCK_MIN_ABI) {
    return `the kernel's Landlock ABI ${abi} lets a mission empty files it may only read (ABI ${CONFINED_LANDLOCK_MIN_ABI}, Linux 6.2, is required)`;
  }
  return null;
}

/**
 * What a confined mission still has open on this machine, one English line
 * each, for the doctor and the Security settings: the limits the operator
 * accepts by letting other accounts start missions.
 */
export function confinementLimits(platform: NodeJS.Platform, mechanism: FenceMechanism | null, abi: number): string[] {
  const limits = [
    'network: a confined mission reaches the internet, the local network and Timon\'s interface, where it acts with its account\'s permissions.',
    'shared temporary folders: /tmp and the per-user temporary folder stay readable and writable by every mission.',
    'the system: files outside the home folder that every account of the machine may read stay readable.',
  ];
  if (mechanism === 'landlock' && abi < LANDLOCK_SIGNAL_SCOPE_ABI) {
    limits.push(`signals: with Landlock ABI ${abi}, a confined mission can signal (stop) other processes of the OS account (ABI ${LANDLOCK_SIGNAL_SCOPE_ABI}, Linux 6.12, confines them).`);
  }
  if (platform === 'darwin') {
    limits.push('signals and system services: on macOS a confined mission can signal other processes of the OS account and ask the login keychain for an item it holds.');
  }
  return limits;
}

/**
 * Folders below the home that hold many unrelated programs' data: an install
 * root found there is narrowed to the program's own folder.
 */
const WIDE_HOME_FOLDERS: readonly string[] = Object.freeze([
  '.local', join('.local', 'share'), join('.local', 'lib'), '.config', '.cache',
  'Library', join('Library', 'Application Support'),
  'AppData', join('AppData', 'Local'), join('AppData', 'Roaming'),
]);

/** `parent` is `child` or contains it. */
function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The folder a program installed under `home` runs from, as narrow as it can
 * be found: the npm prefix of a global npm package (`<prefix>/lib/node_modules/<pkg>`),
 * the prefix of a `<prefix>/bin/<program>`, else the program's folder. Never
 * the home itself nor one of `WIDE_HOME_FOLDERS`: there it falls back to the
 * package's folder, then to the file itself.
 */
export function homeInstallRoot(file: string, home: string): string {
  const rel = relative(home, file).split(sep);
  const wide = (path: string): boolean => {
    const r = relative(home, path);
    return r === '' || WIDE_HOME_FOLDERS.includes(r);
  };
  const modules = rel.indexOf('node_modules');
  if (modules > 0) {
    const prefix = join(home, ...rel.slice(0, rel[modules - 1] === 'lib' ? modules - 1 : modules));
    if (!wide(prefix)) return prefix;
    const pkgEnd = rel[modules + 1]?.startsWith('@') ? modules + 3 : modules + 2;
    return join(home, ...rel.slice(0, Math.min(pkgEnd, rel.length - 1)));
  }
  const folder = dirname(file);
  if (basename(folder) === 'bin' && !wide(dirname(folder))) return dirname(folder);
  return wide(folder) ? file : folder;
}

/** The user's git settings: a commit made in the mission needs the author they set. */
const GIT_SETTINGS: readonly string[] = Object.freeze(['.gitconfig', join('.config', 'git')]);

/**
 * What a confined mission may still read and run of the home folder, besides
 * its own folders: where the programs it is started with are installed (the
 * CLI, the `node` that runs it), each resolved through its links, and the
 * user's git settings. Paths outside the home need nothing (the system stays
 * readable) and are left out, as are paths that do not exist. Pure but for
 * `realpath`, injected by the tests.
 */
export function confinedToolchain(input: {
  home: string;
  programs: ReadonlyArray<string | null | undefined>;
  realpath?: (path: string) => string;
}): string[] {
  const realpath = input.realpath ?? ((path: string) => realpathSync.native(path));
  const resolveLinks = (path: string): string | null => {
    try {
      return realpath(path);
    } catch {
      return null;
    }
  };
  const home = resolveLinks(resolve(input.home)) ?? resolve(input.home);
  const out = new Set<string>();
  for (const program of input.programs) {
    if (!program || !isAbsolute(program)) continue;
    // The link's own folder too: a CLI may start its siblings by the name it was started with.
    for (const path of [resolve(program), resolveLinks(resolve(program))]) {
      if (path === null || !within(home, path) || path === home) continue;
      out.add(homeInstallRoot(path, home));
    }
  }
  for (const entry of GIT_SETTINGS) {
    const path = resolveLinks(join(home, entry));
    if (path !== null && within(home, path) && path !== home) out.add(path);
  }
  return [...out];
}
