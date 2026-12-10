/**
 * What the kernel boot says, kept apart from `kernel-boot.ts` because that file
 * boots the daemon on import (top-level `await boot()`): a test cannot load it
 * to read a sentence. The sentences are English, like every user-facing
 * message of the daemon — the plugin failure title reaches every tester's
 * notification centre.
 */
import { daemonMessage, type DaemonMessage } from '../daemon-message.js';
import type { EntryDecision } from './registry.js';
import type { BuiltInBrowserReport } from '../plugins/sdk-contract/system.js';

/** The one boot line that sums up the module plan. */
export function kernelBootSummary(input: {
  profile: string;
  edition: string;
  licenseStatus: string;
  licenseReason?: string | null;
  capabilities: readonly string[];
  decisions: readonly EntryDecision[];
}): string {
  const off = input.decisions.filter((d) => d.disabled);
  return `[kernel] profile=${input.profile} edition=${input.edition} licence=${input.licenseStatus}${input.licenseReason ? `:${input.licenseReason}` : ''} capabilities=[${input.capabilities.join(', ')}]`
    + ` — ${input.decisions.length - off.length} module(s) active`
    + (off.length ? `, ${off.length} disabled: ${off.map((d) => `${d.id} (${d.reason})`).join(', ')}` : '');
}

/**
 * The start-up lines of the built-in browser: who provides it, or why nobody does and the
 * command that repairs it. A web-only install with no screen and no host says it too: the
 * browser panel and the agents' browser tools are what it is missing.
 */
export function builtInBrowserBootLines(report: BuiltInBrowserReport): string[] {
  const who = report.provider === 'desktop' ? 'provided by the Timon app'
    : report.provider === 'host' ? `provided by the browser host${report.unit ? ` (${report.unit})` : ''}`
      : 'unavailable';
  return [
    `[browser] built-in browser ${who}`,
    ...report.problems.map((p) => `[browser] ${p.blocking ? '' : 'warning: '}${p.message}${p.fix ? ` Fix: ${p.fix}` : ''}`),
  ];
}

export type DaemonNotification = {
  type: 'alert';
  urgent: false;
  title: string;
  body: string;
  source: null;
  message: DaemonMessage;
};

/**
 * One notification per wave of marketplace revocations (CDC F-UPD-6): which
 * plugins stopped and why, that their data is kept, and how to remove them
 * — proposed, never done for the person.
 */
export function pluginsRevokedNotification(wave: readonly { id: string; pkg: string; version: string; message: string }[]): DaemonNotification {
  const list = wave
    .map((p) => `- ${p.id} ${p.version}${p.message ? `: ${p.message}` : ''} (timon plugin remove ${p.pkg})`)
    .join('\n');
  const count = wave.length;
  return {
    type: 'alert',
    urgent: false,
    title: count === 1 ? 'A plugin was revoked by Timon' : `${count} plugins were revoked by Timon`,
    body: 'They no longer run, and their data is kept. To uninstall one, run the command shown next to it.\n' + list,
    source: null,
    message: daemonMessage('plugins_revoked', { count, list }),
  };
}

/** The revocation list is long past its expiry: still applied, but Timon cannot vouch it is current. */
export function revocationsStaleNotification(stale: { expiresAt: string; days: number }): DaemonNotification {
  const since = stale.expiresAt.slice(0, 10);
  return {
    type: 'alert',
    urgent: false,
    title: 'The plugin revocation list is out of date',
    body: `Timon has not received a current list of revoked plugins since ${since} (${stale.days} days). `
      + 'The last list stays applied. Check that this machine can reach the marketplace.',
    source: null,
    message: daemonMessage('marketplace_revocations_stale', { since, days: stale.days }),
  };
}

/** The notification raised when a third-party plugin fails to load or apply. */
export function pluginFailureNotification(id: string, message: string): {
  type: 'alert';
  urgent: false;
  title: string;
  body: string;
  source: string;
  message: DaemonMessage;
} {
  return {
    type: 'alert',
    urgent: false,
    title: `Plugin ${id} failed`,
    body: message,
    source: `plugin:${id}`,
    message: daemonMessage('plugin_failed', { id }),
  };
}
