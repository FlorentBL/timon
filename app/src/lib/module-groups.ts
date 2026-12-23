/**
 * How the modules of the product are grouped on their screen: by what a person
 * uses them for. Every module of the daemon's catalog is named here
 * (`module-groups.test.ts` fails on a missing one); one the app does not know,
 * from a newer daemon, falls in the foundation.
 */
import type { ModuleOffCause } from './module-off-reason';
import { moduleOffCause } from './module-off-reason';
import { t } from './i18n';
import { pluginGalleryLabel, type PluginPublic } from './plugin-gallery';

export const MODULE_GROUPS = ['work', 'chat', 'connections', 'machine', 'foundation'] as const;
export type ModuleGroup = (typeof MODULE_GROUPS)[number];

const MEMBERS: Record<ModuleGroup, readonly string[]> = {
  work: [
    'agents', 'missions', 'company', 'agents-projects', 'bots', 'projects', 'memory', 'kanban', 'git',
    'kanban-code', 'todo-outcomes', 'triggers', 'routines', 'workflows', 'dreams', 'vault',
  ],
  chat: ['ui-documents', 'files-widget', 'skills-widget', 'mcp-widget', 'agent-chat', 'tts', 'gpt-live', 'video-factory'],
  connections: [
    'backends', 'mcp-apps', 'google-connector', 'notifications', 'web-push', 'chrome-extension', 'telegram',
    'machines', 'marketplace',
  ],
  machine: [
    'resources-guard', 'grepai', 'docker-supervision', 'browser-embedded', 'browser-recording',
    'browser-annotations', 'computer-use', 'terminal-native', 'terminal-web',
  ],
  foundation: [
    'db', 'settings', 'http', 'users', 'plugins', 'secrets-vault', 'ui-layout', 'ui-theme', 'orchestrator-self',
    'web-app', 'updates', 'telemetry',
  ],
};

export const GROUPED_MODULES: ReadonlyMap<string, ModuleGroup> = new Map(
  MODULE_GROUPS.flatMap((group) => MEMBERS[group].map((name) => [`@timon/${name}`, group] as const)),
);

export function moduleGroupOf(id: string): ModuleGroup {
  return GROUPED_MODULES.get(id) ?? 'foundation';
}

/** Host capabilities a module can need, as the reader knows them. */
const CAPABILITIES = new Set(['git', 'systemd', 'containers', 'gui', 'grepai']);

function capabilityName(capability: string): string {
  return CAPABILITIES.has(capability) ? t(`pluginsModules.capability.${capability}`) : capability;
}

const MISSING = /^host capability unavailable: (.+)$/;
const DEPENDS = /^depends on (\S+), which is disabled$/;
const DEGRADED = /^(\S+) not found on this host: /;

/**
 * Why a module does not run, or runs with a part missing, in the reader's
 * language; `null` when the switch already says it (turned off, off by default)
 * or when there is nothing to say. The daemon's sentences are those of
 * `planEntries` and `degradation`; one it does not recognise is shown as sent.
 */
export function moduleNote(plugin: PluginPublic, installed: readonly PluginPublic[]): string | null {
  if (plugin.state === 'active') {
    const lost = DEGRADED.exec(plugin.warning ?? '');
    if (lost) return t('pluginsModules.reason.degraded', { capability: capabilityName(lost[1]!) });
    return plugin.warning ?? null;
  }
  const cause: ModuleOffCause = moduleOffCause(plugin.reason);
  if (cause !== 'other') return null;
  const reason = plugin.reason ?? '';
  const missing = MISSING.exec(reason);
  if (missing) {
    const names = missing[1]!.split(', ').map(capabilityName).join(', ');
    return t('pluginsModules.reason.capability', { capability: names });
  }
  const dependency = DEPENDS.exec(reason);
  if (dependency) {
    const id = dependency[1]!;
    const other = installed.find((candidate) => candidate.id === id);
    const name = pluginGalleryLabel(other ?? { id, label: null, source: 'bundled' });
    return t('pluginsModules.reason.dependency', { module: name });
  }
  return reason;
}
