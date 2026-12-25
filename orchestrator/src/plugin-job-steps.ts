/**
 * The runner of a job's plugin steps: the step kinds plugins contribute
 * (`kanban-step-registry.ts`), run by the daemon with no agent.
 *
 * - **When**: once every part of the job is complete, as a dependent of all
 *   its code roots would see it (`partsDepsGate`: each chain at its terminal
 *   step, approvals given, landed where it lands). Then the steps run one
 *   after the other, in the order the definition writes them, each once.
 * - **Outcome**: a step passes when its `run` answers `pass`, its output meets
 *   the fields its kind declares, and every proof on it holds. Anything else
 *   fails it: `fail`, an output that does not meet them, a proof that does
 *   not hold, a run or a proof that throws or outlives its time (the time is
 *   the kind's, bounded by `STEP_RUN_MAX_TIMEOUT_MS`). A failed step holds the
 *   job's dependents (`plugin-job-state.ts`), and the job's pilot and owner
 *   are told, once. A part run again (a re-dispatch) reopens the job: its
 *   plugin steps run anew once it is complete again.
 * - **Plugin gone**: a kind or proof no plugin provides now, or one another
 *   plugin than the frozen copy records provides, makes the step wait
 *   (`plugin_missing`), never a built-in fallback. Its pilot and owner are
 *   told, once; the step runs as soon as the plugin is back. The kind and
 *   every proof are looked up again after each awaited run or proof settles,
 *   before its outcome is applied: one gone meanwhile (or now another plugin
 *   or version than the one that answered) makes the step wait the same way,
 *   with the output of a run that passed kept: back, only the proofs are
 *   checked, the run (maybe a remote write) is not repeated.
 * - **Deadline**: an answer that comes after it is a `timeout`, discarded.
 *   Blocking work a plugin does after an `await` holds the daemon's thread
 *   and cannot be interrupted; the deadline bounds the outcome, not that work.
 * - **Secrets**: nothing a plugin writes in an error is repeated, neither its
 *   message nor its name: the log gives a fixed code, the plugin, the kind and
 *   the step; the notice the step and a fixed reason.
 *
 * Sweeps: every `SWEEP_MS`, on every task done, and on every change of the
 * registry. One sweep at a time; a step already running is never started
 * twice in this process (a `running` row left by a stopped daemon runs again).
 */
import { createContext, Script } from 'node:vm';
import { bus, type BusEvent } from './bus.js';
import { dbApi, type PluginJobStepRow, type TaskRow } from './db.js';
import { createNotification } from './notifications.js';
import { notifyUser } from './notify.js';
import {
  coveredRemoteSteps, isPluginProof, isPluginStepKind, type PipelineDefinition, type PipelineStep, type PluginConfigValue,
} from './pipeline-definition.js';
import {
  onStepRegistryChange, outputContractOf, registeredProof, registeredStepKind,
  type PluginStepJob, type RegisteredStepKind,
} from './kanban-step-registry.js';
import { readUserStepOutput, typeDefect } from './pipeline-step-output.js';
import {
  isCodeRoot, jobPluginPlan, pluginJobOf, pluginJobRows, type PluginJob,
} from './plugin-job-state.js';
import { partsDepsGate } from './task-deps-gate.js';
import { recipientForTask } from './wake.js';

export const SWEEP_MS = 30_000;

/** Why a step failed or waits; never a plugin's own text. */
export type PluginStepReason =
  | 'plugin_missing' | 'outcome_fail' | 'invalid_result' | 'invalid_output' | 'proof_failed'
  | 'timeout' | 'crashed' | 'config_invalid' | 'remote_writes_unrecorded';

export type PluginStepRun = { status: 'passed' | 'failed' | 'waiting'; reason: PluginStepReason | null; output: Record<string, unknown> | null };

/** Steps running in this process, by `<job>/<step>`. */
const running = new Set<string>();

class StepTimeout extends Error {
  constructor() { super('timeout'); this.name = 'StepTimeout'; }
}

/**
 * Calls a plugin's callback from a `vm` script whose timeout interrupts it: a
 * timer cannot fire while a callback holds the daemon's thread, but V8's
 * watchdog terminates whatever runs on it, the plugin's own code included
 * (`bounded-regex.ts` does the same for a plugin's patterns). What the
 * callback runs synchronously, up to its first `await`, is bounded this way.
 */
const sandbox: { call: () => unknown } = { call: () => undefined };
const CALL = new Script('call()');
const callContext = createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });

