/**
 * Remote execution: a mission another machine caused (a paired peer placing a
 * task or starting a mission here, later a Room), as opposed to one a person
 * of this machine, its schedules or its own agents started.
 *
 * Its brief comes from a machine whose operator is not this one's, and a prompt
 * injection carried by that brief is enough to turn the mission against the
 * machine, without the peer meaning any harm. So such a mission runs only
 * under a fence this machine can vouch for, whoever owns it: the strict fence
 * of a confined mission (`account-confinement.ts`), and never a fallback to an
 * unfenced launch. It is refused, with a cause the interface translates, where:
 *
 * - the OS is Windows: no fence at all, and a mission there reads the daemon
 *   token even in read-only, so no remote mission runs there automatically;
 * - `host.isolation.filesystem` is `off`;
 * - the fence is not `ready` (no mechanism, a launcher that cannot run, an
 *   altered package);
 * - the fence only partly holds: Landlock below ABI 3 lets a mission empty a
 *   file it may only read, and the namespace fence of a kernel without
 *   Landlock has never been measured on a real kernel;
 * - the mission would run unguarded (`bypassPermissions`);
 * - a Unix socket exception applies to it (global, its agent's, its
 *   project's, or its provider's own need): Docker, ssh-agent and the session
 *   bus act outside the fence;
 * - and what a confined launch refuses: the operator's own sign-in of the
 *   host CLI, a working folder that is the whole home.
 *
 * The operator may accept unisolated remote execution, in the configuration
 * file only (`host.isolation.remoteExecution: "unisolated"`), which no route
 * writes and a mission can neither read nor write. Windows stays refused
 * whatever it says.
 */
import { CONFINED_LANDLOCK_MIN_ABI } from './account-confinement.js';
import type { TimonConfig } from './config/schema.js';
import type { FenceStatus } from './host/fence.js';
import type { FenceMechanism } from './host/types.js';
import type { RemoteExecutionRefusal as ContractRemoteExecutionRefusal } from './plugins/sdk-contract/system.js';
import type { Assert, Equals } from './type-equality.js';

/**
 * Why a remote mission is refused. Snake case: the interface selects its
 * sentence on this value, and an ICU selector cannot hold a hyphen.
 */
export type RemoteExecutionRefusal =
  | 'windows'
  | 'off'
  | 'no_fence'
  | 'landlock_abi'
  | 'partial_fence'
  | 'bypass'
  | 'unix_sockets'
  | 'host_sign_in'
  | 'home_folder';
/** The public contract spells the list out; compilation fails if they part. */
type _RemoteExecutionRefusalMatchesContract = Assert<Equals<RemoteExecutionRefusal, ContractRemoteExecutionRefusal>>;

/** `host.isolation.remoteExecution`. */
export type RemoteExecutionPolicy = 'isolated' | 'unisolated';

/**
 * What this machine publishes to the machines that could send it work: they
 * grey it out before sending when it is `refused`. `unisolated` is the
 * operator's written choice to run remote missions without the guarantee.
 */
export type RemoteExecutionCapability =
  | { readonly state: 'qualified'; readonly policy: RemoteExecutionPolicy; readonly reason: null; readonly detail: null }
  | { readonly state: 'unisolated'; readonly policy: 'unisolated'; readonly reason: null; readonly detail: string }
  | { readonly state: 'refused'; readonly policy: RemoteExecutionPolicy; readonly reason: RemoteExecutionRefusal; readonly detail: string };

export type RemoteExecutionRefused = { readonly reason: RemoteExecutionRefusal; readonly detail: string };

/** What the machine-wide decision reads. */
export type RemoteExecutionMachine = {
  platform: NodeJS.Platform;
  /** `host.isolation`, as the configuration file says. */
  isolation: Pick<TimonConfig['host']['isolation'], 'filesystem' | 'unixSockets'>
    & Partial<Pick<TimonConfig['host']['isolation'], 'remoteExecution'>>;
  /** `hostFenceStatus` of the host's fence. */
  status: FenceStatus;
  /** The host's fence mechanism; null on an OS without one. */
  mechanism: FenceMechanism | null;
};

/** What a launch adds to the machine: the mission's own departures from the strict fence. */
export type RemoteExecutionLaunch = RemoteExecutionMachine & {
  /** The mission would run with no guard (`bypassPermissions`). */
  unguarded: boolean;
  /** A Unix socket exception (its agent's, its project's, or its provider's need) would apply to it. */
  unixSocketsAllowed: boolean;
  /** What `confinedLaunchProblem` says of the mission's sign-in and folder, when anything. */
  confinedProblem?: { missing: 'host_sign_in' | 'home_folder'; detail: string } | null;
};

