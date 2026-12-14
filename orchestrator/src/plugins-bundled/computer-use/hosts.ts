/**
 * The hosts a remote agent can drive, and the queue of commands waiting for each.
 *
 * The host's daemon calls THIS daemon (it holds a device token here); this daemon never
 * calls it. So a command cannot be pushed: it is put in the host's queue, and the host
 * picks it up with a long poll, runs it under its own policy and posts the answer back.
 * Everything is in memory on purpose: a restart drops the queue, and the hosts announce
 * themselves again within 15 seconds.
 */
import { randomUUID } from 'node:crypto';
import { apiError } from '../../api-error.js';
import { NativeComputerError } from '../../native-computer-provider.js';
import type { ComputerUseApp } from '../../agent-config.js';
import { getDevice, listDevices } from '../../users/devices.js';

/** A host is offline once it has not announced itself for this long (it does every 15 s). */
export const HOST_OFFLINE_MS = 45_000;
/** The longest a `next` call waits for a command. */
export const HOST_POLL_MAX_S = 25;
/** A command nobody answered within this long fails with `computer_host_timeout`. */
export const HOST_COMMAND_TIMEOUT_MS = 35_000;
/** Bounds a host's queue: one agent's loop must not grow memory without limit. */
export const HOST_QUEUE_MAX = 20;
/** Bounds the registry: a device announces itself under its own id, a person has a few. */
export const HOSTS_MAX = 200;

const timing = { offlineMs: HOST_OFFLINE_MS, commandTimeoutMs: HOST_COMMAND_TIMEOUT_MS };
/** Tests shorten the delays; production never calls this. */
export function setHostTimingForTests(next: Partial<typeof timing>): void { Object.assign(timing, next); }

export type HostCommand = {
  id: string;
  agent: string;
  missionId: string;
  command: string;
  args: Record<string, unknown>;
  allowedApps: ComputerUseApp[];
  /** The agent's own "All applications" switch, its exclusions and its default mode: the host intersects them with its policy. */
  allApps?: true;
  excludedApps?: string[];
  mode?: ComputerUseApp['mode'];
};

type Pending = {
  command: HostCommand;
  resolve: (result: unknown) => void;
  reject: (error: NativeComputerError) => void;
  timer: NodeJS.Timeout;
};

type Host = {
  id: string;
  ownerUserId: string | null;
  name: string;
  platform: string;
  /** The desktop's own `status` answer, opaque to this daemon. */
  status: unknown;
  /** The agents of this daemon whose request the host's person has not answered yet (announced by the host). */
  pendingAgents: string[];
  lastSeen: number;
  queue: Pending[];
  inflight: Pending | null;
  waiter: { deliver: (command: HostCommand | null) => void; timer: NodeJS.Timeout } | null;
};

const hosts = new Map<string, Host>();

export type HostView = { id: string; name: string; platform: string; status: unknown; pendingAgents: string[]; online: boolean; lastSeen: number };

function isOnline(host: Host, now: number): boolean { return now - host.lastSeen <= timing.offlineMs; }

/** The host announces itself: registers it, or refreshes its name, platform and status. */
export function announceHost(input: { id: string; ownerUserId: string | null; name: string; platform: string; status: unknown; pending?: string[] }, now = Date.now()): HostView | null {
  let host = hosts.get(input.id);
  if (!host) {
    if (hosts.size >= HOSTS_MAX) {
      // Drop the longest silent one that has nothing waiting; refuse when none can go.
      const stale = [...hosts.values()].filter((h) => !h.queue.length && !h.inflight && !h.waiter).sort((a, b) => a.lastSeen - b.lastSeen)[0];
      if (!stale) return null;
      hosts.delete(stale.id);
    }
    host = { id: input.id, ownerUserId: input.ownerUserId, name: input.name, platform: input.platform, status: input.status, pendingAgents: [], lastSeen: now, queue: [], inflight: null, waiter: null };
    hosts.set(input.id, host);
  }
  host.ownerUserId = input.ownerUserId;
  host.name = input.name;
  host.platform = input.platform;
  host.status = input.status;
  host.pendingAgents = input.pending ?? [];
  host.lastSeen = now;
  return view(host, now);
}

function view(host: Host, now: number): HostView {
  return { id: host.id, name: host.name, platform: host.platform, status: host.status, pendingAgents: host.pendingAgents, online: isOnline(host, now), lastSeen: host.lastSeen };
}

