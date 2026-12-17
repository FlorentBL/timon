/**
 * Supervision of the grepai watchers (local semantic index, one per project).
 *
 * Context: `grepai search` serves as a semantic index for the TIMON agents, but its
 * index only updates if `grepai watch` runs in the project's cwd.
 * Without a watcher, the index freezes silently — the agents then get back
 * code that no longer exists, which is worse than no index at all since they
 * trust it. Hence this module: making the watcher's state visible and
 * actionable from the UI.
 *
 * Source of truth on Linux = /proc, not a home-made pid table. A watcher launched by
 * hand outside TIMON is therefore detected, and an orchestrator restart does not lose
 * the state. Windows and macOS have no /proc: there the pid file the generic host
 * writes for the watcher's unit is read, and checked against the OS once per
 * new pid (#230).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { basename, join, win32 } from 'node:path';
import { getHost } from './host/index.js';
import { processImage } from './host/process-tree.js';
import { projectDir } from './paths.js';
import { listProjects, readMeta, writeMeta } from './projects.js';
import { reportOf, resolveProjectCwd, type CwdReport } from './project-cwd.js';

/** Files written by grepai in `<cwd>/.grepai/`. `index.gob` carries the
 *  vectors — its mtime is the best freshness proxy available. */
const INDEX_FILE = 'index.gob';

export type WatcherState =
  /** living watcher → index kept up to date in real time */
  | 'running'
  /** `.grepai/` present but no watcher → drifting index */
  | 'stopped'
  /** project never indexed (no `.grepai/`) */
  | 'not-indexed'
  /** project meta without a `cwd`, or unusable cwd (see `cwd_error`) */
  | 'no-cwd';

/** Supervision intent, persisted in the DB (`projects.grepai_watch`).
 *  Without it, a deliberate stop from the UI would be undone by the next
 *  reconciliation pass — the "Stop" button would be useless. */
export type WatcherDesired = 'auto' | 'off';

export type WatcherStatus = CwdReport & {
  slug: string;
  state: WatcherState;
  /** 'auto' → reconciliation relaunches this watcher if it is dead; 'off' →
   *  deliberate stop, it is left alone. Default 'auto'. */
  desired: WatcherDesired;
  cwd: string | null;
  /** `<cwd>/.grepai/` exists → the project is under grepai, even if the index
   *  has not been written yet. Lets the UI show the block only for
   *  the projects concerned, without inferring it from `state`. */
  has_grepai: boolean;
  /** pid of the detected `grepai watch`, null if none */
  pid: number | null;
  /** mtime epoch ms of `.grepai/index.gob`, null if no index */
  indexed_at: number | null;
  /** age of the index in ms — handy for display, avoids a UI clock skew */
  index_age_ms: number | null;
  /** size of the index in bytes (reveals an empty/corrupted index) */
  index_bytes: number | null;
  /** What automatic relaunches know of this watcher, null while it has not
   *  needed one (or has lived long enough since). */
  supervision: WatcherSupervision | null;
};

export type WatcherSupervision = {
  /** consecutive automatic relaunches not followed by a watcher that lived */
  restarts: number;
  /** epoch ms before which no automatic relaunch is tried, null once given up */
  retry_at: number | null;
  /** the watcher kept dying: automatic relaunches are paused until a manual
   *  start or a change of the project */
  gave_up: boolean;
  /** last error line the watcher wrote, when the host keeps its log */
  last_error: string | null;
};

/** Window for waiting on the process to appear after `systemd-run`. */
const START_TIMEOUT_MS = 3000;
const START_POLL_MS = 100;

/** Table pid → cwd of the `grepai watch` currently alive.
 *  A single sweep of /proc for all the projects: listStatuses() is called
 *  in a loop by the UI, one scan per project would cost N times more. */
function scanProcWatchers(): Map<string, number> {
  const byCwd = new Map<string, number>();
  let entries: string[];
  try { entries = readdirSync('/proc'); } catch { return byCwd; }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let cmdline: string;
    try {
      // cmdline is NUL-separated; the args are kept to tell `watch` from a `search`.
      cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8'); // portability: Linux procfs; readdirSync('/proc') above fails first elsewhere
    } catch { continue; /* process gone between readdir and read */ }

    const args = cmdline.split('\0').filter(Boolean);
    const [exe, sub] = args;
    if (!exe || sub !== 'watch') continue;
    if ((exe.split('/').pop() ?? '') !== 'grepai') continue;

    try {
      const cwd = readlinkSync(`/proc/${entry}/cwd`);
      // First one wins: if two watchers run on the same cwd (double
      // manual launch), only one is exposed — stop will kill them one after the other.
      if (!byCwd.has(cwd)) byCwd.set(cwd, Number(entry));
    } catch { /* no rights or dead process → ignored */ }
  }
  return byCwd;
}

