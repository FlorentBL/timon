'use client';

/**
 * The settings a plugin declares, folded under one line with their count.
 *
 * A manifest can declare twenty settings with sentence-long labels: laid out
 * in the open, they buried the rest of the sheet. Folded by default, opened
 * on a click, the same native disclosure the product uses elsewhere
 * (`webui-settings.tsx`), so the sheet stays one dialog.
 */
import { ChevronRight } from 'lucide-react';
import { splitSettingLabel } from '@/lib/plugin-gallery';
import { t } from '@/lib/i18n';

export function PluginSettingsFold({ labels }: { labels: readonly string[] }): React.ReactElement | null {
  if (labels.length === 0) return null;
  return (
    <details className="group rounded-md bg-muted/30" data-plugin-settings="">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12px] font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        {t('pluginsPage.settings')}
        <span className="text-muted-foreground tabular-nums">{labels.length}</span>
      </summary>
      <ul className="m-0 flex list-none flex-col gap-2.5 px-3 pb-3 pl-[2.125rem] pt-0.5">
        {labels.map((label, index) => {
          const { title, detail } = splitSettingLabel(label);
          return (
            <li key={`${index}-${label}`} className="text-[12px] leading-snug tabular-nums">
              <p className="m-0 text-foreground">{title}</p>
              {detail && <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">{detail}</p>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
