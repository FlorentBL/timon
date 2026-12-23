/**
 * The one notification of a wave of plugin updates (CDC F-UPD-1): every
 * update this check found and never announced, and every update it applied
 * on its own, in one card — never one per plugin. English, with a code the
 * notification centre translates (`daemonMessages.plugin_updates`).
 */
import { daemonMessage, type DaemonMessage } from '../../daemon-message.js';
import type { UpdateWave } from './updates.js';

export type UpdatesNotification = {
  type: 'report';
  urgent: false;
  title: string;
  body: string;
  source: null;
  message: DaemonMessage;
};

export function pluginUpdatesNotification(wave: UpdateWave): UpdatesNotification {
  const lines = [
    ...wave.applied.map((entry) => `- ${entry.id} ${entry.from} → ${entry.to} (updated)`),
    ...wave.available.map((entry) => `- ${entry.id} ${entry.from} → ${entry.to}${entry.consent === 'required' ? ' (asks for new permissions)' : ''}`),
  ];
  const list = lines.join('\n');
  const count = lines.length;
  if (wave.available.length === 0) {
    return {
      type: 'report',
      urgent: false,
      title: count === 1 ? 'A plugin was updated' : `${count} plugins were updated`,
      body: 'Their data and settings are kept. The plugin gallery can put the previous version back.\n' + list,
      source: null,
      message: daemonMessage('plugin_updates_applied', { count, list }),
    };
  }
  return {
    type: 'report',
    urgent: false,
    title: count === 1 ? 'A plugin update is available' : `${count} plugin updates are available`,
    body: 'Open the plugin gallery to review and apply them.\n' + list,
    source: null,
    message: daemonMessage('plugin_updates', { count, list }),
  };
}
