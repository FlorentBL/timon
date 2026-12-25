/**
 * "What works on this machine" (GH #126): one verdict per module the machine can
 * affect, computed once by `diagnose()` from the facts it already measured, and
 * read as it is by `timon doctor`, the support report and Settings. Nothing is
 * detected here: a second reading of the machine is how two screens end up
 * contradicting each other.
 *
 * Never imports the database: the support report runs while an update waits.
 */
import { z } from 'zod';
import { CATALOG } from './kernel/catalog.js';
import { installCommandFor } from './host/machine.js';
import { INSTALL_SCRIPT_COMMAND } from './host/built-in-browser-status.js';
import type { ContainersSuppression } from './host/containers-policy.js';
import type { BuiltInBrowserProblem, BuiltInBrowserReport, DoctorReport } from './plugins/sdk-contract/system.js';

/** Start of the doctor's blocker when no AI CLI and no provider can run a mission. */
export const NO_BACKEND_BLOCKER = 'no LLM backend installed';
/** Start of the doctor's blocker when the configuration demands Docker and it cannot be used. */
export const DOCKER_REQUIRED_BLOCKER = 'host.docker is "required" but Docker is unusable';

/**
 * Programs whose install command is not to be trusted: npm unpublished `grepai` (checked
 * December 2026), so the command fails, and anyone could take the name over.
 */
const UNVERIFIED_INSTALL: ReadonlySet<string> = new Set(['grepai']);

const ActionSchema = z.object({
  /** What the screen translates; `text` is its English form. */
  code: z.string(),
  text: z.string(),
  params: z.record(z.string(), z.string()).optional(),
  /** The exact command a person runs; `null` when the action is not one. Timon never runs it. */
  command: z.string().nullable(),
});

const ReasonSchema = z.object({
  code: z.string(),
  text: z.string(),
  params: z.record(z.string(), z.string()).optional(),
  action: ActionSchema.nullable(),
});

const ItemSchema = z.object({
  id: z.string(),
  state: z.enum(['ok', 'limited', 'off']),
  reasons: z.array(ReasonSchema),
});

export type ReadinessAction = z.infer<typeof ActionSchema>;
export type ReadinessReason = z.infer<typeof ReasonSchema>;
export type ReadinessItem = z.infer<typeof ItemSchema>;
export type ReadinessState = ReadinessItem['state'];

export type ReadinessFacts = Pick<DoctorReport,
  'platform' | 'linux' | 'binaries' | 'capabilities' | 'docker' | 'systemd' | 'terminal'
  | 'builtInBrowser' | 'missionIsolation' | 'storage' | 'blockers'> & {
  /** `host.gui: "disabled"`. */
  guiDisabled?: boolean;
  /** Why this daemon starts no container, whatever Docker answers: `host.docker` or `containersSuppression`. */
  containersOff?: 'configured' | ContainersSuppression['reason'];
  /** The blocker `missionIsolationNow` raised, which the isolation verdict already says. */
  isolationBlocker?: string | null;
  /** `NO_MECHANISM_REMEDY` of `host/fence.ts`, handed over: that module loads the Timon paths. */
  fenceRemedy?: string;
};

const say = (code: string, text: string, command: string | null = null): ReadinessAction => ({ code, text, command });
const NOTHING = say('nothing', 'Nothing to do on this machine.');

/** The command that installs a program here, or the sentence that says to do it by hand. */
function install(facts: ReadinessFacts, name: string): ReadinessAction {
  const command = UNVERIFIED_INSTALL.has(name) ? null : facts.binaries.find((b) => b.name === name)?.installCommand
    ?? installCommandFor(name, { platform: facts.platform, packageManager: facts.linux?.packageManager ?? null });
  // macOS answers for `node` with what its installer does, which is no command to paste.
  return command && !command.startsWith('Install ')
    ? say('run', command, command)
    : { ...say('install-manually', `Install ${name} with your system's tools.`), params: { name } };
}

