/**
 * What the Secrets sections of the agent, project and mission sheets read:
 * `GET /api/secrets/effective` (who receives what), the secrets' audiences,
 * and the access journal of a mission.
 *
 * Nothing here decides who receives a secret: the daemon's resolver answers,
 * and this file only turns its answer into phrases. No value ever travels
 * through it — the routes carry names, identities, reasons and dates.
 */

export type EffectiveVia = 'agent' | 'project' | 'everyone' | 'plugin' | 'backend';

export type EffectiveEntry = {
  name: string;
  secret_id: string;
  usage: 'inject' | 'broker';
  via: EffectiveVia;
  configured: boolean;
  expired: boolean;
  expires_at: number | null;
  last_used_at: number | null;
  /** When the grant that wins was opened (ms epoch); `null` when the vault has no date for it. */
  granted_at: number | null;
};

export type NotReceivedReason = 'backend_condition' | 'expired' | 'shadowed' | 'no_recipient';

export type NotReceivedEntry = {
  name: string;
  secret_id: string;
  usage: 'inject' | 'broker';
  reason: NotReceivedReason;
  backends?: string[];
  shadowed_by?: string;
  /** Brokered and reserved to a backend: nothing can use it (`broker_with_backend_condition`). */
  unusable?: boolean;
  unusable_reason?: string;
  configured: boolean;
  expires_at: number | null;
};

export type EffectiveSecrets = { effective: EffectiveEntry[]; not_received: NotReceivedEntry[] };

/** A line of the access journal, as `GET /api/secrets/missions/:id/access` serves it. */
export type JournalLine = {
  id: number;
  secret_id: string;
  name: string;
  mission_id: string | null;
  agent: string | null;
  at: number;
  kind: 'inject' | 'broker' | 'reveal' | 'create' | 'request' | 'erase' | 'fill' | 'exec';
  outcome: 'ok' | 'denied';
  detail: string | null;
};

/** A secret as the list route gives it (`toPublicSecret`): an audience, never a value. */
export type AudienceSecret = {
  id: string;
  name: string;
  mode: 'inject' | 'broker';
  grants: { scope_kind: string; scope_ref: string | null }[];
  conditions: { kind: string; ref: string }[];
  expires_at: number | null;
  expired: boolean;
  configured: boolean;
};

/** A message key with its variables: the component translates it, so the phrase stays testable. */
export type Phrase = { key: string; vars?: Record<string, string | number> };

export type Read<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** The daemon's refusal in words: its own message when it sent one, else the status. */
async function failure(res: Response): Promise<{ ok: false; status: number; message: string }> {
  let message = '';
  try {
    const body = (await res.json()) as { message?: unknown; error?: unknown };
    message = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : '';
  } catch { /* not JSON: the status speaks */ }
  return { ok: false, status: res.status, message: message || `HTTP ${res.status}` };
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<Read<T>> {
  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store', signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, status: 0, message: (err as Error).message };
  }
  if (!res.ok) return failure(res);
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: res.status, message: `HTTP ${res.status}` };
  }
}

export type EffectiveTarget = { agent?: string | null; project?: string | null; backend?: string | null };

export function effectiveUrl(target: EffectiveTarget): string {
  const query = new URLSearchParams();
  if (target.agent) query.set('agent', target.agent);
  if (target.project) query.set('project', target.project);
  if (target.backend) query.set('backend', target.backend);
  const suffix = query.size > 0 ? `?${query}` : '';
  return `/api/ui/secrets/effective${suffix}`;
}

export function fetchEffective(target: EffectiveTarget, signal?: AbortSignal): Promise<Read<EffectiveSecrets>> {
  return getJson<EffectiveSecrets>(effectiveUrl(target), signal);
}

/** What `GET /api/secrets/missions/:id/access` serves: the journal, the launch time and the date each secret reached the mission. */
export type MissionJournal = {
  access: JournalLine[];
  started_at?: number | null;
  granted?: { secret_id: string; name: string; granted_at: number | null }[];
};

