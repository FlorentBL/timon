/**
 * `subagent_run` with `tools: "read"`: which folder a caller may hand to a
 * subagent, and how its launch is held to reading that folder.
 *
 * Three layers, none of them trusted alone:
 *  - the folder is resolved on disk (links followed) and must lie in the
 *    caller's own folders, away from Timon's home and the credential folders;
 *  - the CLI is offered its native readers only (no shell, no write, no web, no
 *    MCP server) and refuses a read outside its working directory;
 *  - the mission fence closes the folder for writing and keeps Timon's home and
 *    the credentials out, where this machine can apply one.
 */
import { lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { confinedToolchain } from '../../account-confinement.js';
import { fenceUnixSocketsOf } from '../../backends/capabilities.js';
import { credentialAccountOf } from '../../backends/host-sign-in.js';
import { baseBackendId, splitBackendInstance } from '../../backends/instance-id.js';
import type { LaunchSeal } from '../../backends/launch-seal.js';
import { openMissionScratch } from '../../backends/provider-scratch.js';
import { backendOwnerPlugin, backendRunsReadOnlyTools, backendTrust } from '../../backends/registry.js';
import type { SpawnResult } from '../../backends/types.js';
import { registeredProjects } from '../../browser-project.js';
import { config } from '../../config/load.js';
import { isInside, realOrResolved } from '../../cross-project-writes.js';
import type { DbViewer } from '../../db.js';
import { getHost } from '../../host/index.js';
import { DEFAULT_DENY_HOME_DIRS } from '../../host/isolation.js';
import { checkDaemonNode, chooseLaunchNode, launchInterpreter, withLaunchPath } from '../../host/launch-path.js';
import { forgetMissionFence, prepareMissionLaunch, recordMissionFence, type recordOneShotProcess } from '../../mission-fence-state.js';
import { missionTempEnv, missionTmpPath } from '../../mission-tmp.js';
import { TIMON_HOME } from '../../paths.js';
import {
  MissionFenceRefusedError, missionFenceExpected, missionUnixSocketsDenied, releaseFencePolicy,
  watchFencedLaunch, wrapMissionLaunch, type MissionLaunch,
} from '../../resources.js';
import { foldersOutOfReach } from '../../users/agent-access.js';
import { SubagentError } from './subagent-error.js';

/** The native readers of Claude Code: nothing that runs, writes or fetches. */
export const READ_TOOLS: readonly string[] = Object.freeze(['Read', 'Glob', 'Grep']);

/** A reading run takes several turns; the call's timeout still bounds it. */
const READ_MAX_TURNS = '20';

/** What a caller may hand to a reading subagent. */
export type ReadAccess = {
  /** The caller's own folders; null for the operator's CLI, which is bound by the protected folders only. */
  roots: readonly string[] | null;
  /** The account the caller acts for, for the project sharing checks; null for the operator. */
  viewer: DbViewer | null;
  /** The caller runs confined (`account-confinement.ts`): so does its subagent. */
  confined: boolean;
  /** The caller's project, whose folder a confined run keeps open. */
  project: string | null;
};

const refused = (message: string): SubagentError => new SubagentError(403, 'subagent_refused', message);

/**
 * Only Claude Code can be held to a folder without a shell: the other dialects that declare
 * `readOnlyTools` read files through shell commands, which nothing confines to the folder.
 */
export function assertReadBackend(backend: string): void {
  if (!backendRunsReadOnlyTools(backend)) {
    throw new SubagentError(422, 'subagent_backend_unsupported', 'This backend cannot guarantee a read-only run: it does not declare read-only tools.');
  }
  if (baseBackendId(backend) !== 'claude') {
    throw new SubagentError(422, 'subagent_backend_unsupported', 'This backend cannot limit reading to a folder without a shell. Use a Claude backend for tools: "read".');
  }
}

/** The home folders holding credentials, and the ones the operator refused by name. */
function protectedFolders(): string[] {
  const home = homedir();
  const listed = [...DEFAULT_DENY_HOME_DIRS.map((dir) => `~/${dir}`), ...config().host.isolation.deny];
  return listed.map((path) => realOrResolved(path === '~' || path.startsWith('~/') ? join(home, path.slice(2)) : path));
}

/**
 * The real path of the folder a reading subagent works in, or a refusal. A
 * caller bound to its own folders may not leave them through a link: what the
 * name says below a folder of its own must be what the disk resolves it to.
 */
export function resolveReadFolder(cwd: string | undefined, access: ReadAccess): string {
  if (cwd === undefined) throw refused('tools: "read" needs a cwd, the folder to read.');
  if (!isAbsolute(cwd)) throw refused('The cwd must be an absolute path.');
  const lexical = resolve(cwd);
  let real: string;
  try {
    real = realpathSync.native(lexical);
    if (!statSync(real).isDirectory()) throw refused('The cwd is not a folder.');
  } catch (error) {
    if (error instanceof SubagentError) throw error;
    throw refused('The cwd does not exist or cannot be read.');
  }
  let own = false;
  if (access.roots === null) {
    if (lstatSync(lexical).isSymbolicLink()) throw refused('The cwd is a symbolic link. Name the folder it leads to.');
  } else {
    own = access.roots.some((root) => {
      const realRoot = realOrResolved(root);
      if (!isInside(realRoot, real)) return false;
      return lexical === real || (isInside(root, lexical) && resolve(realRoot, relative(resolve(root), lexical)) === real);
    });
    if (!own) throw refused('The cwd must be in your working folder or one of your extra folders, and not reached through a symbolic link.');
  }
  const timonHome = realOrResolved(TIMON_HOME);
  // A task's worktree lives in Timon's home: only a caller already working there may hand it over.
  if (isInside(real, timonHome) || (isInside(timonHome, real) && !own)) throw refused('This folder gives access to Timon\'s own files.');
  if (protectedFolders().some((folder) => isInside(folder, real) || isInside(real, folder))) {
    throw refused('This folder gives access to credentials.');
  }
  if (access.viewer && foldersOutOfReach(access.viewer, real, 'view').length) {
    throw refused('This folder belongs to a project you cannot see.');
  }
  return real;
}

function argAfter(args: readonly string[], flag: string): number {
  const at = args.indexOf(flag);
  return at >= 0 && at + 1 < args.length ? at + 1 : -1;
}

/**
 * Opens the native readers on the provider's tool-free launch, and nothing
 * else. Refused when the launch is not the one this expects: an unknown shape
 * is never widened.
 */
export function readSpawn(built: SpawnResult, missionId: string, seal: LaunchSeal): SpawnResult {
  const args = [...built.args];
  const toolsAt = args.indexOf('--tools=');
  const turnsAt = argAfter(args, '--max-turns');
  const settingsAt = argAfter(args, '--settings');
  const modeAt = argAfter(args, '--permission-mode');
  if (toolsAt < 0 || turnsAt < 0 || settingsAt < 0 || modeAt < 0 || args[modeAt] !== 'dontAsk' || !args.includes('--strict-mcp-config')) {
    throw new SubagentError(502, 'subagent_refused', 'The backend did not supply a launch that can be limited to reading.');
  }
  const settings: unknown = JSON.parse(readFileSync(args[settingsAt]!, 'utf8'));
  const scratch = openMissionScratch({ missionId, seal, pluginId: 'provider-claude', credentialDirs: [] });
  args[settingsAt] = scratch.writeFile('read-settings.json', JSON.stringify({
    ...(settings as Record<string, unknown>),
    permissions: { blockReadsOutsideWorkingDirectories: true },
  }));
  args[toolsAt] = `--tools=${READ_TOOLS.join(',')}`;
  args[turnsAt] = READ_MAX_TURNS;
  args.push('--restricted');
  return { ...built, args };
}

/** Where a reading run works, and what its caller's launch decided for it. */
export type ReadRun = { cwd: string; confined: boolean; project: string | null };

type Process = Parameters<typeof watchFencedLaunch>[0] & Parameters<typeof recordOneShotProcess>[2];

/**
 * The mission fence around one reading run: the folder read-only, Timon's home
 * and the credential folders closed, and a confined caller's run confined too.
 */
export function openReadLaunch(id: string, backend: string, run: ReadRun) {
  const account = credentialAccountOf(backend);
  const trusted = backendTrust(backend) !== 'third-party';
  const providerUnixSockets = fenceUnixSocketsOf(backend, trusted);
  const limits = { confined: run.confined, providerUnixSockets, ...(run.project ? { project: run.project } : {}) };
  // Before `buildSpawn`: a provider may move the account's keychain entry there for a fenced launch.
  const prepared = prepareMissionLaunch(id, { account, fenced: account !== null && missionFenceExpected(limits) });
  let launch: MissionLaunch | null = null;
  const tmpDir = missionTmpPath(TIMON_HOME, id);
  return {
    spawnOpts: missionUnixSocketsDenied(limits) ? { unixSocketsDenied: true as const } : {},
    wrap(spec: SpawnResult, env: Record<string, string>): { cmd: string; args: string[]; env: Record<string, string> } {
      const host = getHost();
      const binary = host.bin(spec.cmd);
      const node = chooseLaunchNode({
        platform: host.platform,
        findNode: () => host.bin('node'),
        selfExecutable: process.versions.electron ? process.execPath : undefined,
        runtime: checkDaemonNode,
      });
      const interpreter = launchInterpreter(binary, node, host.platform, backend);
      const instance = splitBackendInstance(backend);
      try {
        launch = wrapMissionLaunch(binary, spec.args, id, {
          timonHome: TIMON_HOME,
          missionId: id,
          cwd: run.cwd,
          workspace: 'ro',
          backend,
          providerUnixSockets,
          interpreter,
          account: account ?? undefined,
          providerPlugin: backendOwnerPlugin(backend) ?? undefined,
          providerProfile: instance.accountId ? undefined : instance.backend,
          ...(run.project ? { project: run.project } : {}),
          ...(run.confined ? {
            confined: true,
            account: instance.accountId ?? undefined,
            toolchain: confinedToolchain({ home: homedir(), programs: [binary, interpreter?.file, node] }),
            otherProjects: registeredProjects().flatMap((row) => (row.slug !== run.project && row.cwd ? [row.cwd] : [])),
          } : {}),
        });
      } catch (error) {
        if (error instanceof MissionFenceRefusedError) throw refused(`This machine cannot isolate the run: ${error.message}`);
        throw error;
      }
      const fenced = launch.fence?.state === 'fenced';
      return {
        cmd: launch.cmd,
        args: launch.args,
        env: withLaunchPath({
          ...env,
          ...(launch.fence?.state === 'fenced' && launch.fence.tmpDir ? missionTempEnv(launch.fence.tmpDir, host.platform) : {}),
          // The fence keeps the CLI's install read-only: an update could only fail.
          ...(fenced ? { DISABLE_AUTOUPDATER: '1' } : {}),
        }, { platform: host.platform, binary, node }) as Record<string, string>,
      };
    },
    track(child: Process): void {
      const fence = launch?.fence ?? null;
      void watchFencedLaunch(child, fence);
      recordMissionFence(id, child, fence?.state === 'fenced', {
        account,
        credentialStoreWritable: fence?.state === 'fenced' && fence.credentialStoreWritable,
      });
      child.once('close', () => forgetMissionFence(id, child));
    },
    close(): void {
      prepared();
      releaseFencePolicy(launch?.fence ?? null);
      if (tmpDir) rmSync(tmpDir, { force: true, recursive: true });
    },
  };
}