function dockerAction(facts: ReadinessFacts): ReadinessAction {
  if (!facts.docker.present) return install(facts, 'docker');
  if (/permission denied/i.test(facts.docker.detail)) return say('docker-access', 'Give this account access to the Docker daemon.');
  return facts.platform === 'linux' && facts.systemd
    ? say('run', 'sudo systemctl start docker', 'sudo systemctl start docker')
    : say('start-docker', 'Start Docker, or your container engine.');
}

/** No `containers` capability: switched off on purpose, unusable, or not there yet when Timon started. */
function missingContainers(facts: ReadinessFacts): ReadinessReason {
  const off = facts.containersOff;
  if (off === 'configured') {
    return { code: 'containers-disabled', text: 'host.docker is "disabled".', action: say('enable-containers', 'Set host.docker to "auto" in timon.config.json.') };
  }
  if (off === 'flag') {
    return { code: 'containers-flag', text: 'TIMON_NO_CONTAINERS is set.', action: say('unset-no-containers', 'Unset TIMON_NO_CONTAINERS, then restart Timon.') };
  }
  if (off) return { code: 'containers-witness', text: 'containers are off for a test or a Timon home in a temporary folder.', action: NOTHING };
  if (facts.docker.usable) {
    return { code: 'containers-late', text: 'Docker answers now, but did not when Timon started.', action: say('restart', 'Restart Timon.') };
  }
  return {
    code: 'missing-containers', text: `no usable container engine (${facts.docker.detail}).`,
    params: { detail: facts.docker.detail }, action: dockerAction(facts),
  };
}

function missingCapability(facts: ReadinessFacts, capability: string): ReadinessReason {
  const reason = (action: ReadinessAction, text: string): ReadinessReason => ({
    code: `missing-${capability}`, text, params: { capability }, action,
  });
  switch (capability) {
    case 'git': return reason(install(facts, 'git'), 'git is not installed.');
    case 'grepai': return reason(install(facts, 'grepai'), 'grepai is not installed.');
    case 'containers': return missingContainers(facts);
    case 'systemd': return reason(NOTHING, 'it needs systemd, which this machine does not have.');
    case 'gui': return facts.guiDisabled
      ? { ...reason(say('enable-gui', 'Remove "gui": "disabled" from "host" in timon.config.json.'), 'host.gui is "disabled".'), code: 'gui-disabled' }
      : reason(NOTHING, 'no graphical session on this machine.');
    default: return reason(NOTHING, `host capability unavailable: ${capability}.`);
  }
}

function item(id: string, state: ReadinessState, reasons: ReadinessReason[] = []): ReadinessItem {
  return { id, state, reasons };
}

/** The catalogue's own verdict: what `requires` switches off and `recommends` reduces. */
function catalogItems(facts: ReadinessFacts): ReadinessItem[] {
  const have = new Set(facts.capabilities);
  // A container engine that answers the capability probe and not the doctor's is not usable (GH #124).
  if (!facts.docker.usable || facts.containersOff) have.delete('containers');
  const off = new Set<string>();
  return CATALOG.flatMap((m) => {
    const needs = m.requires ?? [];
    const recommends = Object.entries(m.recommends ?? {});
    const dependency = (m.dependsOn ?? []).find((id) => off.has(id));
    const missing = needs.filter((c) => !have.has(c));
    if (missing.length) {
      off.add(m.id);
      const reasons = missing.map((c) => missingCapability(facts, c));
      // Installing one program is pointless while another need can never be met here.
      const final = reasons.filter((r) => r.action?.code === NOTHING.code);
      return [item(m.id, 'off', final.length ? final : reasons)];
    }
    if (dependency) {
      off.add(m.id);
      return [item(m.id, 'off', [{ code: 'depends', text: `it needs ${dependency}, which is not available.`, params: { module: dependency }, action: null }])];
    }
    const lost = recommends.filter(([c]) => !have.has(c));
    if (lost.length) {
      return [item(m.id, 'limited', lost.map(([c, effect]) => ({
        code: `reduced-${c}`, text: `${c} not found on this host: ${effect}.`, params: { capability: c },
        action: missingCapability(facts, c).action,
      })))];
    }
    return needs.length || recommends.length ? [item(m.id, 'ok')] : [];
  });
}

