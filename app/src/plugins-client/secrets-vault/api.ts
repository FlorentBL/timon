/**
 * The calls the Secrets page makes, one per gesture. Every one throws an
 * `Error` carrying the sentence to show, so a caller only has to toast it.
 * No call here ever handles a value other than the one the operator typed
 * into the body of that very request.
 */
import { apiErrorMessage } from '@/lib/api-error';
import type {
  BackendRow,
  RecipientKind,
  SecretAccessEntry,
  SecretCondition,
  SecretSummary,
  SecretWritePayload,
  UsageWritePayload,
} from '@/lib/secrets';
import { scopeSpec } from '@/lib/secrets';

/** The upstream names the conflicting secret on a 409 (§5.3); swallowing that
 *  body would turn a precise message into a useless "failed". */
export async function errorText(res: Response): Promise<string> {
  const raw = (await res.text().catch(() => '')).trim();
  if (!raw) return apiErrorMessage(null, { status: res.status });
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; message?: string; reason?: string };
    // A known code reads translated; otherwise the daemon's `reason` is the more precise sentence.
    return apiErrorMessage({ ...parsed, error: parsed.reason || parsed.error }, parsed.message || raw);
  } catch {
    return raw;
  }
}

async function expectOk(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(await errorText(res));
  return res;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

function url(id: string, tail = ''): string {
  return `/api/ui/secrets/${encodeURIComponent(id)}${tail}`;
}

export async function listSecretRows(): Promise<SecretSummary[]> {
  const res = await expectOk(await fetch('/api/ui/secrets', { cache: 'no-store' }));
  return ((await res.json()) as { secrets?: SecretSummary[] }).secrets ?? [];
}

export async function createSecretRow(payload: SecretWritePayload): Promise<SecretSummary> {
  const res = await expectOk(await fetch('/api/ui/secrets', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
  return (await res.json()) as SecretSummary;
}

/** Replace the stored value of one row. Nothing else is sent: the row keeps its recipients, conditions and use. */
export async function replaceValue(id: string, value: string): Promise<void> {
  await expectOk(await fetch(url(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ value }) }));
}

export async function saveUsage(id: string, usage: UsageWritePayload): Promise<void> {
  await expectOk(await fetch(url(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(usage) }));
}

export async function saveNote(id: string, note: string | null): Promise<void> {
  await expectOk(await fetch(url(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ note }) }));
}

export async function deleteRow(id: string): Promise<void> {
  await expectOk(await fetch(url(id), { method: 'DELETE' }));
}

export async function addRecipient(id: string, kind: RecipientKind, ref: string): Promise<void> {
  await expectOk(await fetch(url(id, '/grants'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ scope: scopeSpec(kind, ref) }),
  }));
}

export async function removeRecipient(id: string, kind: RecipientKind, ref: string): Promise<void> {
  await expectOk(await fetch(url(id, `/grants?scope=${encodeURIComponent(scopeSpec(kind, ref))}`), { method: 'DELETE' }));
}

export async function addCondition(id: string, condition: SecretCondition): Promise<void> {
  await expectOk(await fetch(url(id, '/conditions'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(condition) }));
}

export async function removeCondition(id: string, condition: SecretCondition): Promise<void> {
  const query = new URLSearchParams({ kind: condition.kind });
  if (condition.kind === 'backend') query.set('ref', condition.ref);
  await expectOk(await fetch(url(id, `/conditions?${query.toString()}`), { method: 'DELETE' }));
}

export async function listAccess(id: string): Promise<SecretAccessEntry[]> {
  const res = await expectOk(await fetch(url(id, '/access?limit=100'), { cache: 'no-store' }));
  return ((await res.json()) as { access?: SecretAccessEntry[] }).access ?? [];
}

/** The two lists a condition can name; one a caller may not read answers nothing. */
export async function listBackendRows(): Promise<{ installed: BackendRow[]; catalogue: BackendRow[] }> {
  const rows = async (path: string): Promise<BackendRow[]> => {
    const res = await fetch(path, { cache: 'no-store' });
    return (res.ok ? ((await res.json()) as { backends?: BackendRow[] }).backends : null) ?? [];
  };
  // Superadmin only, and the one list with a provider that still waits for its key.
  const [installed, catalogue] = await Promise.all([rows('/api/ui/backends/manage'), rows('/api/ui/backends/catalog')]);
  return { installed, catalogue };
}
