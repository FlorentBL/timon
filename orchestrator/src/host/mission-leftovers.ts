/**
 * What a mission's CLI started and left behind when it ended (#232).
 *
 * Why: the daemon signals only the CLI's own pid. A test runner or a watcher
 * the agent started from its shell tool is a stranger to that signal: it is
 * reparented to launchd/init and runs for days. Linux with a systemd user
 * manager does not have the problem (the mission runs in a scope, a cgroup
 * that takes every descendant); macOS and Linux without systemd do.
 *
 * How: each CLI launch is given an environment variable naming the instance,
 * the mission and the launch (`TIMON_MISSION_MARK=<instance>.<mission>.<launch>`).
 * The environment is inherited by everything the CLI starts, `setsid()` and
 * double forks included, so the processes of a mission are found by reading
 * the environment of the user's processes, the same principle as
 * `EXEC_TREE_MARK` in `kill-tree.ts` (a different variable: that one marks a
 * daemon-side call, this one a mission).
 *
 * The mark names a LAUNCH, not only a mission, so that ending a mission never
 * reaches the CLI of a later turn that resumed the same mission: the caller
 * passes a `match` that refuses the marks still alive.
 *
 * Windows has no environment to read here, and a background job of the CLI's
 * shell leaves its process tree at once, so neither `taskkill /T` nor a sweep
 * from the CLI's pid reaches it (#523). Its CLI runs through `timon-job-run`
 * (`job-run.ts`) instead: a kill-on-close Job Object that every descendant
 * stays in, ended with the CLI or with the daemon.
 */
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { instanceId } from './units.js';
import type { Host } from './types.js';

/** Not `TIMON_EXEC_TREE_MARK`: a mission is not a daemon-side call, and neither overwrites the other. */
export const MISSION_MARK = 'TIMON_MISSION_MARK';

export type MarkedProcess = { pid: number; value: string };

/** `<instance>.<mission>.<launch>`: no whitespace, `ps` words its output by it. */
export function newMissionMark(missionId: string, home?: string): string {
  return `${markPrefix(home)}${missionId.replace(/[^A-Za-z0-9_-]/g, '_')}.${randomBytes(6).toString('hex')}`;
}

/** Every mark of this instance (another `TIMON_HOME` on the machine has another). */
export function markPrefix(home?: string): string {
  return `${instanceId(home)}.`;
}

/** Every mark one mission has had, whatever the launch. */
export function missionMarkPrefix(missionId: string, home?: string): string {
  return `${markPrefix(home)}${missionId.replace(/[^A-Za-z0-9_-]/g, '_')}.`;
}

/** The mission a mark names, for the log. */
export function missionOfMark(value: string): string {
  return value.split('.')[1] ?? '?';
}

/** The pids whose line of `ps -E -o pid=,command=` holds a mark, with its value. */
export function parseMarkedPs(stdout: string): MarkedProcess[] {
  const out: MarkedProcess[] = [];
  const key = `${MISSION_MARK}=`;
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const word = m[2]!.split(/\s+/).find((w) => w.startsWith(key));
    if (word && word.length > key.length) out.push({ pid: Number(m[1]), value: word.slice(key.length) });
  }
  return out;
}

/** The mark held by a NUL-separated environment (`/proc/<pid>/environ`), or null. */
export function markOfEnviron(environ: string): string | null {
  const key = `${MISSION_MARK}=`;
  for (const entry of environ.split('\0')) if (entry.startsWith(key) && entry.length > key.length) return entry.slice(key.length);
  return null;
}

const PS_ARGS = (): string[] => [
  '-ww', '-E', '-x', ...(typeof process.getuid === 'function' ? ['-U', String(process.getuid())] : []), '-o', 'pid=,command=',
];
/** The environments of every process of the user: far more than a process table. */
const PS_MAX_BUFFER = 64 * 1024 * 1024;
const PROC_DIGITS = /^\d+$/;

/** Every living process of the user that carries a mission mark. Never throws. */
export async function listMarkedProcesses(host: Pick<Host, 'platform' | 'execAsync'>): Promise<MarkedProcess[]> {
  if (host.platform === 'win32') return [];
  if (host.platform === 'linux') {
    // portability: Linux pseudo-fs, behind the platform guard above
    const names = await readdir('/proc').catch(() => [] as string[]);
    const found = await Promise.all(names.filter((n) => PROC_DIGITS.test(n)).map(async (n) => {
      // Another user's process, or one gone since `readdir`: not ours to end anyway.
      // portability: Linux pseudo-fs, behind the platform guard above
      try { const value = markOfEnviron(await readFile(`/proc/${n}/environ`, 'latin1')); return value ? { pid: Number(n), value } : null; } catch { return null; }
    }));
    return found.filter((p): p is MarkedProcess => p !== null);
  }
  const r = await host.execAsync('ps', PS_ARGS(), { timeout: 10_000, maxBuffer: PS_MAX_BUFFER }).catch(() => null);
  return r && r.code === 0 ? parseMarkedPs(r.stdout) : [];
}

export type LeftoverOps = {
  list: () => Promise<MarkedProcess[]>;
  signal: (pid: number, signal: NodeJS.Signals) => void;
  wait: (ms: number) => Promise<void>;
  /** Never signalled: the daemon and its parent. */
  self: readonly number[];
  graceMs?: number;
};

export function leftoverOpsFor(host: Pick<Host, 'platform' | 'execAsync'>): LeftoverOps {
  return {
    list: () => listMarkedProcesses(host),
    signal: (pid, signal) => process.kill(pid, signal),
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    self: [process.pid, process.ppid],
  };
}

const quietly = (fn: () => void): void => { try { fn(); } catch { /* gone already */ } };
/** A marked process can still fork while it is being ended: the table is read again, this many times. */
const KILL_PASSES = 3;

/**
 * Ends the processes whose mark `match` accepts: SIGTERM, a grace period, then
 * SIGKILL for those still there. The SIGKILL goes only to a pid that STILL
 * carries the same mark as when it was asked to stop (a pid freed and reused by
 * a stranger does not carry it), plus whatever marked process was forked in the
 * meantime. Returns how many processes were ended, by mission. Never throws.
 */
export async function endMarkedProcesses(ops: LeftoverOps, match: (value: string) => boolean): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const self = new Set(ops.self);
    const pick = (all: MarkedProcess[]) => all.filter((p) => p.pid > 1 && !self.has(p.pid) && match(p.value));
    const first = pick(await ops.list());
    if (first.length === 0) return counts;
    const ended = new Map<number, string>();
    const count = (p: MarkedProcess) => {
      if (ended.has(p.pid)) return;
      ended.set(p.pid, p.value);
      const mission = missionOfMark(p.value);
      counts.set(mission, (counts.get(mission) ?? 0) + 1);
    };
    for (const p of first) { count(p); quietly(() => ops.signal(p.pid, 'SIGTERM')); }
    const grace = ops.graceMs ?? 3_000;
    for (let waited = 0; waited < grace; waited += 250) {
      await ops.wait(250);
      if (pick(await ops.list()).length === 0) return counts;
    }
    for (let pass = 0; pass < KILL_PASSES; pass++) {
      const still = pick(await ops.list());
      if (still.length === 0) break;
      for (const p of still) { count(p); quietly(() => ops.signal(p.pid, 'SIGKILL')); }
      await ops.wait(100);
    }
  } catch (error) {
    console.warn(`[missions] could not end a mission's leftover processes: ${(error as Error).message}`);
  }
  return counts;
}
