/**
 * The card that says "nobody receives this secret yet" in the conversation of
 * the mission that created it. Mirrors `SecretOpeningView`
 * (orchestrator/src/plugins-bundled/secrets-vault/agent-path.ts): the app and the
 * daemon are separate packages, no import possible.
 *
 * The events (`secret_opening`, `secret_opening_resolved`) carry a name, an agent
 * and a project — never a value. The only gesture is `openSecretTo`, one POST
 * from the signed-in browser; the daemon picks the recipient from the mission.
 */

export const SECRET_OPENING_EVENT = 'secret_opening';
export const SECRET_OPENING_RESOLVED_EVENT = 'secret_opening_resolved';

export const SECRET_OPENING_STATUSES = ['pending', 'opened', 'deleted'] as const;
export type SecretOpeningStatus = (typeof SECRET_OPENING_STATUSES)[number];
export type SecretOpeningTarget = 'agent' | 'project';

export type SecretOpeningView = {
  id: string;
  secretId: string;
  missionId: string;
  agent: string;
  name: string;
  /** The mission's project; null = no "to the project" button. */
  project: string | null;
  status: SecretOpeningStatus;
  createdAt: number;
  resolvedAt: number | null;
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f\u0080-\u009f\u2028\u2029]/;
const NAME_RE = /^[A-Z][A-Z0-9_]*$/;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** The payload of a `secret_opening` event, or null when it is not one. Strings end up as text: a control character is a forged card. */
export function parseSecretOpening(raw: unknown): SecretOpeningView | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const id = str(p.id);
  const secretId = str(p.secretId);
  const missionId = str(p.missionId);
  const agent = str(p.agent);
  const name = str(p.name);
  if (!id || !secretId || !missionId || !agent || !name || !NAME_RE.test(name)) return null;
  const project = str(p.project);
  if ([agent, project ?? ''].some((text) => CONTROL_CHARS.test(text))) return null;
  const status = (SECRET_OPENING_STATUSES as readonly string[]).includes(String(p.status)) ? (p.status as SecretOpeningStatus) : 'pending';
  return {
    id, secretId, missionId, agent, name, project, status,
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : 0,
    resolvedAt: typeof p.resolvedAt === 'number' ? p.resolvedAt : null,
  };
}

export type SecretOpeningResolution = { id: string; status: Exclude<SecretOpeningStatus, 'pending'>; resolvedAt: number | null };

export function parseSecretOpeningResolution(raw: unknown): SecretOpeningResolution | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const id = str(p.id);
  const status = p.status === 'opened' || p.status === 'deleted' ? p.status : null;
  if (!id || !status) return null;
  return { id, status, resolvedAt: typeof p.resolvedAt === 'number' ? p.resolvedAt : null };
}

/** An outcome is final: a late or replayed event never sends a card back to pending. */
export function applySecretOpeningResolution(view: SecretOpeningView, resolution: SecretOpeningResolution): SecretOpeningView {
  if (view.id !== resolution.id || view.status !== 'pending') return view;
  return { ...view, status: resolution.status, resolvedAt: resolution.resolvedAt };
}

export type SecretOpenOutcome = { ok: true } | { ok: false; status: number; body: unknown };

/** Opens the secret to the mission's agent or project. The daemon reads the recipient from the mission row. */
export async function openSecretTo(view: SecretOpeningView, to: SecretOpeningTarget): Promise<SecretOpenOutcome> {
  let res: Response;
  try {
    res = await fetch(`/api/ui/secrets/${encodeURIComponent(view.secretId)}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ missionId: view.missionId, to }),
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    return { ok: false, status: 0, body: null };
  }
  if (res.ok) return { ok: true };
  return { ok: false, status: res.status, body: await res.json().catch(() => null) };
}
