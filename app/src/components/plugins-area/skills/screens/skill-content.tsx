'use client';

/** The file of one skill, rendered: what the agent reads. */
import { useEffect, useState, type MouseEvent, type ReactElement } from 'react';
import { skillReadUrl } from '@/components/skills/skill-island';
import { copyToClipboard } from '@/lib/clipboard';
import { t } from '@/lib/i18n';
import { mdToSafeHtml } from '@/lib/markdown';
import { onSkillsChanged } from '@/lib/skill-island-content';
import { skillBody, type Skill } from '@/lib/skill-sources';

export function SkillContent({ skill }: { skill: Skill }): ReactElement {
  const [body, setBody] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const { id, shadowed, source, format } = skill;
  const url = skillReadUrl(id, shadowed ? { source, format } : undefined);

  // Saved in the editor: read the file again.
  useEffect(() => onSkillsChanged(() => setVersion((n) => n + 1)), []);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetch(url, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const detail = await response.json() as { content?: string };
        if (!cancelled) setBody(skillBody(detail.content ?? ''));
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [url, version]);

  function copyCode(event: MouseEvent<HTMLDivElement>) {
    const button = (event.target as Element).closest('.copy-btn');
    if (!button) return;
    const code = button.getAttribute('data-copy') ?? button.parentElement?.querySelector('code')?.textContent ?? '';
    void copyToClipboard(code).then((copied) => { if (copied) button.classList.add('copied'); });
  }

  return (
    <section className="min-w-0 rounded-[20px] bg-card p-5" data-skill-content>
      <h2 className="m-0 mb-3 text-[16px] font-semibold">{t('pluginsArea.skills.whatItReads')}</h2>
      {failed && <p className="m-0 text-[13px] text-destructive" role="alert">{t('skillIsland.loadFailed')}</p>}
      {!failed && body === null && <p className="m-0 text-[13px] text-muted-foreground" role="status">{t('common.loading')}</p>}
      {!failed && body !== null && (body.trim() === ''
        ? <p className="m-0 text-[13px] text-muted-foreground">{t('pluginsArea.skills.emptyFile')}</p>
        // Sanitized by `mdToSafeHtml`: a skill's file is anybody's text.
        : <div className="chat-bubble min-w-0 break-words text-[14px] leading-relaxed" onClick={copyCode} dangerouslySetInnerHTML={{ __html: mdToSafeHtml(body) }} />)}
    </section>
  );
}