/** What a person sees: their own hosts (every host for a superadmin). */
export function listHosts(viewer: { userId: string | null; isSuperadmin: boolean }, now = Date.now()): HostView[] {
  return [...hosts.values()]
    .filter((host) => viewer.isSuperadmin || (viewer.userId !== null && host.ownerUserId === viewer.userId))
    .map((host) => view(host, now))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getHost(id: string, now = Date.now()): HostView | undefined {
  const host = hosts.get(id);
  return host ? view(host, now) : undefined;
}

function pump(host: Host): void {
  if (host.inflight || !host.waiter) return;
  const next = host.queue.shift();
  if (!next) return;
  const waiter = host.waiter;
  host.waiter = null;
  clearTimeout(waiter.timer);
  host.inflight = next;
  waiter.deliver(next.command);
}

/**
 * Long poll: the next command for this host, or null after `waitSeconds`. One command at a time:
 * while one is out, the next waits for its answer (or its expiry). A newer poll supersedes an older one.
 */
export function nextCommand(hostId: string, waitSeconds: number, onAbort: (cancel: () => void) => void): Promise<HostCommand | null> {
  const host = hosts.get(hostId);
  if (!host) return Promise.resolve(null);
  host.waiter?.deliver(null);
  return new Promise((resolve) => {
    const finish = (command: HostCommand | null): void => {
      if (host.waiter?.deliver === finish) {
        clearTimeout(host.waiter.timer);
        host.waiter = null;
      }
      resolve(command);
    };
    const timer = setTimeout(() => finish(null), Math.max(0, Math.min(waitSeconds, HOST_POLL_MAX_S)) * 1000);
    host.waiter = { deliver: finish, timer };
    // A closed connection must not swallow the next command.
    onAbort(() => finish(null));
    pump(host);
  });
}

/** Queues a command for a host and waits for its answer; rejects with the host's own refusal, or a timeout. */
export function dispatchToHost(hostId: string, command: Omit<HostCommand, 'id'>): Promise<unknown> {
  const host = hosts.get(hostId);
  if (!host) return Promise.reject(new NativeComputerError(apiError('computer_host_offline', `The computer ${hostId} is not connected: open Timon on it and turn on sharing with this machine.`, { machine: hostId }), 503));
  if (host.queue.length >= HOST_QUEUE_MAX) {
    return Promise.reject(new NativeComputerError(apiError('computer_host_busy', `The computer ${host.name} has too many commands waiting.`, { machine: host.name }), 429));
  }
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const pending: Pending = {
      command: { id, ...command }, resolve, reject,
      timer: setTimeout(() => {
        const at = host.queue.indexOf(pending);
        if (at >= 0) host.queue.splice(at, 1);
        if (host.inflight === pending) { host.inflight = null; pump(host); }
        reject(new NativeComputerError(apiError('computer_host_timeout', `The computer ${host.name} did not answer in time.`, { machine: host.name }), 504));
      }, timing.commandTimeoutMs),
    };
    host.queue.push(pending);
    pump(host);
  });
}

export type HostOutcome = { ok: true; result: unknown } | { ok: false; status: number; code: string; message: string; params?: Record<string, string | number> };

/** The host's answer to the command it was given; false when the id is unknown, already answered or someone else's. */
export function completeCommand(hostId: string, id: string, outcome: HostOutcome): boolean {
  const host = hosts.get(hostId);
  const pending = host?.inflight;
  if (!host || !pending || pending.command.id !== id) return false;
  clearTimeout(pending.timer);
  host.inflight = null;
  if (outcome.ok) pending.resolve(outcome.result);
  // The host's own code and status travel as they are: the route has checked the code's shape (snake_case).
  else pending.reject(new NativeComputerError({ error: outcome.message, code: outcome.code, ...(outcome.params ? { params: outcome.params } : {}) }, outcome.status));
  pump(host);
  return true;
}

/** Tests start from an empty registry. */
export function resetHostsForTests(): void {
  for (const host of hosts.values()) {
    for (const p of [...host.queue, ...(host.inflight ? [host.inflight] : [])]) clearTimeout(p.timer);
    if (host.waiter) clearTimeout(host.waiter.timer);
  }
  hosts.clear();
}

/**
 * Why a person may not point an agent at this machine, or null. The target is a paired device: it must belong to
 * the person's own account (a superadmin and the daemon token may use any), so nobody sends an agent's commands
 * to a computer they do not own. An unknown or revoked device is refused too: nothing could be driven there.
 */
export function computerMachineOwnerRefusal(
  auth: { kind?: string; isSuperadmin: boolean; user?: { id: string } | null } | undefined,
  machineId: string,
): { code: string; message: string } | null {
  if (auth?.isSuperadmin) return null;
  // An agent's token is refused on its own, with its own message, by the privileged-overrides rule.
  if (auth?.kind === 'api-token') return null;
  const device = getDevice(machineId);
  if (!device || device.revoked_at !== null || !auth?.user || device.user_id !== auth.user.id) {
    return { code: 'computer_machine_not_yours', message: 'This computer is not one of your paired devices: pick a machine of your own account.' };
  }
  return null;
}

/** The name a person knows a machine by: what its host announced, else its device's name, else the id. */
export function machineDisplayName(machineId: string): string {
  return getHost(machineId)?.name ?? getDevice(machineId)?.name ?? machineId;
}

/**
 * A machine as an agent names it: the current name or the id of a device of THIS person (a host announces
 * itself under its device id). Null when none of their active devices matches, whether it exists or not:
 * the answer does not tell whose a device is.
 */
export function resolveOwnMachine(ownerUserId: string, asked: string): { id: string; name: string } | null {
  const wanted = asked.trim().toLowerCase();
  if (!wanted) return null;
  const own = listDevices(ownerUserId).filter((device) => device.revoked_at === null);
  const byId = own.find((device) => device.id.toLowerCase() === wanted);
  const byName = own.filter((device) => (getHost(device.id)?.name ?? device.name).trim().toLowerCase() === wanted || device.name.trim().toLowerCase() === wanted);
  // A name shared by two devices names none of them: the id decides.
  const device = byId ?? (byName.length === 1 ? byName[0] : undefined);
  return device ? { id: device.id, name: machineDisplayName(device.id) } : null;
}