/** pid of the live watcher of a project, null when none. */
export type WatcherLookup = (slug: string, cwd: string) => number | null;

/** How long a pid confirmed as a watcher is trusted without asking the OS
 *  again. Long enough that a UI poll (every few seconds) or startWatcher's
 *  wait loop never lists processes; short enough that a recycled pid is not
 *  shown as a watcher for long. */
export const WATCHER_CONFIRM_TTL_MS = 60_000;

/** unit → the pid last confirmed as its watcher, and when. */
export type WatcherConfirmations = Map<string, { pid: number; at: number }>;

/** Shared by every status pass of this daemon. */
const confirmations: WatcherConfirmations = new Map();

/**
 * Where there is no /proc, the watcher of a project is the live pid of its
 * unit (the pid file the generic host writes), as long as that pid is still a
 * watcher. Pids are recycled, fast on Windows: a pid file left by a dead
 * watcher can name an unrelated process, which must neither keep the project
 * "running" nor be signalled by a stop.
 *
 * Asking the OS whether a pid is a watcher costs a process listing that
 * blocks the event loop, so a positive answer is remembered for `ttlMs` per
 * unit, and asked again only for a new pid. `isWatcher` answers null when it
 * cannot tell: the live pid is then trusted (and remembered), as a duplicate
 * start every pass is the very failure this replaces. `fresh` ignores what is
 * remembered, for a stop that is about to signal the pid.
 */
export function unitWatcherLookup(
  pidOf: (unit: string) => number | null,
  isWatcher: (pid: number) => boolean | null,
  opts: { cache?: WatcherConfirmations; now?: () => number; ttlMs?: number; fresh?: boolean } = {},
): WatcherLookup {
  const cache = opts.cache ?? confirmations;
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? WATCHER_CONFIRM_TTL_MS;
  return (slug) => {
    const unit = watcherUnit(slug);
    const pid = pidOf(unit);
    if (pid === null) { cache.delete(unit); return null; }
    const t = now();
    const known = cache.get(unit);
    if (!opts.fresh && known?.pid === pid && t - known.at < ttlMs) return pid;
    if (isWatcher(pid) === false) { cache.delete(unit); return null; }
    cache.set(unit, { pid, at: t });
    return pid;
  };
}

/** Whether `pid` runs the grepai executable, null when that cannot be told. */
function isGrepaiProcess(pid: number): boolean | null {
  const host = getHost();
  let file: string;
  try { file = host.bin('grepai'); } catch { return null; }
  const windows = process.platform === 'win32';
  // A pinned or renamed build keeps its own image name; a Windows script
  // launcher (`.cmd`) runs under another one, which says nothing about grepai.
  const expected = windows ? win32.basename(file) : basename(file);
  if (windows && !/\.exe$/i.test(expected)) return null;
  const image = processImage(host, pid);
  if (image === null) return null;
  return windows ? image.toLowerCase() === expected.toLowerCase() : image === expected;
}

/** One lookup per status pass: a single sweep for all the projects, since
 *  listStatuses() is called in a loop by the UI. */
function scanWatchers(fresh = false): WatcherLookup {
  const services = getHost().services;
  // Linux reads /proc, which also sees a watcher started by hand. Elsewhere
  // (Windows, macOS) the generic host's pid files are the source.
  if (process.platform !== 'linux' && services.pid) {
    return unitWatcherLookup((unit) => services.pid?.(unit) ?? null, isGrepaiProcess, { fresh });
  }
  const byCwd = scanProcWatchers();
  return (_slug, cwd) => byCwd.get(cwd) ?? null;
}

/** Intent read from the DB. Any value other than 'off' means 'auto': the default
 *  of a project never touched must be "supervise it", otherwise the resume after
 *  a reboot would only cover the projects already started once through the UI. */
function readDesired(slug: string): WatcherDesired {
  return readMeta(slug).grepai_watch === 'off' ? 'off' : 'auto';
}

