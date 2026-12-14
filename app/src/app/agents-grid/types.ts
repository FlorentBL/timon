/** Types + helpers shared by the project grid and its cards. */

import { t } from '@/lib/i18n';

export type Project = {
  slug: string;
  name?: string | null;
  color?: string | null;
  icon?: string | null;
  workspace?: string | null;
  cwd?: string | null;
  speech?: string | null;
  status?: string | null;
  last_activity?: number | null;
};

export type Agent = {
  name: string;
  /** The name people read (`config.display_name`); null or absent: the identifier is shown. */
  display_name?: string | null;
  main?: boolean;
  project?: string | null;
  role?: string | null;
  /** The daemon's reading: the `orchestrator` flag OR the orchestrator role. */
  orchestrator?: boolean;
  ephemeral?: boolean;
  emoji?: string | null;
  color?: string | null;
  icon_url?: string | null;
  model?: string | null;
  /** Mascot look and picked head (`config.look`, `config.avatar`). */
  look?: unknown;
  avatar?: unknown;
};

/** Why the daemon cannot use a project's registered cwd (TIM-0083). */
export type CwdError = 'missing' | 'denied' | 'not-a-directory';

/** Next to `cwd` (the usable one): the registered path and why it fails. */
export type CwdReport = {
  cwd_path: string | null;
  cwd_error: CwdError | null;
  /** raw errno (`EPERM`, `ENOENT`…) or `NOT_A_DIRECTORY` */
  cwd_code: string | null;
};

/** Deliberately approximate compact duration: we want an order of magnitude. */
export function humanAge(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return t('agentsGrid.age.seconds', { n: s });
  const m = Math.round(s / 60);
  if (m < 60) return t('agentsGrid.age.minutes', { n: m });
  const h = Math.round(m / 60);
  if (h < 48) return t('agentsGrid.age.hours', { n: h });
  return t('agentsGrid.age.days', { n: Math.round(h / 24) });
}

/** A project's last activity as its card says it: "active 11 h ago", or that there was none. */
export function lastSeenLabel(lastActivity: number | null, now: number): string {
  return lastActivity ? t('agentsGrid.card.activeAgo', { age: humanAge(Math.max(0, now - lastActivity)) }) : t('agentsGrid.card.noActivity');
}
