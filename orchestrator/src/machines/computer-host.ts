/**
 * Remote computer use, HOST side (this daemon owns the screen).
 *
 * A person of this daemon paired another daemon (where an agent runs) into
 * their fleet, then turned on "share my computer" for that machine. For every
 * such machine this daemon OPENS the channel — the agent daemon has no way in:
 *
 *   POST /api/computer/hosts/hello   every 15 s: who I am, what my desktop says
 *   GET  /api/computer/hosts/next    long-poll: one command at a time, or 204
 *   POST /api/computer/hosts/result  the answer to that command
 *
 * all with the sealed device token of the fleet entry (`machineRequest`).
 *
 * Each command is executed by the local desktop provider as an AGENT, with the
 * applications of the command INTERSECTED with this machine's policy for that
 * agent, the stricter mode winning: the agent daemon filters with the agent's
 * own list, this side with the person's. "All applications" (the agent's or this computer's) is
 * resolved by `hostScope`. An agent absent from the policy is
 * refused (`computer_remote_not_allowed`). `stop` from the agent daemon is
 * accepted (stopping is always allowed, as a person's act); `resume` and the
 * set-up commands are never taken from the network. Every command is journaled
 * with its origin machine and agent, never the typed text.
 *
 * A lost link retries with a bounded exponential backoff; the loop ends when
 * sharing is turned off, the machine is removed or re-paired, the device is
 * refused (401), or the module stops.
 */
import { hostname } from 'node:os';
import { z } from 'zod';
import { apiError } from '../api-error.js';
import { dbApi } from '../db.js';
import { DEFAULT_COMPUTER_USE_EXCLUDED_APPS } from '../agent-config.js';
import { loosestComputerUseMode, stricterComputerUseMode, type ComputerUseMode } from '../computer-use-mode.js';
import { callNativeComputer, computerErrorBody, NativeComputerError } from '../native-computer-provider.js';
import { commandTimeout, isComputerCommand, isGuardedComputerCommand, journalArgs, parseGuardedComputerCommand, SCHEMAS } from '../plugins-bundled/computer-use/routes.js';
import { machineRequest, type MachineResolver } from './client.js';
import { pendingConsentAgents, recordConsentRequest } from './computer-consent.js';
import {
  getMachineById, listSharedMachines, machineComputerPolicy, machineToken, recordMachineStatus,
  type ComputerHostPolicy, type MachineRow,
} from './store.js';

export const HOST_HELLO_MS = 15_000;
export const HOST_POLL_WAIT_S = 25;
/** The long-poll answers within `wait` seconds; the socket gets this margin on top. */
const POLL_MARGIN_MS = 10_000;
export const HOST_RECONCILE_MS = 30_000;
/** Same cap as the local route's `wait`. */
const WAIT_MAX_MS = 10_000;

export type HostTimings = { helloMs: number; pollWaitS: number; backoffBaseMs: number; backoffMaxMs: number };
const DEFAULT_TIMINGS: HostTimings = { helloMs: HOST_HELLO_MS, pollWaitS: HOST_POLL_WAIT_S, backoffBaseMs: 1_000, backoffMaxMs: 60_000 };

export type ComputerHostOptions = {
  timings?: Partial<HostTimings>;
  reconcileMs?: number;
  resolver?: MachineResolver;
  /** Test seam: the local desktop provider. */
  call?: typeof callNativeComputer;
  /** Test seam: the name this computer announces. */
  hostName?: string;
};

type Mode = ComputerUseMode;
type AppEntry = { app: string; mode: Mode };
const MODES = ['foreground', 'virtual', 'background'] as const;

const commandSchema = z.object({
  id: z.string().min(1).max(128),
  agent: z.string().min(1).max(200),
  missionId: z.string().max(128).nullable().optional(),
  command: z.string().min(1).max(64),
  args: z.record(z.string(), z.unknown()).optional(),
  allowedApps: z.array(z.object({ app: z.string().max(200), mode: z.enum(MODES) })).max(200).optional(),
  allApps: z.boolean().optional(),
  excludedApps: z.array(z.string().max(200)).max(200).optional(),
  mode: z.enum(MODES).optional(),
}).passthrough();
type HostCommand = z.infer<typeof commandSchema>;