function writeDesired(slug: string, desired: WatcherDesired): void {
  if (readDesired(slug) === desired) return;
  writeMeta(slug, { grepai_watch: desired });
}

function buildStatus(slug: string, watchers: WatcherLookup, now: number): WatcherStatus {
  const desired = readDesired(slug);
  const resolved = resolveProjectCwd(slug);
  const cwd = resolved.cwd;
  if (!cwd) {
    return {
      slug, state: 'no-cwd', desired, cwd: null, ...reportOf(resolved), has_grepai: false, pid: null,
      indexed_at: null, index_age_ms: null, index_bytes: null, supervision: null,
    };
  }

  const pid = watchers(slug, cwd);
  const has_grepai = existsSync(join(cwd, '.grepai'));
  const indexPath = join(cwd, '.grepai', INDEX_FILE);
  let indexed_at: number | null = null;
  let index_bytes: number | null = null;
  try {
    const st = statSync(indexPath);
    indexed_at = st.mtimeMs;
    index_bytes = st.size;
  } catch { /* no index */ }

  // A living watcher wins: it may have just started its initial scan,
  // in which case the index does not exist yet but the state is not "not indexed".
  const state: WatcherState = pid !== null ? 'running' : indexed_at === null ? 'not-indexed' : 'stopped';

  return {
    slug,
    state,
    desired,
    cwd,
    ...reportOf(resolved),
    has_grepai,
    pid,
    indexed_at,
    index_age_ms: indexed_at === null ? null : Math.max(0, now - indexed_at),
    index_bytes,
    supervision: restartGuard.view(slug),
  };
}

/** Status of all the known projects, sorted by ascending slug. */
export function listStatuses(): WatcherStatus[] {
  const watchers = scanWatchers();
  const now = Date.now();
  return listProjects()
    .map((slug) => buildStatus(slug, watchers, now))
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

export function getStatus(slug: string): WatcherStatus {
  return buildStatus(slug, scanWatchers(), Date.now());
}

/** getStatus without the remembered confirmations: for a caller about to
 *  signal the pid, which must not be a recycled one. */
function freshStatus(slug: string): WatcherStatus {
  return buildStatus(slug, scanWatchers(true), Date.now());
}

/** Name of the transient systemd unit carrying a project's watcher. */
export function watcherUnit(slug: string): string {
  return `grepai-watch-${slug}`;
}

/** Launches `grepai watch` in the project's cwd, through a transient systemd unit.
 *
 *  Why systemd-run and not a mere detached spawn: the orchestrator runs
 *  under a unit with `KillMode=control-group` (the default). A `systemctl restart
 *  timon-orchestrator` therefore SIGTERMs its WHOLE cgroup. `detached: true` opens a
 *  new process session but does NOT leave the cgroup — a watcher
 *  spawned directly would die at every redeployment, which is exactly the
 *  failure this module must remove. `systemd-run --user` puts the watcher
 *  in its own unit, hence its own cgroup, and it survives.
 *
 *  `--collect`: systemd cleans the unit up when it stops, otherwise a `failed`
 *  unit would remain and block the next start under the same name.
 *
 *  Idempotent: if a watcher already runs on this cwd, its status is returned
 *  without relaunching anything (two watchers on the same index would step on each other).
 *
 *  This is the manual start: it also clears the relaunch history, so a
 *  watcher reconciliation gave up on is supervised again. */
export async function startWatcher(slug: string): Promise<WatcherStatus> {
  const current = getStatus(slug);
  if (current.state === 'no-cwd') throw new Error(`project "${slug}" has no usable cwd`);
  // A start counts as consent to supervision: reconciliation takes
  // this project back over (and will relaunch it at the next boot).
  writeDesired(slug, 'auto');
  restartGuard.forget(slug);
  return launchWatcher(slug);
}

/** The launch itself, shared by the manual start and reconciliation. The
 *  latter must not go through `startWatcher`: clearing the history at every
 *  relaunch is what let a crashing watcher be respawned forever. */
async function launchWatcher(slug: string): Promise<WatcherStatus> {
  const current = getStatus(slug);
  if (current.state === 'no-cwd') throw new Error(`project "${slug}" has no usable cwd`);
  if (current.state === 'running') return current;

  // The project folder may not exist (project known by the DB alone).
  mkdirSync(projectDir(slug), { recursive: true });

  const services = getHost().services;
  services.start(watcherUnit(slug), 'grepai', ['watch'], current.cwd!);
  // The pid the unit has just been given is the process spawned above: it is
  // remembered as the watcher, so the wait below never lists processes.
  const spawned = services.pid?.(watcherUnit(slug)) ?? null;
  if (spawned !== null) confirmations.set(watcherUnit(slug), { pid: spawned, at: Date.now() });

  // systemd-run returns before the child process is visible in
  // /proc; without this short wait, the returned status would say "stopped"
  // right after a successful start.
  const deadline = Date.now() + START_TIMEOUT_MS;
  let status = getStatus(slug);
  while (status.state !== 'running' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, START_POLL_MS));
    status = getStatus(slug);
  }
  return status;
}