export function fetchMissionJournal(missionId: string, signal?: AbortSignal): Promise<Read<MissionJournal>> {
  return getJson<MissionJournal>(`/api/ui/secrets/missions/${encodeURIComponent(missionId)}/access`, signal);
}

export function fetchAudiences(signal?: AbortSignal): Promise<Read<{ secrets: AudienceSecret[] }>> {
  return getJson<{ secrets: AudienceSecret[] }>('/api/ui/secrets', signal);
}

/** The creation line of a secret, from its journal: who deposited it. */
export async function fetchCreator(secretId: string, signal?: AbortSignal): Promise<string | null> {
  const read = await getJson<{ access: JournalLine[] }>(`/api/ui/secrets/${encodeURIComponent(secretId)}/access`, signal);
  if (!read.ok) return null;
  return read.data.access.find((line) => line.kind === 'create' && line.agent)?.agent ?? null;
}

/** Opens a secret to a project (`project:<slug>`) or an agent (`agent:<name>`). Superadmin only: a refusal carries the daemon's message. */
export async function openSecretTo(secretId: string, scope: string): Promise<{ ok: true } | { ok: false; message: string }> {
  let res: Response;
  try {
    res = await fetch(`/api/ui/secrets/${encodeURIComponent(secretId)}/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  if (res.ok) return { ok: true };
  return { ok: false, message: (await failure(res)).message };
}

/** Why the secret reaches the agent, in the sheet's words ("the project's value", "opened to this agent"). */
export function deliveredReason(entry: Pick<EffectiveEntry, 'via'>): Phrase {
  return { key: `secretsViews.sheet.via.${entry.via}` };
}

/** Why a secret of the project does not reach the agent. */
export function notReceivedReason(entry: NotReceivedEntry): Phrase {
  if (entry.unusable) return { key: 'secretsViews.sheet.not.unusable', vars: { backends: (entry.backends ?? []).join(', ') } };
  switch (entry.reason) {
    case 'backend_condition': return { key: 'secretsViews.sheet.not.backend', vars: { backends: (entry.backends ?? []).join(', ') } };
    case 'expired': return { key: 'secretsViews.sheet.not.expired' };
    case 'shadowed': return { key: 'secretsViews.sheet.not.shadowed' };
    default: return { key: 'secretsViews.sheet.not.noRecipient' };
  }
}

/** The names of the agents with a grant of their own on `secret`, restricted to `agents`. */
function agentRecipients(secret: AudienceSecret, agents: readonly string[]): string[] {
  const known = new Set(agents);
  const out: string[] = [];
  for (const grant of secret.grants) {
    if (grant.scope_kind === 'agent' && grant.scope_ref && known.has(grant.scope_ref) && !out.includes(grant.scope_ref)) out.push(grant.scope_ref);
  }
  return out.sort();
}

/**
 * Whether a secret concerns the project: its audience is the project, every
 * agent, or one of the project's agents. A description of the grants, not a
 * resolution: who wins is the daemon's business.
 */
export function concernsProject(secret: AudienceSecret, slug: string, agents: readonly string[]): boolean {
  if (secret.grants.some((g) => (g.scope_kind === 'project' && g.scope_ref === slug) || g.scope_kind === 'everyone')) return true;
  return agentRecipients(secret, agents).length > 0;
}

/**
 * One line per name on a project's sheet: a value given to the project wins over
 * the general one for that project's agents, so the general value of the same
 * name is not listed beside it. Values for single agents stay, they are a
 * different audience.
 */
export function withoutShadowedByProject(secrets: readonly AudienceSecret[], slug: string): AudienceSecret[] {
  const onProject = (s: AudienceSecret): boolean => s.grants.some((g) => g.scope_kind === 'project' && g.scope_ref === slug);
  const owned = new Set(secrets.filter(onProject).map((s) => s.name));
  return secrets.filter((s) => onProject(s) || !owned.has(s.name) || !s.grants.some((g) => g.scope_kind === 'everyone'));
}

/** A secret with no audience and no backend condition: nobody receives it. */
export function hasNoRecipient(secret: AudienceSecret): boolean {
  return secret.grants.length === 0 && !secret.conditions.some((c) => c.kind === 'backend');
}

/** Who receives the secret, in one phrase, for a project's sheet. */
export function recipientsPhrase(secret: AudienceSecret, slug: string, agents: readonly string[]): Phrase {
  const reserved = secret.conditions.filter((c) => c.kind === 'backend').map((c) => c.ref);
  const onProject = secret.grants.some((g) => g.scope_kind === 'project' && g.scope_ref === slug);
  const everyone = secret.grants.some((g) => g.scope_kind === 'everyone');
  const names = agentRecipients(secret, agents);
  const suffix = reserved.length > 0 ? 'Reserved' : '';
  const vars = { agents: names.join(', '), backends: reserved.join(', ') };
  if (onProject) return { key: `secretsViews.sheet.who.project${suffix}`, vars };
  if (everyone) return { key: `secretsViews.sheet.who.everyone${suffix}`, vars };
  if (names.length > 0) return { key: `secretsViews.sheet.who.agents${suffix}`, vars };
  return { key: 'secretsViews.sheet.who.nobody', vars };
}

export type MissionSecretLines = {
  /** One line per secret received at launch, in the order of the journal. */
  received: JournalLine[];
  /** What happened since: broker calls, refusals, requests, erase, fill. */
  during: JournalLine[];
};

/** Splits a mission's journal into what it received at launch and what it did since. */
export function splitMissionJournal(lines: readonly JournalLine[]): MissionSecretLines {
  const received: JournalLine[] = [];
  const during: JournalLine[] = [];
  const seen = new Set<string>();
  for (const line of [...lines].sort((a, b) => a.at - b.at || a.id - b.id)) {
    if (line.kind === 'inject' && line.outcome === 'ok') {
      if (seen.has(line.secret_id)) continue;
      seen.add(line.secret_id);
      received.push(line);
    } else if (line.kind !== 'reveal') {
      during.push(line);
    }
  }
  return { received, during };
}

/** What a journal line says happened, in the sheet's words. */
export function journalPhrase(line: JournalLine): Phrase {
  const base = `secretsViews.sheet.event.${line.kind}`;
  return { key: line.outcome === 'denied' ? `${base}Denied` : base };
}


export type OpenedAfterLaunch = {
  secret_id: string;
  name: string;
  /** When the secret was opened to the mission's target (ms epoch). */
  at: number;
  /** A `secret exec` of this secret followed the opening. */
  exec: boolean;
};

/**
 * The secrets a mission's target received AFTER the mission began, from the
 * dates the vault keeps. A secret with no date, or opened at or before the
 * launch, is not listed: nothing is guessed. `exec` says whether the journal
 * holds a successful `secret exec` of that secret since it was opened.
 * Oldest opening first.
 */
export function openedAfterLaunch(
  startedAt: number | null | undefined,
  granted: readonly { secret_id: string; name: string; granted_at: number | null }[] | undefined,
  access: readonly JournalLine[],
): OpenedAfterLaunch[] {
  if (typeof startedAt !== 'number') return [];
  const out: OpenedAfterLaunch[] = [];
  for (const g of granted ?? []) {
    if (g.granted_at === null || g.granted_at <= startedAt) continue;
    const opened = g.granted_at;
    out.push({
      secret_id: g.secret_id,
      name: g.name,
      at: opened,
      exec: access.some((l) => l.kind === 'exec' && l.outcome === 'ok' && l.secret_id === g.secret_id && l.at >= opened),
    });
  }
  return out.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
}

/** The line of the card for one opening, as a message key with its variables. */
export function openedPhrase(entry: OpenedAfterLaunch, time: string): Phrase {
  return { key: entry.exec ? 'secretsViews.opened.lineExec' : 'secretsViews.opened.line', vars: { name: entry.name, time } };
}
