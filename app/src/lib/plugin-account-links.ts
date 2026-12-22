/**
 * A plugin's links to act for a local account (`ctx.accountLinks`), as the
 * core's screens read and answer them: `/api/plugins/-/account-links` on the
 * daemon, which only a browser session of this machine reaches.
 *
 * Everything shown comes from the core's description of the link. The
 * plugin's own sentence (`reason`) is untrusted text: the screens show it as a
 * quote, never as the name of an action.
 */
import { apiErrorMessage } from './api-error';
import { t } from './i18n';
import { formatDateTime } from './intl';
import type { StatusTone } from './provider-overview';

const LINKS = '/api/ui/plugins/-/account-links';

/** The closed list of what a link may carry (`PluginAccountLinkAction`). */
export const ACCOUNT_LINK_ACTIONS = [
  'questions.resolve', 'missions.send', 'missions.kill', 'missions.spawn', 'kanban.add', 'messages.send',
] as const;
export type AccountLinkAction = (typeof ACCOUNT_LINK_ACTIONS)[number];

const STATUSES = ['pending', 'active', 'suspended', 'expired', 'revoked'] as const;
export type AccountLinkStatus = (typeof STATUSES)[number];

const REASONS = [
  'declined', 'holder', 'superadmin', 'plugin', 'replaced', 'plugin_removed',
  'plugin_inactive', 'account_inactive', 'plugin_access_withdrawn',
] as const;
export type AccountLinkReasonCode = (typeof REASONS)[number];

export type AccountLinkLimits = { spawnsPerHour: number; sendsPerHour: number; runningMissions: number };

/** Mirror of `PluginAccountLink` plus the plugin that holds it (the two packages share no code). */
export type AccountLink = {
  id: string;
  pluginId: string;
  userId: string;
  subject: string;
  actions: AccountLinkAction[];
  /** The agents `messages.send` may write to; absent from a daemon older than API 35. */
  agents?: string[];
  status: AccountLinkStatus;
  days: number;
  /** Written by the plugin: untrusted text. */
  reason: string | null;
  requestedBy: string;
  requestedAt: number;
  acceptedBy: string | null;
  acceptedAt: number | null;
  expiresAt: number;
  revokedAt: number | null;
  reasonCode: AccountLinkReasonCode | null;
  remote: { machine: string } | null;
  limits: AccountLinkLimits;
};

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function isLimits(value: unknown): value is AccountLinkLimits {
  if (!value || typeof value !== 'object') return false;
  const { spawnsPerHour, sendsPerHour, runningMissions } = value as Partial<AccountLinkLimits>;
  return isCount(spawnsPerHour) && isCount(sendsPerHour) && isCount(runningMissions);
}

/** Nobody is asked to let a plugin write to agents without being shown which. */
function hasItsAgents({ actions, agents }: Partial<AccountLink>): boolean {
  if (agents !== undefined && !(Array.isArray(agents) && agents.every(isText))) return false;
  return !actions?.includes('messages.send') || (agents?.length ?? 0) > 0;
}

export function isAccountLink(value: unknown): value is AccountLink {
  if (!value || typeof value !== 'object') return false;
  const link = value as Partial<AccountLink>;
  return typeof link.id === 'string' && UUID.test(link.id)
    && isText(link.pluginId) && isText(link.userId) && isText(link.subject) && isText(link.requestedBy)
    && Array.isArray(link.actions) && link.actions.length > 0
    && link.actions.every((action) => (ACCOUNT_LINK_ACTIONS as readonly unknown[]).includes(action))
    && hasItsAgents(link)
    && (STATUSES as readonly unknown[]).includes(link.status)
    && isCount(link.days) && isTime(link.requestedAt) && isTime(link.expiresAt)
    && (link.reason === null || typeof link.reason === 'string')
    && (link.acceptedBy === null || typeof link.acceptedBy === 'string')
    && (link.acceptedAt === null || isTime(link.acceptedAt))
    && (link.revokedAt === null || isTime(link.revokedAt))
    && (link.reasonCode === null || (REASONS as readonly unknown[]).includes(link.reasonCode))
    && (link.remote === null || (typeof link.remote === 'object' && typeof link.remote?.machine === 'string'))
    && isLimits(link.limits);
}

/** Still in force or still to answer: what a person can act on. */
export function isLiveAccountLink(link: Pick<AccountLink, 'status'>): boolean {
  return link.status === 'pending' || link.status === 'active' || link.status === 'suspended';
}

const ORDER: Readonly<Record<AccountLinkStatus, number>> = { pending: 0, active: 1, suspended: 2, expired: 3, revoked: 4 };

/** Requests to answer first, then links in force, then the ended ones; newest first within each. */
export function sortAccountLinks(links: readonly AccountLink[]): AccountLink[] {
  return [...links].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.requestedAt - a.requestedAt);
}

