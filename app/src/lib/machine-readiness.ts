/**
 * The "what works on this machine" verdicts of `GET /api/doctor` (GH #126), as
 * Settings shows them. Copied from `orchestrator/src/readiness.ts`: the two
 * packages are independent. The daemon decides; this only puts words on it.
 */
import { t } from '@/lib/i18n';

export type ReadinessState = 'ok' | 'limited' | 'off';
type Params = Record<string, string>;
export type ReadinessAction = { code: string; text: string; params?: Params; command: string | null };
export type ReadinessReason = { code: string; text: string; params?: Params; action: ReadinessAction | null };
export type ReadinessItem = { id: string; state: ReadinessState; reasons: ReadinessReason[] };

export const READINESS_STATES: readonly ReadinessState[] = ['ok', 'limited', 'off'];

/** The verdicts of a doctor answer; null from a daemon that has none. */
export function readinessFrom(body: unknown): ReadinessItem[] | null {
  const list = (body as { readiness?: unknown } | null)?.readiness;
  return Array.isArray(list) ? list as ReadinessItem[] : null;
}

const MODULES: Readonly<Record<string, string>> = {
  '@timon/missions': 'missions',
  '@timon/kanban': 'kanban',
  '@timon/git': 'git',
  '@timon/kanban-code': 'kanbanCode',
  '@timon/resources-guard': 'resourcesGuard',
  '@timon/grepai': 'grepai',
  '@timon/docker-supervision': 'dockerSupervision',
  '@timon/terminal-native': 'terminalNative',
  '@timon/terminal-web': 'terminalWeb',
  '@timon/browser-embedded': 'browser',
  '@timon/orchestrator-self': 'orchestratorSelf',
};

/** A module this window has no name for keeps its id. */
export function moduleName(id: string): string {
  const key = MODULES[id];
  return key ? t(`machineReadiness.module.${key}`) : id;
}

const REASONS: Readonly<Record<string, string>> = {
  'missing-git': 'missingGit',
  'missing-grepai': 'missingGrepai',
  'missing-containers': 'missingContainers',
  'containers-disabled': 'containersDisabled',
  'containers-flag': 'containersFlag',
  'containers-witness': 'containersWitness',
  'containers-late': 'containersLate',
  'docker-required': 'dockerRequired',
  'backend-nodeless': 'backendNodeless',
  'isolation-off': 'isolationOff',
  'isolation-tampered': 'isolationTampered',
  'isolation-windows': 'isolationWindows',
  'isolation-refused': 'isolationRefused',
  'isolation-unfenced': 'isolationUnfenced',
  'browser-stale-provider': 'browserStaleProvider',
  'browser-host-turned-off': 'browserHostOff',
  'browser-host-appimage': 'browserAppimage',
  'browser-desktop-missing': 'browserProgramMissing',
  'browser-host-unit-missing': 'browserUnitMissing',
  'browser-host-unit-stopped': 'browserUnitStopped',
  'browser-host-crash-loop': 'browserCrashLoop',
  'browser-host-not-ready': 'browserNotReady',
  'browser-desktop-closed': 'browserDesktopClosed',
  'browser-no-provider': 'browserNoProvider',
  'browser-no-fonts': 'browserNoFonts',
  'browser-no-sandbox': 'browserNoSandbox',
  'missing-systemd': 'missingSystemd',
  'missing-gui': 'missingGui',
  'gui-disabled': 'guiDisabled',
  'reduced-git': 'reducedGit',
  depends: 'depends',
  'node-missing': 'nodeMissing',
  'no-backend': 'noBackend',
  'terminal-load': 'terminalLoad',
  'low-disk': 'lowDisk',
};

/** The other reasons are the doctor's own diagnostics, shown in its words like the rest of them. */
export function reasonText(reason: ReadinessReason): string {
  const key = REASONS[reason.code];
  if (!key) return reason.text;
  const module = reason.params?.module;
  return t(`machineReadiness.reason.${key}`, { ...reason.params, ...(module ? { module: moduleName(module) } : {}) });
}

const ACTIONS: Readonly<Record<string, string>> = {
  nothing: 'nothing',
  'install-manually': 'installManually',
  'enable-gui': 'enableGui',
  'enable-fence': 'enableFence',
  'fence-remedy': 'fenceRemedy',
  'docker-access': 'dockerAccess',
  'start-docker': 'startDocker',
  'enable-containers': 'enableContainers',
  'unset-no-containers': 'unsetNoContainers',
  restart: 'restart',
  'open-app': 'openApp',
  'turn-on-host': 'turnOnHost',
  'wait-host': 'waitHost',
  'install-fonts': 'installFonts',
  'repair-library': 'repairLibrary',
  'read-log': 'readLog',
  reinstall: 'reinstall',
  'add-provider': 'addProvider',
  'free-space': 'freeSpace',
};

/** The sentence of an action that is not a command. */
export function actionText(action: ReadinessAction): string {
  const key = ACTIONS[action.code];
  return key ? t(`machineReadiness.action.${key}`, action.params) : action.text;
}