/** The action of a browser problem: its command when the fix is one, else the doctor's sentence under a code the screen translates. */
function browserAction(browser: BuiltInBrowserReport, problem: BuiltInBrowserProblem): ReadinessAction {
  const { id, fix } = problem;
  if (!fix) return NOTHING;
  const run = (command: string) => say('run', command, command);
  const sentence = (code: string): ReadinessAction => ({ ...say(code, fix), params: { unit: browser.unit ?? '' } });
  // A sudo line may carry an alternative or a follow-up in words: the command stops before it.
  if (fix.startsWith('sudo ')) return run(fix.split(' (')[0]!);
  if (/^(timon|systemctl) [^;,()]*$/.test(fix)) return run(fix);
  if (id === 'desktop-closed' || id === 'stale-provider') return sentence('open-app');
  if (id === 'host-appimage' || id === 'desktop-missing') return run(INSTALL_SCRIPT_COMMAND);
  if (id === 'no-provider') return run(`${INSTALL_SCRIPT_COMMAND} && timon service install`);
  if (id === 'host-turned-off') return sentence('turn-on-host');
  if (id === 'host-not-ready') return sentence('wait-host');
  if (id === 'no-fonts') return sentence('install-fonts');
  if (id === 'host-unit-stopped' || id === 'host-crash-loop') {
    return sentence(fix.startsWith('update or reinstall') ? 'repair-library' : 'read-log');
  }
  return say('as-given', fix);
}

function browserReason(browser: BuiltInBrowserReport, problem: BuiltInBrowserProblem): ReadinessReason {
  return {
    code: `browser-${problem.id}`, text: problem.message,
    params: { unit: browser.unit ?? '' }, action: browserAction(browser, problem),
  };
}

/** Why one doctor blocker stops missions. Every blocker gets a reason: none may stand beside "Works". */
function blockerReason(facts: ReadinessFacts, blocker: string): ReadinessReason {
  if (blocker === 'node not found') return { code: 'node-missing', text: 'node is not installed.', action: install(facts, 'node') };
  if (blocker.startsWith(NO_BACKEND_BLOCKER)) {
    const backends = facts.binaries.filter((b) => b.provider && b.installCommand);
    const suggested = backends.find((b) => b.provider?.suggested) ?? backends[0];
    return {
      code: 'no-backend', text: 'no AI CLI is installed.',
      action: suggested ? install(facts, suggested.name) : say('add-provider', 'Add a provider in Settings.'),
    };
  }
  if (blocker.startsWith(DOCKER_REQUIRED_BLOCKER)) {
    return {
      code: 'docker-required', text: blocker, params: { detail: facts.docker.detail },
      // A required Docker that answers can only be one this daemon did not see at start.
      action: facts.docker.usable ? say('restart', 'Restart Timon.') : dockerAction(facts),
    };
  }
  const browser = facts.builtInBrowser;
  const problem = browser?.problems.find((p) => p.id === 'no-sandbox' && blocker.startsWith(p.message));
  if (browser && problem) return browserReason(browser, problem);
  return { code: 'blocker', text: blocker, action: null };
}

function isolationCode(facts: ReadinessFacts): string {
  const iso = facts.missionIsolation;
  if (iso.configured === 'off') return 'isolation-off';
  if (iso.state === 'tampered') return 'isolation-tampered';
  if (facts.platform === 'win32') return 'isolation-windows';
  return iso.launch === 'refused' ? 'isolation-refused' : 'isolation-unfenced';
}