/** The answer posted to `/hosts/result`, minus the id. */
export type HostOutcome =
  | { ok: true; result: unknown }
  | { ok: false; status: number; code: string; message: string; params?: Record<string, string | number> };

const norm = (app: string): string => app.trim().toLowerCase();

/** What the desktop may drive: the applications in BOTH lists, in the stricter mode. */
export function intersectApps(commandApps: readonly AppEntry[], policyApps: readonly AppEntry[]): AppEntry[] {
  const own = new Map(policyApps.map((entry) => [norm(entry.app), entry]));
  const out: AppEntry[] = [];
  const seen = new Set<string>();
  for (const wanted of commandApps) {
    const key = norm(wanted.app);
    const allowed = own.get(key);
    if (!allowed || seen.has(key)) continue;
    seen.add(key);
    out.push({ app: allowed.app, mode: stricterComputerUseMode(wanted.mode, allowed.mode) });
  }
  return out;
}

export type HostScope = { apps: AppEntry[]; mode: Mode; allApps: boolean; excludedApps: string[] };

/**
 * What the desktop may drive for one command: the agent's side (`cmd`) against this computer's policy for it.
 * Both "All applications": every application but the union of the exclusions. One side only: the other
 * side's list, minus the exclusions of the "All applications" side. Neither: the listed applications in
 * both. The stricter mode always wins; an application reached through an "All applications" side takes
 * the agent's default mode (this computer's policy has none).
 */
export function hostScope(
  cmd: Pick<HostCommand, 'allowedApps' | 'allApps' | 'excludedApps' | 'mode'>,
  entry: ComputerHostPolicy['agents'][number],
): HostScope {
  const agentAll = cmd.allApps === true;
  const hostAll = entry.allApps === true;
  const agentMode: Mode = cmd.mode ?? 'foreground';
  const agentApps = cmd.allowedApps ?? [];
  const agentExcluded = cmd.excludedApps ?? [];
  const hostExcluded = entry.excludedApps ?? [...DEFAULT_COMPUTER_USE_EXCLUDED_APPS];
  const strict = stricterComputerUseMode;
  // The default a list implies: the loosest of its modes (bare names never reach this side).
  const implied = (apps: readonly AppEntry[]): Mode => loosestComputerUseMode(apps.map((one) => one.mode));
  const without = (apps: readonly AppEntry[], excluded: readonly string[]): AppEntry[] => {
    const out = new Set(excluded.map(norm));
    return apps.filter((one) => !out.has(norm(one.app)));
  };
  if (agentAll && hostAll) {
    const seen = new Set<string>();
    const excludedApps = [...agentExcluded, ...hostExcluded].filter((name) => !seen.has(norm(name)) && seen.add(norm(name)));
    // The explicit entries of the agent keep the stricter of their mode and this computer's own entry for them.
    const apps = agentApps.map((own) => {
      const host = entry.apps.find((one) => norm(one.app) === norm(own.app));
      return { app: own.app, mode: strict(own.mode, host?.mode ?? 'foreground') };
    });
    return { apps, mode: agentMode, allApps: true, excludedApps };
  }
  if (agentAll) {
    // This computer's listed applications, each in the stricter of its mode and the one the agent holds for it.
    const apps = without(entry.apps, agentExcluded).map((host) => {
      const own = agentApps.find((one) => norm(one.app) === norm(host.app));
      return { app: host.app, mode: strict(host.mode, own?.mode ?? agentMode) };
    });
    return { apps, mode: implied(apps), allApps: false, excludedApps: [] };
  }
  if (hostAll) {
    const apps = without(agentApps, hostExcluded).map((own) => {
      const host = entry.apps.find((one) => norm(one.app) === norm(own.app));
      return { app: own.app, mode: strict(own.mode, host?.mode ?? 'foreground') };
    });
    return { apps, mode: implied(apps), allApps: false, excludedApps: [] };
  }
  const apps = intersectApps(agentApps, entry.apps);
  return { apps, mode: implied(apps), allApps: false, excludedApps: [] };
}

function refusal(error: NativeComputerError): HostOutcome {
  return { ok: false, status: error.status, code: error.body.code, message: error.body.error };
}