/** Window for waiting on the process's actual death after SIGTERM. */
const STOP_TIMEOUT_MS = 3000;
const STOP_POLL_MS = 100;

/** true as long as the pid still exists. `kill(pid, 0)` signals nothing, it tests. */
function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Stops the project's watcher. SIGTERM to let grepai flush its index
 *  cleanly — a SIGKILL during a .gob write would leave a corrupted index.
 *
 *  The actual death is awaited before reading the status again: /proc still exposes
 *  the process for the few dozen ms that follow the signal, and
 *  returning `running` right after a stop would show a wrong state in the UI.
 *
 *  Idempotent: no watcher → simply returns the current status. */
export async function stopWatcher(slug: string): Promise<WatcherStatus> {
  // A stop is ALWAYS deliberate (no automatic caller): it is
  // memorised even before signalling the process, so that a concurrent
  // reconciliation pass does not relaunch it right away.
  writeDesired(slug, 'off');
  restartGuard.forget(slug);
  const current = freshStatus(slug);
  if (current.pid === null) return current;

  // Nominal path: the transient unit we created. `services.stop` also removes
  // the unit, otherwise a later `systemd-run` with the same name would fail.
  getHost().services.stop(watcherUnit(slug));
  // Fallback: watcher launched by hand outside systemd (detected by the /proc scan),
  // hence without a unit to stop — the pid is signalled directly.
  if (isAlive(current.pid)) {
    try { process.kill(current.pid, 'SIGTERM'); } catch { /* already dead */ }
  }

  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (isAlive(current.pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, STOP_POLL_MS));
  }
  // Beyond the delay the real state is returned rather than forcing a SIGKILL:
  // a lingering watcher is less serious than a truncated index, and the next
  // UI poll will show it is still running.
  return getStatus(slug);
}

/** `grepai init` in the project's cwd, then start of the watcher.
 *
 *  Both are chained on purpose: `init` only writes a
 *  `.grepai/config.yaml`, no index. It is the watcher's initial scan that
 *  really builds the index — stopping after `init` would leave a project
 *  "under grepai" whose every search would return nothing, exactly the
 *  false positive we seek to eliminate.
 *
 *  Idempotent: an already initialised project goes straight to starting the
 *  watcher (`init` would refuse to rewrite the config). */
export async function initProject(slug: string): Promise<WatcherStatus> {
  const current = getStatus(slug);
  if (current.state === 'no-cwd') throw new Error(`project "${slug}" has no usable cwd`);

  if (!current.has_grepai) {
    const r = getHost().exec('grepai', ['init'], { cwd: current.cwd! });
    if (r.code !== 0) {
      throw new Error(`grepai init failed: ${(r.stderr || r.stdout).trim() || `code ${r.code}`}`);
    }
  }
  return startWatcher(slug);
}

/** Deletes the grepai index entirely then rebuilds it from scratch.
 *
 *  This action is deliberately distinct from a mere restart: a
 *  corrupted index or a stuck scan would survive the watcher's restart. `.grepai`
 *  is never deleted while the process is alive, because it could
 *  recreate files in the middle of the following initialisation. */
export async function rebuildProject(slug: string): Promise<WatcherStatus> {
  const current = getStatus(slug);
  if (current.state === 'no-cwd') throw new Error(`project "${slug}" has no usable cwd`);

  const stopped = await stopWatcher(slug);
  if (stopped.pid !== null) {
    throw new Error('the grepai watcher did not stop; index kept to be safe');
  }

  rmSync(join(current.cwd!, '.grepai'), { recursive: true, force: true });
  return initProject(slug);
}