/** The label of the lift, as the doctor, the logs and the interface name it. */
export const UNISOLATED_REMOTE_EXECUTION = 'unisolated execution';

const UNISOLATED_DETAIL = `${UNISOLATED_REMOTE_EXECUTION}: host.isolation.remoteExecution is "unisolated", `
  + 'so a mission another machine causes runs like a local one, without the remote-execution guarantee.';

const WINDOWS_DETAIL = 'Windows has no mission fence, and a mission there can read the operator token even in read-only: '
  + 'no mission another machine causes runs here automatically. People, messages and manual publishing still work.';

function policyOf(machine: RemoteExecutionMachine): RemoteExecutionPolicy {
  return machine.isolation.remoteExecution ?? 'isolated';
}

/** Why the machine itself cannot qualify, or null. Mission-independent. */
function machineRefusal(machine: RemoteExecutionMachine): RemoteExecutionRefused | null {
  if (machine.platform === 'win32') return { reason: 'windows', detail: WINDOWS_DETAIL };
  if (machine.isolation.filesystem === 'off') return { reason: 'off', detail: 'host.isolation.filesystem is "off".' };
  const { status } = machine;
  if (status.state !== 'ready' || machine.mechanism === null) {
    const why = status.state === 'ready' ? 'no mission fence on this OS' : status.reason;
    const altered = status.state === 'tampered' ? ' The Timon package may have been altered: reinstall it.' : '';
    return { reason: 'no_fence', detail: `this machine cannot fence a mission: ${why}.${altered}` };
  }
  if (status.fallback === 'namespaces') {
    return {
      reason: 'partial_fence',
      detail: 'this kernel has no Landlock, and the namespace fence Timon uses instead has not been qualified on a real kernel.',
    };
  }
  if (machine.mechanism === 'landlock' && status.abi < CONFINED_LANDLOCK_MIN_ABI) {
    return {
      reason: 'landlock_abi',
      detail: `the kernel's Landlock ABI ${status.abi} lets a mission empty files it may only read (ABI ${CONFINED_LANDLOCK_MIN_ABI}, Linux 6.2, is required).`,
    };
  }
  if (machine.isolation.unixSockets === 'allow') {
    return {
      reason: 'unix_sockets',
      detail: 'host.isolation.unixSockets is "allow": Docker, ssh-agent and the session bus act outside the fence.',
    };
  }
  return null;
}

/**
 * What this machine publishes: whether a remote mission can run here at all,
 * before anything about the mission is known. A launch can still be refused
 * for the mission's own reasons (`remoteLaunchRefusal`).
 */
export function remoteExecutionCapability(machine: RemoteExecutionMachine): RemoteExecutionCapability {
  const policy = policyOf(machine);
  if (machine.platform === 'win32') return { state: 'refused', policy, reason: 'windows', detail: WINDOWS_DETAIL };
  if (policy === 'unisolated') return { state: 'unisolated', policy, reason: null, detail: UNISOLATED_DETAIL };
  const refused = machineRefusal(machine);
  return refused ? { state: 'refused', policy, ...refused } : { state: 'qualified', policy, reason: null, detail: null };
}

/**
 * Why a remote mission may not start, or null when it may. Under the lift it
 * may (Windows aside): the caller then launches it like a local mission. In
 * every other case, a null answer means the strict fence holds for it.
 */
export function remoteLaunchRefusal(launch: RemoteExecutionLaunch): RemoteExecutionRefused | null {
  if (launch.platform === 'win32') return { reason: 'windows', detail: WINDOWS_DETAIL };
  if (policyOf(launch) === 'unisolated') return null;
  const machine = machineRefusal(launch);
  if (machine) return machine;
  if (launch.unguarded) {
    return { reason: 'bypass', detail: 'its agent runs with no guard (bypassPermissions): give it a guarded permission mode.' };
  }
  if (launch.unixSocketsAllowed) {
    return {
      reason: 'unix_sockets',
      detail: 'a Unix socket exception applies to it (its agent, its project or its AI tool): Docker, ssh-agent and the session bus act outside the fence.',
    };
  }
  if (launch.confinedProblem) return { reason: launch.confinedProblem.missing, detail: launch.confinedProblem.detail };
  return null;
}

/** Whether a remote mission launched under this policy runs confined (anything but the lift). */
export function remoteRunsConfined(isolation: Partial<Pick<TimonConfig['host']['isolation'], 'remoteExecution'>>): boolean {
  return (isolation.remoteExecution ?? 'isolated') !== 'unisolated';
}