/** Commands a person may give from the agent daemon: stopping only. The rest of the set-up is this computer's. */
const REMOTE_PERSON_COMMANDS = new Set(['stop']);
// Minimising Timon needs the approval of the person in front of it: the agent daemon's card is not theirs.
const NEVER_REMOTE = new Set(['resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'cursor_settings', 'restart_app', 'a11y_probe_app', 'minimize_timon', 'restore_timon']);

/** One command against this computer's policy, run by the local desktop. */
export async function executeHostCommand(
  machine: Pick<MachineRow, 'name' | 'computer_share' | 'computer_policy'> & Partial<Pick<MachineRow, 'id' | 'owner_user_id'>>,
  cmd: HostCommand,
  call: typeof callNativeComputer,
): Promise<HostOutcome> {
  try {
    const guarded = isGuardedComputerCommand(cmd.command) ? parseGuardedComputerCommand(cmd.command, cmd.args) : null;
    if (isGuardedComputerCommand(cmd.command) && !guarded) {
      return refusal(new NativeComputerError(apiError('computer_args_invalid', 'Invalid arguments for this computer command.'), 400));
    }
    const command = guarded?.command ?? cmd.command;
    if (!isComputerCommand(command)) return refusal(new NativeComputerError(apiError('computer_command_unknown', 'Unknown computer command.'), 400));
    if (NEVER_REMOTE.has(cmd.command)) {
      return refusal(new NativeComputerError(apiError('computer_command_user_only', 'Stopping, resuming and setting up computer control is reserved for the user.'), 403));
    }
    const policy: ComputerHostPolicy = machineComputerPolicy(machine);
    if (!policy.share) {
      return refusal(new NativeComputerError(apiError('computer_unavailable', 'Sharing this computer was turned off.'), 503));
    }
    const parsed = SCHEMAS[command].safeParse(guarded?.args ?? cmd.args ?? {});
    if (!parsed.success) return refusal(new NativeComputerError(apiError('computer_args_invalid', 'Invalid arguments for this computer command.'), 400));
    const args = parsed.data as Record<string, unknown>;
    // Stopping is always allowed: no policy entry is needed, and it acts as the person it comes from.
    if (REMOTE_PERSON_COMMANDS.has(cmd.command)) return { ok: true, result: await call(cmd.command, args, 'human') };
    const entry = policy.agents.find((candidate) => candidate.agent === cmd.agent);
    // A refusal leaves a request for the person of this computer (their decision, in Settings › Machines).
    const hostExcluded = new Set((entry?.excludedApps ?? [...DEFAULT_COMPUTER_USE_EXCLUDED_APPS]).map(norm));
    // With "All applications" on this computer, an application not excluded needs no request.
    const asked = (cmd.allowedApps ?? []).filter((wanted) => !(entry?.allApps === true && !hostExcluded.has(norm(wanted.app))) && !entry?.apps.some((have) => have.app.trim().toLowerCase() === wanted.app.trim().toLowerCase()));
    const wantsAll = cmd.allApps === true && entry?.allApps !== true;
    if ((!entry || asked.length > 0 || wantsAll) && machine.id && machine.owner_user_id) {
      recordConsentRequest({ id: machine.id, name: machine.name, owner_user_id: machine.owner_user_id }, cmd.agent, asked, Date.now(), wantsAll);
    }
    if (!entry) {
      const denied = apiError('computer_remote_not_allowed',
        `This computer does not let the agent ${cmd.agent} from ${machine.name} control it. A request to allow it has appeared on the shared computer: the person there approves it in the Machines settings, then the agent can retry.`,
        { agent: cmd.agent, machine: machine.name });
      return { ok: false, status: 403, code: denied.code, message: denied.error, params: denied.params as Record<string, string | number> };
    }
    if (cmd.command === 'wait') {
      await new Promise((resolve) => setTimeout(resolve, Math.min(args.ms as number, WAIT_MAX_MS)));
      return { ok: true, result: { waited: args.ms } };
    }
    // "All applications" on either side is resolved here (see `hostScope`); the desktop still refuses
    // Timon's own windows and judges the window under a click against the result.
    const scope = hostScope(cmd, entry);
    return {
      ok: true,
      result: await call(cmd.command, guarded ?? args, 'agent', {
        allowedApps: scope.apps, mode: scope.mode, agent: cmd.agent,
        ...(scope.allApps ? { allApps: true, excludedApps: scope.excludedApps } : {}),
        ...commandTimeout(command),
      }),
    };
  } catch (error) {
    const body = computerErrorBody(error);
    return { ok: false, status: error instanceof NativeComputerError ? error.status : 502, code: body.code, message: body.error };
  }
}

function journal(machine: Pick<MachineRow, 'name'>, cmd: HostCommand, outcome: HostOutcome, started: number): void {
  if (cmd.command === 'prepare_action') return;
  const guarded = cmd.command === 'confirmed_action' ? parseGuardedComputerCommand(cmd.command, cmd.args) : null;
  const command = guarded?.command ?? cmd.command;
  // A failing journal never blocks the command it describes.
  try {
    dbApi.recordComputerJournal({
      agent: cmd.agent,
      origin: machine.name,
      mission_id: cmd.missionId ?? null,
      command,
      args: isComputerCommand(command) ? journalArgs(command, guarded?.args ?? cmd.args ?? {}) : { invalid: true },
      result: outcome.ok ? 'ok' : outcome.code,
      duration_ms: Date.now() - started,
    });
  } catch { /* best effort */ }
}

/** One machine's channel: hello timer plus the long-poll loop. */
class HostLink {
  stopped = false;
  private attempt = 0;
  private wake: (() => void) | null = null;
  private helloTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    /** The row this link started from: a new token or URL is a new link. */
    readonly machine: MachineRow,
    private readonly opts: { timings: HostTimings; resolver?: MachineResolver; call: typeof callNativeComputer; hostName: string },
  ) {}

  start(): void {
    void this.hello();
    this.helloTimer = setInterval(() => void this.hello(), this.opts.timings.helloMs);
    this.helloTimer.unref?.();
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
    this.wake?.();
  }

  /** The row as it is NOW; `null` once this link has no reason to live. */
  private current(): MachineRow | null {
    if (this.stopped) return null;
    const row = getMachineById(this.machine.id);
    if (!row || row.computer_share !== 1 || row.token_enc !== this.machine.token_enc || row.url !== this.machine.url) return null;
    return row;
  }

  private token(row: MachineRow): string | null {
    try {
      return machineToken(row);
    } catch {
      return null;
    }
  }

  /** The device is refused over there: nothing to retry until it is paired again. */
  private dead(): void {
    if (this.stopped) return;
    recordMachineStatus(this.machine.id, { status: 'unauthorized' });
    this.stop();
  }

  private async hello(): Promise<void> {
    const row = this.current();
    const token = row && this.token(row);
    if (!row || !token) return;
    let status: unknown = { available: false, stopped: false };
    try {
      status = await this.opts.call('status', {}, 'human');
    } catch { /* the desktop is not running: say so */ }
    try {
      const answer = await machineRequest(row.url, {
        method: 'POST', path: '/api/computer/hosts/hello', token, resolver: this.opts.resolver,
        body: { name: this.opts.hostName, platform: process.platform, status, pending: pendingConsentAgents(row.id) },
      });
      if (answer.status === 401) this.dead();
    } catch { /* the poll loop owns the backoff */ }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      this.wake = done;
    });
  }

  private async backoff(): Promise<void> {
    const { backoffBaseMs, backoffMaxMs } = this.opts.timings;
    const ceiling = Math.min(backoffMaxMs, backoffBaseMs * 2 ** Math.min(this.attempt, 20));
    this.attempt++;
    // ±20 %: a restarted host must not make every agent daemon see its channels reconnect in step.
    await this.sleep(Math.round(ceiling * (0.8 + Math.random() * 0.4)));
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const row = this.current();
      const token = row && this.token(row);
      if (!row || !token) {
        this.stop();
        return;
      }
      let answer;
      try {
        answer = await machineRequest(row.url, {
          method: 'GET', path: `/api/computer/hosts/next?wait=${this.opts.timings.pollWaitS}`, token, resolver: this.opts.resolver,
          timeoutMs: this.opts.timings.pollWaitS * 1000 + POLL_MARGIN_MS,
        });
      } catch {
        if (!this.stopped) await this.backoff();
        continue;
      }
      if (this.stopped) {
        // A command taken after sharing ended is answered, not executed.
        if (answer.status === 200) await this.refuseStopped(row, token, answer.json);
        return;
      }
      if (answer.status === 401) {
        this.dead();
        return;
      }
      if (answer.status === 204) {
        this.attempt = 0;
        continue;
      }
      const parsed = answer.status === 200 ? commandSchema.safeParse(answer.json) : null;
      if (!parsed?.success) {
        await this.backoff();
        continue;
      }
      this.attempt = 0;
      await this.run(row, token, parsed.data);
    }
  }

  private async refuseStopped(row: MachineRow, token: string, json: unknown): Promise<void> {
    const parsed = commandSchema.safeParse(json);
    if (!parsed.success) return;
    await this.post(row, token, parsed.data.id, { ok: false, status: 503, code: 'computer_unavailable', message: 'Sharing this computer was turned off.' });
  }

  private async run(row: MachineRow, token: string, cmd: HostCommand): Promise<void> {
    const started = Date.now();
    // The policy is read again for every command: a change applies at once.
    const fresh = this.current() ?? { ...row, computer_share: 0 };
    const outcome = await executeHostCommand(fresh, cmd, this.opts.call);
    journal(row, cmd, outcome, started);
    await this.post(row, token, cmd.id, outcome);
  }

  private async post(row: MachineRow, token: string, id: string, outcome: HostOutcome): Promise<void> {
    const body = outcome.ok
      ? { id, ok: true, result: outcome.result }
      : { id, ok: false, status: outcome.status, code: outcome.code, message: outcome.message, ...(outcome.params ? { params: outcome.params } : {}) };
    try {
      const answer = await machineRequest(row.url, {
        method: 'POST', path: '/api/computer/hosts/result', token, resolver: this.opts.resolver, body,
      });
      if (answer.status === 401) this.dead();
    } catch { /* the agent daemon times the command out by itself (504) */ }
  }
}