/* ── Reconciliation ────────────────────────────────────────────────────────
   The watchers run in TRANSIENT systemd units (`systemd-run
   --collect`): they are not persisted, so a reboot of the machine erases
   them all. Nothing relaunched them — on waking up, every index was
   frozen and one had to click project by project in the UI. This rule
   rebuilds the expected state: "every indexed and not disabled project has a
   living watcher". */

/** How automatic relaunches back off. A watcher that dies at once (corrupted
 *  index, broken binary, unreadable repo) used to be respawned at every pass
 *  for every project: on 17/12/2026 fifteen watchers failing on a truncated
 *  `index.gob` cost one fork every 5 s, forever. */
export type RestartPolicy = {
  /** wait after the first relaunch, doubled after each next one */
  baseMs: number;
  /** longest wait between two relaunches */
  capMs: number;
  /** relaunches without a watcher that lived, after which supervision gives up */
  maxRestarts: number;
  /** how long a relaunched watcher must live for its history to be cleared */
  stableMs: number;
};

export const RESTART_POLICY: RestartPolicy = {
  baseMs: 2 * 60_000,
  capMs: 30 * 60_000,
  maxRestarts: 5,
  stableMs: 60_000,
};

type RestartRecord = {
  restarts: number;
  lastStartAt: number;
  retryAt: number;
  gaveUp: boolean;
  /** the project as it was at the last relaunch: a change there (another
   *  cwd, a new `grepai init`) is a reason to try again */
  fingerprint: string;
  lastError: string | null;
};

export type RestartDecision =
  /** relaunch now */
  | 'start'
  /** backing off: not before `retry_at` */
  | 'wait'
  /** gives up on this pass: to be logged once */
  | 'give-up'
  /** already given up */
  | 'gave-up';

/**
 * Exponential backoff and circuit breaker for automatic relaunches, one
 * record per project. In memory on purpose: a daemon restart allows one more
 * round of at most `maxRestarts` relaunches, which costs little, while a
 * persisted breaker would outlive the fix (a grepai upgrade) it waits for.
 */
export class RestartGuard {
  private readonly records = new Map<string, RestartRecord>();

  constructor(
    private readonly policy: RestartPolicy = RESTART_POLICY,
    private readonly now: () => number = Date.now,
  ) {}

  /** The watcher is alive: once it has lived `stableMs` since the last
   *  relaunch, its history is cleared. A watcher seen alive a few ms after
   *  its spawn proves nothing — that is how the old counter was fooled. */
  seenRunning(slug: string): void {
    const r = this.records.get(slug);
    if (r && this.now() - r.lastStartAt >= this.policy.stableMs) this.records.delete(slug);
  }

  decide(slug: string, fingerprint: string): RestartDecision {
    const r = this.records.get(slug);
    if (!r) return 'start';
    if (r.fingerprint !== fingerprint) { this.records.delete(slug); return 'start'; }
    if (r.gaveUp) return 'gave-up';
    if (this.now() < r.retryAt) return 'wait';
    // A relaunch whose watcher is dead again by now has failed.
    if (r.restarts >= this.policy.maxRestarts) { r.gaveUp = true; return 'give-up'; }
    return 'start';
  }

  /** Records an automatic relaunch and schedules the earliest next one. */
  started(slug: string, fingerprint: string): void {
    const t = this.now();
    const prev = this.records.get(slug);
    const restarts = (prev?.restarts ?? 0) + 1;
    const wait = Math.min(this.policy.baseMs * 2 ** (restarts - 1), this.policy.capMs);
    this.records.set(slug, { restarts, lastStartAt: t, retryAt: t + wait, gaveUp: false, fingerprint, lastError: prev?.lastError ?? null });
  }

  noteError(slug: string, line: string | null): void {
    const r = this.records.get(slug);
    if (r) r.lastError = line;
  }

  /** Manual start or stop, project no longer supervised: a clean slate. */
  forget(slug: string): void {
    this.records.delete(slug);
  }

  view(slug: string): WatcherSupervision | null {
    const r = this.records.get(slug);
    if (!r) return null;
    return { restarts: r.restarts, retry_at: r.gaveUp ? null : r.retryAt, gave_up: r.gaveUp, last_error: r.lastError };
  }
}

const restartGuard = new RestartGuard();

/** Delay between two starts. grepai's initial scan is heavy (local
 *  embeddings): launching 7 watchers at once at boot brings the machine to its knees at
 *  the very moment the user has just switched it back on. */