/** Missions: what stops them or weakens them, from the doctor's blockers and warnings. */
function missionsItem(facts: ReadinessFacts): ReadinessItem {
  const stops: ReadinessReason[] = facts.blockers
    .filter((b) => b !== facts.isolationBlocker)
    .map((b) => blockerReason(facts, b));
  const limits: ReadinessReason[] = [];
  const iso = facts.missionIsolation;
  if (!iso.enforced) {
    const action = iso.state === 'tampered' ? say('reinstall', 'Reinstall Timon.')
      : iso.configured === 'off' ? say('enable-fence', 'Set host.isolation.filesystem to "auto" in timon.config.json.')
      : facts.platform === 'linux' && facts.fenceRemedy ? say('fence-remedy', facts.fenceRemedy)
      : NOTHING;
    (iso.launch === 'refused' ? stops : limits).push({
      code: isolationCode(facts), text: iso.message, params: { detail: iso.reason ?? '—' }, action,
    });
  }
  // The one warning a provider's CLI carries: it runs on a Node.js Timon cannot find.
  for (const b of facts.binaries) {
    if (b.provider && b.ok && b.warning) {
      limits.push({ code: 'backend-nodeless', text: b.warning, params: { name: b.name }, action: install(facts, 'node') });
    }
  }
  if (facts.storage.low) {
    limits.push({ code: 'low-disk', text: 'the disk is almost full: the database may fail to write.', action: say('free-space', 'Free disk space.') });
  }
  const state: ReadinessState = stops.length ? 'off' : limits.length ? 'limited' : 'ok';
  return item('@timon/missions', state, [...stops, ...limits]);
}

/** Absent from the list when nobody measured it: an unknown is not reported as working. */
function terminalItem(facts: ReadinessFacts): ReadinessItem[] {
  const terminal = facts.terminal;
  if (!terminal) return [];
  return [terminal.available ? item('@timon/terminal-web', 'ok') : item('@timon/terminal-web', 'off', [{
    code: 'terminal-load', text: `its native module (node-pty) does not load here: ${terminal.reason ?? 'no reason given'}.`,
    params: { detail: terminal.reason ?? '—' }, action: NOTHING,
  }])];
}

function browserItem(facts: ReadinessFacts): ReadinessItem[] {
  const browser = facts.builtInBrowser;
  if (!browser) return [];
  const state: ReadinessState = browser.problems.some((p) => p.blocking) ? 'off' : browser.problems.length ? 'limited' : 'ok';
  return [item('@timon/browser-embedded', state, browser.problems.map((p) => browserReason(browser, p)))];
}

export function computeReadiness(facts: ReadinessFacts): ReadinessItem[] {
  return [missionsItem(facts), ...catalogItems(facts), ...terminalItem(facts), ...browserItem(facts)];
}

/** The verdicts of a doctor report read over the network; null from a daemon that has none. */
export function readinessOf(report: unknown): ReadinessItem[] | null {
  const parsed = z.object({ readiness: z.array(ItemSchema) }).safeParse(report);
  return parsed.success ? parsed.data.readiness : null;
}

export const READINESS_GROUPS: ReadonlyArray<{ state: ReadinessState; title: string }> = [
  { state: 'ok', title: 'Works' },
  { state: 'limited', title: 'Works with limits' },
  { state: 'off', title: 'Not available' },
];

/** The text `timon doctor` and the support report both print. */
export function readinessLines(items: readonly ReadinessItem[]): string[] {
  return READINESS_GROUPS.flatMap(({ state, title }) => {
    const group = items.filter((i) => i.state === state);
    if (!group.length) return [];
    if (state === 'ok') return [`${title}: ${group.map((i) => i.id).join(', ')}`];
    return [`${title}:`, ...group.flatMap((i) => i.reasons.map((r) =>
      `  - ${i.id}: ${r.text}${r.action ? `  →  ${r.action.command ?? r.action.text}` : ''}`))];
  });
}