/** Every machine whose person turned sharing on, one channel each. */
export class ComputerHostRelay {
  private readonly links = new Map<string, HostLink>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly timings: HostTimings;

  constructor(private readonly opts: ComputerHostOptions = {}) {
    this.timings = { ...DEFAULT_TIMINGS, ...opts.timings };
  }

  start(): void {
    this.reconcile();
    this.timer = setInterval(() => this.reconcile(), this.opts.reconcileMs ?? HOST_RECONCILE_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const link of this.links.values()) link.stop();
    this.links.clear();
  }

  /** Aligns the channels on the fleet: sharing on starts one, off or removed stops it. */
  reconcile(): void {
    let rows: MachineRow[];
    try {
      rows = listSharedMachines();
    } catch (err) {
      console.warn(`[machines] computer host cannot read the fleet: ${(err as Error).message}`);
      return;
    }
    const present = new Set<string>();
    for (const row of rows) {
      present.add(row.id);
      const link = this.links.get(row.id);
      if (link && !link.stopped && link.machine.token_enc === row.token_enc && link.machine.url === row.url) continue;
      link?.stop();
      const next = new HostLink(row, {
        timings: this.timings, resolver: this.opts.resolver, call: this.opts.call ?? callNativeComputer, hostName: this.opts.hostName ?? hostname(),
      });
      this.links.set(row.id, next);
      next.start();
    }
    for (const [id, link] of this.links) {
      if (present.has(id)) continue;
      link.stop();
      this.links.delete(id);
    }
  }

  /** Machines with a live channel, for the tests and diagnostics. */
  active(): string[] {
    return [...this.links].filter(([, link]) => !link.stopped).map(([id]) => id);
  }
}

let running: ComputerHostRelay | null = null;

/** Started by the `@timon/machines` module; the returned function stops it. */
export function startComputerHost(opts: ComputerHostOptions = {}): () => void {
  running?.stop();
  const relay = new ComputerHostRelay(opts);
  running = relay;
  relay.start();
  return () => {
    relay.stop();
    if (running === relay) running = null;
  };
}

/** The policy or the fleet changed: align at once rather than at the next tick. */
export function computerHostChanged(): void {
  running?.reconcile();
}