const STAGGER_MS = 5000;

/** What a reconciliation pass needs from the outside world, injected so the
 *  pass is tested without a process, a project or a clock. */
export type ReconcileDeps = {
  list: () => WatcherStatus[];
  launch: (slug: string) => Promise<WatcherStatus>;
  fingerprint: (w: WatcherStatus) => string;
  lastError: (slug: string) => string | null;
  guard: RestartGuard;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  warn: (line: string) => void;
};

export async function reconcilePass(deps: ReconcileDeps): Promise<void> {
  let started = 0;
  for (const w of deps.list()) {
    if (w.state === 'running') { deps.guard.seenRunning(w.slug); continue; }
    // `not-indexed` is excluded on purpose: starting a watcher on a
    // project never initialised (`grepai init`) is the user's decision, not
    // bringing things back into line — and its initial scan is expensive.
    if (w.state !== 'stopped' || w.desired === 'off') { deps.guard.forget(w.slug); continue; }

    const fingerprint = deps.fingerprint(w);
    const decision = deps.guard.decide(w.slug, fingerprint);
    if (decision === 'give-up') {
      const error = deps.lastError(w.slug);
      deps.guard.noteError(w.slug, error);
      const restarts = deps.guard.view(w.slug)?.restarts ?? 0;
      deps.warn(`[grepai] watcher ${w.slug} died after each of ${restarts} restarts — automatic restart paused until a manual start or a change of the project${error ? `; last error: ${error}` : ''}`);
      continue;
    }
    if (decision !== 'start') continue;

    if (started > 0) await deps.sleep(STAGGER_MS);
    started++;
    // Recorded before the outcome is known: a watcher seen alive right after
    // its spawn may die a second later, only a later pass can tell.
    deps.guard.started(w.slug, fingerprint);
    try {
      const status = await deps.launch(w.slug);
      const next = deps.guard.view(w.slug);
      const attempt = next ? ` (restart ${next.restarts}, next one not before ${new Date(next.retry_at ?? 0).toISOString()})` : '';
      if (status.state === 'running') deps.log(`[grepai] watcher restarted — ${w.slug} (pid ${status.pid})${attempt}`);
      else deps.warn(`[grepai] watcher ${w.slug} did not stay up${attempt}`);
    } catch (err) {
      deps.warn(`[grepai] restart of ${w.slug} failed: ${(err as Error).message}`);
    }
  }
}

/** `config.yaml` changes on a new `grepai init`, a rebuild or a hand edit;
 *  the index itself does not count, since a watcher may rewrite it before dying. */
function projectFingerprint(w: WatcherStatus): string {
  let config = 0;
  try { config = statSync(join(w.cwd ?? '', '.grepai', 'config.yaml')).mtimeMs; } catch { /* no config */ }
  return `${w.cwd ?? ''}\0${config}`;
}

/** The last line of the watcher's log that names an error, for the warning
 *  and the UI: on 17/12/2026 it said `failed to load index`, which tells the
 *  user to rebuild rather than restart. */
function lastErrorLine(slug: string): string | null {
  const lines = tailWatcherLog(slug, 20).split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /error/i.test(l));
  return hit ? hit.slice(0, 300) : null;
}

/** A single pass at a time: the boot pass can last several dozen
 *  seconds (stagger), the interval must not overlap it. */
let reconciling = false;

export async function reconcileWatchers(): Promise<void> {
  if (reconciling) return;
  reconciling = true;
  try {
    await reconcilePass({
      list: listStatuses,
      launch: launchWatcher,
      fingerprint: projectFingerprint,
      lastError: lastErrorLine,
      guard: restartGuard,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => console.log(line),
      warn: (line) => console.warn(line),
    });
  } finally {
    reconciling = false;
  }
}

/** Last log lines of the watcher (diagnosis from the UI).
 *  The watcher running under a systemd unit, its output goes to the journal — not
 *  into a file we would manage (and would have to rotate) ourselves. */
export function tailWatcherLog(slug: string, lines = 40): string {
  try {
    const r = getHost().exec(
      'journalctl',
      ['--user', '-u', watcherUnit(slug), '-n', String(lines), '--no-pager', '-o', 'cat'],
    );
    return r.code === 0 ? r.stdout.trim() : '';
  } catch {
    // Host without journald: no log to show, it is not an error.
    return '';
  }
}
