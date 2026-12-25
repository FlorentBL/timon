/** The "managed outside Timon" switch of a backend, written where its other settings are. */
import { apiErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';

export async function setExternallyManaged(backend: string, externallyManaged: boolean): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/ui/backends/manage/${encodeURIComponent(backend)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ externallyManaged }),
    });
  } catch {
    throw new Error(t('backendsSettings.errors.unconfirmed'));
  }
  if (res.ok) return;
  if (res.status === 403) throw new Error(t('backendsSettings.errors.forbidden'));
  const body: unknown = await res.json().catch(() => null);
  throw new Error(apiErrorMessage(body, { status: res.status }));
}