function callWithin<T>(fn: () => T | Promise<T>, ms: number): T | Promise<T> {
  sandbox.call = fn;
  try {
    return CALL.runInContext(callContext, { timeout: Math.max(1, ms) }) as T | Promise<T>;
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new StepTimeout();
    throw err;
  } finally {
    sandbox.call = () => undefined;
  }
}

/**
 * `fn()`, or a `StepTimeout` once `ms` passed (and `controller` aborted).
 * The synchronous part of the call is interrupted at the deadline
 * (`callWithin`); what it awaits afterwards is raced against a timer, and an
 * answer that settles after the deadline, whichever won the race, is a
 * timeout: the late result is discarded, never applied.
 *
 * The limit: a plugin runs in the daemon's process, so code it runs
 * synchronously after an `await` holds the daemon's thread and cannot be
 * interrupted (as for every host-side plugin hook). The deadline bounds the
 * step's outcome, not that work: the step fails as soon as the thread is back.
 */
async function bounded<T>(fn: () => T | Promise<T>, ms: number, controller?: AbortController): Promise<T> {
  const deadline = Date.now() + ms;
  let timer: NodeJS.Timeout | undefined;
  const timedOut = (): StepTimeout => { controller?.abort(); return new StepTimeout(); };
  try {
    let pending: T | Promise<T>;
    try {
      pending = callWithin(fn, ms);
    } catch (err) {
      if (err instanceof StepTimeout) controller?.abort();
      throw err;
    }
    const timeout = new Promise<never>((_, reject) => {
      // Not unref'd: a step still running keeps its own deadline alive.
      timer = setTimeout(() => reject(timedOut()), Math.max(0, deadline - Date.now()));
    });
    let value: T;
    try {
      value = await Promise.race([Promise.resolve(pending), timeout]);
    } catch (err) {
      // A throw after the deadline is a timeout too: the plugin had no answer in time.
      if (!(err instanceof StepTimeout) && Date.now() > deadline) throw timedOut();
      throw err;
    }
    // Blocking work after an await can delay the timer past the deadline and
    // let a late answer win the race: the clock, not the race, decides.
    if (Date.now() > deadline) throw timedOut();
    return value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A config value set no longer meets the kind's fields (the plugin changed them since). */
function configDefect(kind: RegisteredStepKind, config: Record<string, PluginConfigValue>): boolean {
  if (Object.keys(config).some((k) => !Object.hasOwn(kind.configFields, k))) return true;
  for (const [key, field] of Object.entries(outputContractOf(kind.configFields))) {
    const value = config[key];
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
      if (field.required) return true;
      continue;
    }
    if (typeDefect(field, value)) return true;
  }
  return false;
}

/** The step kind `id` names, if the plugin the copy records provides it now. */
function presentStepKind(def: PipelineDefinition, id: string): RegisteredStepKind | null {
  const entry = registeredStepKind(id);
  const recorded = def.plugins?.[id];
  return entry && (!recorded || recorded.plugin === entry.pluginId) ? entry : null;
}

/** The proof `id` names, if the plugin the copy records provides it now. */
function presentProof(def: PipelineDefinition, id: string): ReturnType<typeof registeredProof> | null {
  const entry = registeredProof(id);
  const recorded = def.plugins?.[id];
  return entry && (!recorded || recorded.plugin === entry.pluginId) ? entry : null;
}

/** Is every extension `step` names provided now, by the plugin the copy records? */
function extensionsPresent(def: PipelineDefinition, step: PipelineStep): boolean {
  return presentStepKind(def, step.kind) !== null
    && step.proof.filter(isPluginProof).every((p) => presentProof(def, p.id) !== null);
}

type Provider = { pluginId: string; pluginVersion: string };

/** Is `now` the registration that answered: the same plugin, at the same version? */
function sameProvider(now: Provider | null, ran: Provider): boolean {
  return now !== null && now.pluginId === ran.pluginId && now.pluginVersion === ran.pluginVersion;
}

/**
 * After an awaited run or proof settles, before its outcome is applied: is
 * every extension of the step still provided, by the plugin the copy records,
 * and is the one that answered still there at the version that answered? The
 * plugin may have been disabled, removed or updated while it was awaited.
 */
function stillProvided(
  def: PipelineDefinition, step: PipelineStep, kind: Provider, proof?: { id: string; ran: Provider },
): boolean {
  return extensionsPresent(def, step)
    && sameProvider(presentStepKind(def, step.kind), kind)
    && (!proof || sameProvider(presentProof(def, proof.id) ?? null, proof.ran));
}

/**
 * Calls the kind's `run` and reads its answer: `passed` with the validated
 * output when the run passed (its proofs are the caller's), `failed` otherwise.
 */
async function runKind(
  kind: RegisteredStepKind, step: PipelineStep, config: Record<string, PluginConfigValue>,
  job: PluginStepJob, ownerUserId: string | null, where: string,
): Promise<PluginStepRun> {
  const fail = (reason: PluginStepReason, output: Record<string, unknown> | null = null): PluginStepRun => ({ status: 'failed', reason, output });
  const controller = new AbortController();
  let result: unknown;
  try {
    result = await bounded(
      () => kind.run({ stepId: step.id, config: structuredClone(config), signal: controller.signal }, structuredClone(job), ownerUserId),
      kind.timeoutMs, controller,
    );
  } catch (err) {
    if (err instanceof StepTimeout) return fail('timeout');
    console.error(`[plugin-steps] ${where} threw (code: crashed)`);
    return fail('crashed');
  }
  if (!result || typeof result !== 'object') return fail('invalid_result');
  const { outcome, output: raw } = result as { outcome?: unknown; output?: unknown };
  if (outcome !== 'pass' && outcome !== 'fail') return fail('invalid_result');
  const reading = readUserStepOutput({ output: outputContractOf(kind.outputFields), proof: [] }, { output: raw ?? {} });
  if (!reading.ok) return fail('invalid_output');
  if (outcome === 'fail') return fail('outcome_fail', reading.output);
  return { status: 'passed', reason: null, output: reading.output };
}

/**
 * Runs one plugin step of a job and says how it ended; never throws. Pure of
 * storage: the caller records the result (`runPluginJobStep` tests it alone).
 *
 * `ranOutput` is the output of a run that already passed, kept on a step that
 * waits for an extension gone mid-run: the run is not repeated (it may have
 * written remotely), only the proofs are checked.
 */
export async function runPluginStep(
  def: PipelineDefinition, step: PipelineStep, job: PluginStepJob, ownerUserId: string | null = null,
  ranOutput: Record<string, unknown> | null = null,
): Promise<PluginStepRun> {
  const fail = (reason: PluginStepReason, output: Record<string, unknown> | null = null): PluginStepRun => ({ status: 'failed', reason, output });
  const missing = (output: Record<string, unknown> | null = null): PluginStepRun => ({ status: 'waiting', reason: 'plugin_missing', output });
  if (!isPluginStepKind(step.kind) || !extensionsPresent(def, step)) return missing(ranOutput);
  const kind = presentStepKind(def, step.kind)!;
  // Plugin errors are logged as a fixed code with the plugin and the kind:
  // never their name or message, which the plugin writes and may quote a secret.
  const where = `step ${step.id} (${kind.kind}, plugin ${kind.pluginId}) of job ${job.id}`;

  let output: Record<string, unknown>;
  if (ranOutput) {
    output = ranOutput;
  } else {
    // A remote write is a person's decision recorded on the definition, step
    // by step: a step it does not cover (a plugin that started to write
    // remotely since the pipeline was saved, a record taken before this step
    // joined) does not write.
    if (kind.writesRemote && !coveredRemoteSteps(def).includes(step.id)) return fail('remote_writes_unrecorded');
    const config = step.config ?? {};
    if (configDefect(kind, config)) return fail('config_invalid');
    const ran = await runKind(kind, step, config, job, ownerUserId, where);
    // Gone while its run was awaited: the step waits, never a pass nor a
    // terminal failure. A run that passed keeps its output, so the plugin
    // back does not run it again (it may have written remotely).
    if (!stillProvided(def, step, kind)) return missing(ran.status === 'passed' ? ran.output : null);
    if (ran.status !== 'passed') return ran;
    output = ran.output ?? {};
  }

  for (const proof of step.proof) {
    if (!isPluginProof(proof)) continue;
    // Looked up again before each check: the run and the earlier proofs were
    // awaited, and the plugin may have gone meanwhile.
    const registered = presentProof(def, proof.id);
    if (!registered) return missing(output);
    let held: unknown;
    let error: 'timeout' | 'threw' | null = null;
    try {
      held = await bounded(() => registered.check(structuredClone(output[proof.field]), structuredClone(proof.settings ?? {})), registered.timeoutMs);
    } catch (err) {
      error = err instanceof StepTimeout ? 'timeout' : 'threw';
    }
    // The same after the proof settles: an extension gone while it was
    // awaited makes the step wait, whatever the proof answered.
    if (!stillProvided(def, step, kind, { id: proof.id, ran: registered })) return missing(output);
    // A proof that misses its deadline had no answer in time, like a run.
    if (error === 'timeout') return fail('timeout', output);
    if (error === 'threw') {
      console.error(`[plugin-steps] proof ${proof.id} (plugin ${registered.pluginId}) of ${where} threw (code: proof_failed)`);
      return fail('proof_failed', output);
    }
    if (held !== true) return fail('proof_failed', output);
  }
  return { status: 'passed', reason: null, output };
}

/** Is every part of the job complete, as a dependent of all its roots would see it? */
function partsComplete(job: PluginJob): boolean {
  if (job.roots.some((r) => r.status !== 'DONE')) return false;
  return partsDepsGate({ type: 'chore', deps: JSON.stringify(job.roots.map((r) => r.id)) }).ok;
}

const REASON_TEXT: Record<PluginStepReason, string> = {
  plugin_missing: 'the plugin that provides it is disabled, removed, or no longer provides this step or one of its proofs',
  outcome_fail: 'the plugin reported a failure',
  invalid_result: 'the plugin answered something other than a pass or a fail',
  invalid_output: 'what the plugin handed over does not meet the fields its step kind declares',
  proof_failed: 'one of its proofs does not hold',
  timeout: 'the plugin did not answer in time',
  crashed: 'the plugin threw an error',
  config_invalid: 'its settings no longer meet the fields the plugin declares',
  remote_writes_unrecorded: 'it writes on a remote system, and nobody allowed this pipeline to',
};

/** Tells the job's pilot and owner that a plugin step failed or waits; once per state. */
function notifyStep(job: PluginJob, step: PipelineStep, row: PluginJobStepRow): void {
  const root = job.roots[0]!;
  const waits = row.status === 'waiting';
  const reason = REASON_TEXT[(row.reason ?? 'crashed') as PluginStepReason] ?? row.reason;
  const title = waits ? `A plugin step waits: ${root.title}` : `A plugin step failed: ${root.title}`;
  const body = waits
    ? `Step ${step.id} of the job of task ${root.id} waits: ${reason}. Its dependents wait too; the step runs as soon as the plugin provides it again.`
    : `Step ${step.id} of the job of task ${root.id} failed: ${reason}. Its dependents wait. Re-dispatch a part of the job to run its plugin steps again, or take the job over by hand.`;
  try {
    notifyUser(title, body, { taskId: root.id, fromMission: root.mission_id, toAgent: recipientForTask(root).agent, type: 'alert' });
  } catch (err) {
    console.error(`[plugin-steps] pilot notice for job ${job.id} not sent: ${(err as Error).message}`);
  }
  try {
    createNotification({
      type: 'alert', title, body, taskId: root.id, missionId: root.mission_id ?? null,
      anchor: `plugin-step:${job.id}:${step.id}`, ownerUserId: root.owner_user_id ?? null,
    });
  } catch (err) {
    console.error(`[plugin-steps] notification for job ${job.id} not created: ${(err as Error).message}`);
  }
}

function parsedOutput(row: PluginJobStepRow): Record<string, unknown> | null {
  if (!row.output) return null;
  try {
    const value: unknown = JSON.parse(row.output);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null; // a row written by hand: the step runs anew
  }
}

function jobView(job: PluginJob, def: PipelineDefinition, rows: Map<string, PluginJobStepRow>): PluginStepJob {
  const outputs: Record<string, Record<string, unknown>> = {};
  for (const [stepId, row] of rows) {
    if (row.status !== 'passed' || !row.output) continue;
    try { outputs[stepId] = JSON.parse(row.output) as Record<string, unknown>; } catch { /* a row written by hand: skipped */ }
  }
  return {
    id: job.id,
    project: job.roots[0]!.project ?? null,
    pipeline: { id: def.id, version: def.version },
    parts: job.roots.map((r) => ({ taskId: r.id, title: r.title })),
    outputs,
  };
}

/**
 * Moves one job on: reopens it when a part runs again, otherwise runs its
 * next plugin step once its parts are complete. Returns the state it left the
 * job in, for the tests and logs.
 */
export async function advancePluginJob(job: PluginJob): Promise<'idle' | 'reopened' | 'passed' | 'running' | PluginJobStepRow['status']> {
  const plan = jobPluginPlan(job);
  if (!plan.ok) return 'idle';
  let rows = pluginJobRows(job.id);
  if (!partsComplete(job)) {
    if (rows.size > 0 && job.roots.some((r) => r.status !== 'DONE')) {
      dbApi.deletePluginJobSteps(job.id);
      return 'reopened';
    }
    return 'idle';
  }
  for (const step of plan.steps) {
    const row = rows.get(step.id);
    if (row?.status === 'passed') continue;
    if (row?.status === 'failed') return 'failed';
    const key = `${job.id}/${step.id}`;
    if (running.has(key)) return 'running';
    running.add(key);
    try {
      const kind = registeredStepKind(step.kind);
      const startedAt = Date.now();
      // Output kept on a step that is not finished is a run that already
      // passed and waits for its proofs (an extension gone mid-run): it is kept
      // through this attempt, so a stopped daemon resumes the proofs too.
      const ranOutput = row && (row.status === 'waiting' || row.status === 'running') ? parsedOutput(row) : null;
      dbApi.putPluginJobStep({
        job_id: job.id, step_id: step.id, kind: step.kind, status: 'running', reason: null,
        output: ranOutput ? JSON.stringify(ranOutput) : null,
        plugin_id: kind?.pluginId ?? null, plugin_version: kind?.pluginVersion ?? null,
        notified: row?.notified ?? 0, started_at: startedAt, finished_at: null,
      });
      // The callback acts as the owner of the root whose frozen copy supplied these steps.
      const result = await runPluginStep(plan.definition, step, jobView(job, plan.definition, rows), plan.root.owner_user_id ?? null, ranOutput);
      // A waiting step stays notified while it keeps waiting; a new failure is told.
      const alreadyTold = result.status === 'waiting' && row?.status === 'waiting' && row.notified === 1;
      const stored: Omit<PluginJobStepRow, 'updated_at'> = {
        job_id: job.id, step_id: step.id, kind: step.kind, status: result.status, reason: result.reason,
        output: result.output ? JSON.stringify(result.output) : null,
        plugin_id: kind?.pluginId ?? null, plugin_version: kind?.pluginVersion ?? null,
        notified: alreadyTold || result.status === 'passed' ? (alreadyTold ? 1 : 0) : 1,
        started_at: startedAt, finished_at: Date.now(),
      };
      dbApi.putPluginJobStep(stored);
      console.log(`[plugin-steps] job ${job.id} step ${step.id} (${step.kind}): ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
      if (result.status !== 'passed') {
        if (!alreadyTold) notifyStep(job, step, { ...stored, updated_at: Date.now() });
        return result.status;
      }
      rows = pluginJobRows(job.id);
    } finally {
      running.delete(key);
    }
  }
  return 'passed';
}

let sweeping: Promise<void> | null = null;
let again = false;

/** One pass over every job whose frozen pipeline names a plugin extension. */
export async function sweepPluginJobs(): Promise<void> {
  if (sweeping) { again = true; return sweeping; }
  sweeping = (async () => {
    do {
      again = false;
      const seen = new Set<string>();
      for (const root of dbApi.listPluginChainRoots()) {
        if (!isCodeRoot(root)) continue;
        const job = pluginJobOf(root);
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        try {
          await advancePluginJob(job);
        } catch {
          // A fixed text: an error from deeper down may carry a plugin's own words.
          console.error(`[plugin-steps] job ${job.id}: the sweep failed (code: sweep_error)`);
        }
      }
    } while (again);
  })().finally(() => { sweeping = null; });
  return sweeping;
}

/** Starts the sweeps; returns their stop. */
export function startPluginJobSteps(intervalMs = SWEEP_MS): () => void {
  const kick = (): void => { void sweepPluginJobs(); };
  const timer = setInterval(kick, intervalMs);
  timer.unref?.();
  const offRegistry = onStepRegistryChange(kick);
  const onEvent = (ev: BusEvent): void => { if (ev.kind === 'task_done') kick(); };
  bus.on('event', onEvent);
  kick();
  return () => { clearInterval(timer); offRegistry(); bus.off('event', onEvent); };
}

/** For the tests: rows of a task's job, or none. */
export function pluginJobStepsOfRoot(root: TaskRow): PluginJobStepRow[] {
  return dbApi.listPluginJobSteps(pluginJobOf(root).id);
}