async function failure(response: Response): Promise<Error> {
  if (response.status === 401) return new Error(t('accountLinks.errors.signIn'));
  const body: unknown = await response.json().catch(() => null);
  return new Error(apiErrorMessage(body, { status: response.status }));
}

/** The caller's own links, or every account's (`all`, a superadmin only); `pluginId` narrows to one plugin. */
export async function fetchAccountLinks(
  { all = false, pluginId }: { all?: boolean; pluginId?: string } = {}, signal?: AbortSignal,
): Promise<AccountLink[]> {
  const query = new URLSearchParams();
  if (all) query.set('scope', 'all');
  if (pluginId) query.set('plugin', pluginId);
  const search = query.toString();
  const response = await fetch(search ? `${LINKS}?${search}` : LINKS, { cache: 'no-store', signal }).catch(() => {
    throw new Error(t('accountLinks.errors.load'));
  });
  // An older daemon has no such route: nothing to show.
  if (response.status === 404) return [];
  if (!response.ok) throw await failure(response);
  const body: { links?: unknown } | null = await response.json().catch(() => null);
  if (!Array.isArray(body?.links)) throw new Error(t('accountLinks.errors.load'));
  return body.links.filter(isAccountLink);
}

export type AccountLinkAnswer = 'accept' | 'decline' | 'revoke';

export async function answerAccountLink(linkId: string, answer: AccountLinkAnswer): Promise<AccountLink | null> {
  const response = await fetch(`${LINKS}/${encodeURIComponent(linkId)}/${answer}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }).catch(() => { throw new Error(t('accountLinks.errors.answer')); });
  if (!response.ok) throw await failure(response);
  const body: { link?: unknown } | null = await response.json().catch(() => null);
  return isAccountLink(body?.link) ? body.link : null;
}

const CARD = 'plugin-account-link:';

/** The request a notification card points at, or `null` for any other card. */
export function notificationAccountLinkId(notification: {
  type: string;
  anchor: string | null;
  dismissed_at?: number | null;
}): string | null {
  if (notification.type !== 'action_required' || notification.dismissed_at != null) return null;
  if (!notification.anchor?.startsWith(CARD)) return null;
  const id = notification.anchor.slice(CARD.length);
  return UUID.test(id) ? id : null;
}

/** What the action does, worded by the core. */
export function accountLinkActionLabel(action: AccountLinkAction): string {
  switch (action) {
    case 'questions.resolve': return t('accountLinks.actions.questionsResolve');
    case 'missions.send': return t('accountLinks.actions.missionsSend');
    case 'missions.kill': return t('accountLinks.actions.missionsKill');
    case 'missions.spawn': return t('accountLinks.actions.missionsSpawn');
    case 'kanban.add': return t('accountLinks.actions.kanbanAdd');
    case 'messages.send': return t('accountLinks.actions.messagesSend');
  }
}

export function accountLinkTone(link: Pick<AccountLink, 'status'>): StatusTone {
  switch (link.status) {
    case 'active': return 'ready';
    case 'pending': return 'action';
    case 'suspended': return 'blocked';
    case 'expired':
    case 'revoked': return 'off';
  }
}

function endReasonText(code: AccountLinkReasonCode | null): string | null {
  switch (code) {
    case 'declined': return t('accountLinks.reasons.declined');
    case 'holder': return t('accountLinks.reasons.holder');
    case 'superadmin': return t('accountLinks.reasons.superadmin');
    case 'plugin': return t('accountLinks.reasons.plugin');
    case 'replaced': return t('accountLinks.reasons.replaced');
    case 'plugin_removed': return t('accountLinks.reasons.pluginRemoved');
    case 'plugin_inactive': return t('accountLinks.reasons.pluginInactive');
    case 'account_inactive': return t('accountLinks.reasons.accountInactive');
    case 'plugin_access_withdrawn': return t('accountLinks.reasons.pluginAccessWithdrawn');
    case null: return null;
  }
}

/** One line: the state, and the date that matters for it. */
export function accountLinkStatusText(link: AccountLink): string {
  const date = (ms: number) => formatDateTime(ms, { dateStyle: 'medium', timeStyle: 'short' });
  switch (link.status) {
    case 'pending': return t('accountLinks.status.pending', { date: date(link.expiresAt) });
    case 'active': return t('accountLinks.status.active', { date: date(link.expiresAt) });
    case 'suspended': return t('accountLinks.status.suspended', { reason: endReasonText(link.reasonCode) ?? '' });
    case 'expired': return t('accountLinks.status.expired', { date: date(link.expiresAt) });
    case 'revoked': return t('accountLinks.status.revoked', {
      date: date(link.revokedAt ?? link.expiresAt), reason: endReasonText(link.reasonCode) ?? '',
    });
  }
}
