/**
 * What agents stop having when a plugin is turned off or uninstalled, named in
 * the confirmation: its connectors the daemon withdraws or stops serving, and
 * its skills, which stay. Read at the moment of asking.
 */
import { t } from '@/lib/i18n';
import { leavesWithPlugin } from './connectors/model';
import { loadConnectors } from './connectors/source';
import { loadSkills } from './skills/source';

export type PluginLosses = {
  /** `removed`: attached on the plugin's request, so turning it on again does not bring it back. */
  connectors: { name: string; agents: string[]; removed: boolean }[];
  skills: string[];
};

/** A list that cannot be read names nothing: the confirmation keeps its general words. */
export async function readPluginLosses(ids: readonly string[]): Promise<PluginLosses> {
  const signal = new AbortController().signal;
  const [connectors, skills] = await Promise.all([
    loadConnectors(signal).then((read) => read.items, () => []),
    loadSkills(signal).then((read) => read.items, () => []),
  ]);
  const theirs = (id: string | undefined): boolean => id !== undefined && ids.includes(id);
  return {
    connectors: connectors.flatMap(({ item, server }) => (server && theirs(item.providedBy?.id) && leavesWithPlugin(server)
      ? [{ name: item.name, agents: item.usedBy.map((agent) => agent.name), removed: server.transport_type !== 'plugin' }]
      : [])),
    skills: skills.filter(({ item }) => theirs(item.providedBy?.id)).map(({ item }) => item.name),
  };
}

export function lostConnectorsLine(losses: PluginLosses): string | null {
  if (losses.connectors.length === 0) return null;
  const names = losses.connectors.map(({ name, agents }) => (agents.length
    ? t('pluginsArea.losses.held', { name, agents: agents.join(', ') })
    : name)).join(', ');
  return t('pluginsArea.losses.connectors', { count: losses.connectors.length, names });
}

export function keptSkillsLine(losses: PluginLosses): string | null {
  if (losses.skills.length === 0) return null;
  return t('pluginsArea.losses.skills', { count: losses.skills.length, names: losses.skills.join(', ') });
}
