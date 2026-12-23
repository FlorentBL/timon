/** The writes of `/api/skill-attachments`, and what to tell the user when one is refused. */
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { attachFailure, type AttachBody, type AttachFailure, type SkillAttachment } from '@/lib/skill-attachments';
import { notifySkillsChanged } from '@/lib/skill-island-content';

function failureText(failure: AttachFailure): string {
  return t(`skillAttach.error.${failure.key}`, failure.vars);
}

async function send(url: string, init: RequestInit, target: { scope: SkillAttachment['scope']; target: string }): Promise<string | null> {
  try {
    const response = await fetch(url, init);
    if (!response.ok) return failureText(attachFailure(response.status, await response.json().catch(() => null), target));
    // The counts and the holders of the Skills space are read again.
    notifySkillsChanged();
    return null;
  } catch {
    return t('skillAttach.error.network', { brand: BRAND.displayName });
  }
}

/** Writes one attachment; `null` when it went through. */
export function postAttachment(body: AttachBody): Promise<string | null> {
  return send(
    '/api/ui/skill-attachments',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    { scope: body.scope, target: body.target ?? '' },
  );
}

/** Removes one attachment; `null` when it went through. */
export function deleteAttachment(row: SkillAttachment): Promise<string | null> {
  return send(`/api/ui/skill-attachments/${row.id}`, { method: 'DELETE' }, row);
}
