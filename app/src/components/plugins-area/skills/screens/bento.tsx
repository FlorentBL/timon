'use client';

/**
 * The head of Discover: writing a skill with an agent, and what already brings
 * skills (a plugin, another tool on this computer, or the product).
 */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, MessageSquarePlus, ScrollText } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { SKILLS_IMPORT, skillsOriginHref } from '@/lib/plugins-routes';
import { SHIPPED_SKILL_IDS } from '@/lib/shipped-skills';
import { isImportableSource } from '@/lib/skill-import';
import { cn } from '@/lib/utils';
import { askAgentFor } from '../../ask-agent';
import type { SkillEntry } from '../source';

const SHEETS = 3;

function Tile({ className, children }: { className?: string; children: ReactNode }): ReactElement {
  return (
    <article className={cn('flex min-w-0 flex-col overflow-hidden rounded-[24px] bg-card [.light_&]:shadow-[0_1px_2px_hsl(20_25%_30%/0.05),0_8px_24px_-16px_hsl(20_30%_30%/0.22)]', className)}>
      {children}
    </article>
  );
}

/** The other tile: the first of plugin, importable and shipped skills there are any of. */
function other(entries: readonly SkillEntry[]): { kind: 'plugin' | 'global' | 'shipped'; href: string; entries: SkillEntry[] } | null {
  const plugin = entries.filter((entry) => entry.origin === 'plugin');
  if (plugin.length > 0) return { kind: 'plugin', href: skillsOriginHref('plugin'), entries: plugin };
  const global = entries.filter((entry) => isImportableSource(entry.skill.source));
  if (global.length > 0) return { kind: 'global', href: SKILLS_IMPORT, entries: global };
  const shipped = entries.filter((entry) => entry.origin === 'timon' && SHIPPED_SKILL_IDS.has(entry.skill.id));
  if (shipped.length > 0) return { kind: 'shipped', href: skillsOriginHref('timon'), entries: shipped };
  return null;
}

export function SkillsBento({ entries, onWrite }: { entries: readonly SkillEntry[]; onWrite: () => void }): ReactElement {
  const router = useRouter();
  const second = other(entries);
  const brand = { brand: BRAND.displayName };

  async function ask() {
    if (!(await askAgentFor(t('pluginsArea.skills.askText'), router))) toast.error(t('pluginsArea.skills.noMainAgent'));
  }

  return (
    <section aria-label={t('pluginsArea.skills.featured')} className="mt-6 grid grid-cols-12 gap-3">
      <Tile className={cn('col-span-12 min-h-[240px]', second && 'min-[1081px]:col-span-7')}>
        <div className="flex flex-col items-start gap-1.5 px-6 pt-6">
          <h2 className="m-0 text-[20px] font-semibold">{t('pluginsArea.skills.showOnce')}</h2>
          <p className="m-0 max-w-[46ch] text-[13.5px] text-muted-foreground">{t('pluginsArea.skills.showOnceText')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" onClick={() => void ask()} data-skill-ask>
              <MessageSquarePlus aria-hidden />
              {t('pluginsArea.skills.withAgent')}
            </Button>
            <Button type="button" variant="secondary" onClick={onWrite} data-skill-write>
              {t('pluginsArea.skills.writeIt')}
            </Button>
          </div>
        </div>
        <div aria-hidden className="mt-auto flex flex-col gap-2 p-6 text-[13px]">
          <span className="max-w-[88%] self-end rounded-2xl rounded-br-[5px] bg-foreground px-3.5 py-2 text-background">{t('pluginsArea.skills.exampleYou')}</span>
          <span className="flex max-w-[88%] items-center gap-2 self-start rounded-2xl rounded-bl-[5px] bg-muted px-3.5 py-2">
            <ScrollText className="size-4 shrink-0" />
            {t('pluginsArea.skills.exampleAgent')}
          </span>
        </div>
      </Tile>
      {second && (
        // Lavender on the light page, where a wash of the brand colour sinks into the beige ground.
        <Tile className="col-span-12 min-h-[220px] bg-primary/10 min-[1081px]:col-span-5 [.light_&]:bg-[oklch(0.925_0.036_285)]">
          <Link
            href={second.href}
            data-skill-shelf={second.kind}
            className="group flex h-full flex-col rounded-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="flex flex-col gap-1.5 px-6 pt-6">
              <span className="flex items-center gap-1.5 text-[18px] font-semibold">
                {t(`pluginsArea.skills.shelf.${second.kind}`, brand)}
                <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform motion-safe:group-hover:translate-x-1" />
              </span>
              <span className="max-w-[40ch] text-[13.5px] text-muted-foreground">{t(`pluginsArea.skills.shelf.${second.kind}Text`, brand)}</span>
            </span>
            <span className="mt-auto flex flex-col gap-1.5 px-6 pb-6 pt-4">
              {second.entries.slice(0, SHEETS).map((entry) => (
                <span key={entry.skill.path} className="flex min-w-0 items-center gap-2 rounded-xl bg-card px-3.5 py-2 text-[13px] font-medium">
                  <ScrollText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{entry.item.name}</span>
                </span>
              ))}
            </span>
          </Link>
        </Tile>
      )}
    </section>
  );
}
