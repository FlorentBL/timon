import Link from 'next/link';
import { t } from '@/lib/i18n';

/** Where the legacy templates' successor lives: the Kanban pipelines editor. */
export const KANBAN_PIPELINES_HREF = '/kanban/pipelines';

/**
 * Top of the legacy `/pipelines` page: these templates keep working, and the
 * notice points to Kanban pipelines, which replace them. A tinted surface, no
 * separator line (AGENTS.md rule 7).
 */
export function PipelinesDeprecationNotice() {
  return (
    <div
      role="note"
      data-pipelines-deprecation
      className="mx-3 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[hsl(var(--warning)/0.1)] px-3 py-2 text-[12px] text-foreground"
    >
      <span>{t('pipelinesPage.deprecatedNotice')}</span>
      <Link href={KANBAN_PIPELINES_HREF} className="font-medium text-foreground underline decoration-1 underline-offset-2 hover:decoration-2">
        {t('pipelinesPage.deprecatedLink')}
      </Link>
    </div>
  );
}
