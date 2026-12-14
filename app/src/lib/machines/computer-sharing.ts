/**
 * Sharing this computer's screen with a machine of the fleet, as the browser sees it: the policy (is it on, which
 * agents of that machine, which applications, in which mode) and the requests of agents the policy refused.
 * Mirrors `orchestrator/src/machines/store.ts` and `computer-consent.ts` (separate packages, no import).
 * Everything goes through `/api/ui/machines/<id>/…`, anchored on the local daemon.
 */
import { DEFAULT_EXCLUDED_APPS, normalizeAllowedApps, normalizeExcludedApps, type AllowedApp } from '../computer-use';

/** `allApps` is set only when on: this computer's applications are then every one but `excludedApps` (the defaults when absent). */
export type SharingAgent = { agent: string; apps: AllowedApp[]; allApps?: true; excludedApps?: string[] };
export type SharingPolicy = { share: boolean; agents: SharingAgent[] };
export type ConsentRequest = { id: string; agent: string; apps: AllowedApp[]; allApps?: true; at: number };

export const NO_SHARING: SharingPolicy = { share: false, agents: [] };

/** Reads the daemon's policy defensively: anything unexpected shares nothing. */
export function parseSharingPolicy(raw: unknown): SharingPolicy {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const policy = body.policy && typeof body.policy === 'object' ? (body.policy as Record<string, unknown>) : null;
  if (!policy) return NO_SHARING;
  const agents: SharingAgent[] = [];
  if (Array.isArray(policy.agents)) {
    for (const item of policy.agents) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.agent !== 'string' || !entry.agent.trim()) continue;
      const wide = entry.allApps === true;
      agents.push({
        agent: entry.agent, apps: normalizeAllowedApps(entry.apps, 'foreground'),
        ...(wide ? { allApps: true as const, excludedApps: normalizeExcludedApps(entry.excludedApps) } : {}),
      });
    }
  }
  return { share: policy.share === true, agents };
}

export function parseConsentRequests(raw: unknown): ConsentRequest[] {
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).requests : undefined;
  if (!Array.isArray(list)) return [];
  const out: ConsentRequest[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.agent !== 'string') continue;
    out.push({ id: r.id, agent: r.agent, apps: normalizeAllowedApps(r.apps, 'foreground'), ...(r.allApps === true ? { allApps: true as const } : {}), at: typeof r.at === 'number' ? r.at : 0 });
  }
  return out;
}

const path = (machineId: string, tail: string): string => `/api/ui/machines/${encodeURIComponent(machineId)}/${tail}`;

/** Null when the daemon cannot answer. */
export async function fetchSharingPolicy(machineId: string): Promise<SharingPolicy | null> {
  try {
    const r = await fetch(path(machineId, 'computer-policy'), { cache: 'no-store' });
    return r.ok ? parseSharingPolicy(await r.json()) : null;
  } catch {
    return null;
  }
}

/** Saves the whole policy; the saved one, or null when it was refused. */
export async function saveSharingPolicy(machineId: string, policy: SharingPolicy): Promise<SharingPolicy | null> {
  try {
    const r = await fetch(path(machineId, 'computer-policy'), {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(policy),
    });
    return r.ok ? parseSharingPolicy(await r.json()) : null;
  } catch {
    return null;
  }
}

export async function fetchConsentRequests(machineId: string): Promise<ConsentRequest[] | null> {
  try {
    const r = await fetch(path(machineId, 'computer-requests'), { cache: 'no-store' });
    return r.ok ? parseConsentRequests(await r.json()) : null;
  } catch {
    return null;
  }
}

/** The person's answer. The new policy when it was applied (allow) or the unchanged one (refuse); null when it failed. */
export async function answerConsentRequest(machineId: string, requestId: string, decision: 'allow' | 'refuse'): Promise<SharingPolicy | null> {
  try {
    const r = await fetch(path(machineId, `computer-requests/${encodeURIComponent(requestId)}`), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision }),
    });
    return r.ok ? parseSharingPolicy(await r.json()) : null;
  } catch {
    return null;
  }
}

/** The policy once an agent is added (or its list replaced) / removed: pure, so the screen and the tests agree. */
export function withAgentApps(policy: SharingPolicy, agent: string, apps: AllowedApp[]): SharingPolicy {
  const has = policy.agents.some((entry) => entry.agent === agent);
  const agents = has ? policy.agents.map((entry) => (entry.agent === agent ? { ...entry, apps } : entry)) : [...policy.agents, { agent, apps }];
  return { ...policy, agents };
}

/**
 * "All applications" for one agent: on, with the exclusions (the defaults the first time); off drops both,
 * so a later switch-on starts from the defaults again. The listed applications are kept either way.
 */
export function withAgentAllApps(policy: SharingPolicy, agent: string, wide: { on: boolean; excluded?: readonly string[] }): SharingPolicy {
  const agents = policy.agents.map((entry): SharingAgent => {
    if (entry.agent !== agent) return entry;
    if (!wide.on) return { agent, apps: entry.apps };
    return { agent, apps: entry.apps, allApps: true, excludedApps: [...(wide.excluded ?? entry.excludedApps ?? DEFAULT_EXCLUDED_APPS)] };
  });
  return { ...policy, agents };
}

export function withoutAgent(policy: SharingPolicy, agent: string): SharingPolicy {
  return { ...policy, agents: policy.agents.filter((entry) => entry.agent !== agent) };
}
