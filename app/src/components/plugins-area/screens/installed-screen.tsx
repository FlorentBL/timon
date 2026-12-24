'use client';

/**
 * What this machine has installed, grouped by what it asks of the reader: to
 * check, to update, on, off. The modules of the product have their own screen.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { fetchCatalogVersions } from '@/lib/marketplace';
import { GALLERY_PROVENANCES, GALLERY_TYPES, kindLabel, matchesFilter, type GalleryType, type PluginProvenance } from '@/lib/plugin-gallery';
import { attentionReason, releaseNoteLine, type PendingUpdate, type UpdateOutcome } from '@/lib/plugin-installed';
import { searchTerms } from '@/lib/plugin-search';
import { fold, groupInstalled, matchesName, type InstalledGroup, type PluginView } from '@/lib/plugin-view';
import {
  CONNECTORS_CONNECTED, installedHref, pluginHref, PLUGINS_HOME, PLUGINS_PRO, SKILLS_HOME, skillsOriginHref, spaceSearchHref,
} from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { SourceNotice } from '../also-in';
import { usePluginsArea } from '../area-data';
import { CARD_COLUMNS } from '../card-shell';
import { declaredFirst, type ConnectorEntry } from '../connectors/source';
import { ConnectorEntryRow } from '../items/entry-rows';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, Loading, replaceAddress, Screen, ScreenHead, useSearchEverywhere } from '../screen-parts';
import { SkillCards } from '../skills/lists';
import { searchSkills, type SkillEntry } from '../skills/source';
import { useOptionalAreaSources } from '../sources';
import { outcomeKey, startUpdateAll, useUpdateAll } from '../update-all';
import { EnableSwitch, InstallAction, ViewRow } from '../view-row';

/** The provenance and type the old gallery kept in its address (`?p=`, `?t=`). */
function legacyFilters(params: { get(name: string): string | null }): { p: PluginProvenance | 'all'; t: GalleryType | 'all' } {
  const p = params.get('p') as PluginProvenance | null;
  const kind = params.get('t')?.split(',')[0]?.trim() as GalleryType | undefined;
  return {
    p: p && GALLERY_PROVENANCES.includes(p) ? p : 'all',
    t: kind && GALLERY_TYPES.includes(kind) ? kind : 'all',
  };
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }): ReactElement {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={t('pluginsInstalled.removeFilter', { filter: label })}
      className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-foreground px-3 text-[13px] font-medium text-background"
    >
      {label}
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

/** The first line of the notes of each version waiting, read from the catalog's cached page. */
function useReleaseNotes(views: readonly PluginView[], catalogOn: boolean): Readonly<Record<string, string>> {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const wanted = catalogOn
    ? views.filter((view) => view.update && view.entry).map((view) => outcomeKey(view.id, view.update!)).join(' ')
    : '';

  useEffect(() => {
    let cancelled = false;
    for (const key of wanted.split(' ').filter(Boolean)) {
      const at = key.lastIndexOf('@');
      const id = key.slice(0, at);
      const version = key.slice(at + 1);
      // No notes, or no answer: the row keeps the plugin's description.
      void fetchCatalogVersions(id).then((answer) => {
        const line = releaseNoteLine(answer.page.versions.find((entry) => entry.version === version)?.releaseNotes);
        if (line && !cancelled) setNotes((current) => ({ ...current, [key]: line }));
      }, () => {});
    }
    return () => { cancelled = true; };
  }, [wanted]);

  return notes;
}

/** The row as this group words it: the reason in place of the description, or what the version brings. */
function rowView(view: PluginView, group: InstalledGroup, note: string | undefined, outcome: UpdateOutcome | undefined): PluginView {
  if (group === 'attention') {
    // The reason says it: no second line under it saying the same.
    const signed = view.state === 'blocked' ? null : view.card.signed;
    return { ...view, description: null, refusal: attentionReason(view), card: { ...view.card, signed, awaitingApproval: false } };
  }
  if (group === 'updates') {
    return { ...view, description: note ?? view.description, refusal: outcome?.kind === 'failed' ? outcome.message : null };
  }
  return view;
}

/** Where the row of a plugin to check leads: a Pro one refused for want of the licence, to the offer. */
export function attentionHref(view: PluginView): string {
  return view.pro && view.installed?.reason === 'skipped:unlicensed' ? PLUGINS_PRO : pluginHref(view.id);
}

function RowAction({ view, group, updating }: { view: PluginView; group: InstalledGroup; updating: boolean }): ReactElement | null {
  const router = useRouter();
  const { canInstall } = usePluginsArea();
  if (group === 'attention') {
    return (
      <Button type="button" size="sm" variant="secondary" aria-label={t('pluginsInstalled.viewNamed', { name: view.name })} onClick={() => router.push(attentionHref(view))}>
        {t('pluginsInstalled.view')}
      </Button>
    );
  }
  if (updating) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {t('pluginsInstalled.updating')}
      </span>
    );
  }
  // Only a superadmin updates: everyone else keeps the switch.
  if (group === 'updates' && canInstall) return <InstallAction view={view} />;
  return <EnableSwitch view={view} />;
}

/** How many skills of other tools, projects and plugins the list shows. */
const OTHER_SKILLS_SHOWN = 6;

const GROUP_LINK = 'rounded text-[13px] font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function SkillGroup({ group, title, count, manage, children }: {
  group: string;
  title: string;
  count: number;
  manage: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section className="mt-9" data-group={group}>
      <header className="mb-3 flex min-h-[34px] flex-wrap items-center gap-2.5">
        <h2 className="m-0 text-[14.5px] font-semibold">
          {title} <span className="font-normal tabular-nums text-muted-foreground">{count}</span>
        </h2>
        <Link href={manage} className={cn('ml-auto', GROUP_LINK)}>{t('connectorsSpace.home.manage')}</Link>
      </header>
      {children}
    </section>
  );
}

export function InstalledScreen(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const { installed, views, catalogOn, canInstall, staging, reload } = usePluginsArea();
  const batch = useUpdateAll();
  const q = params.get('q') ?? '';
  const legacy = legacyFilters(params);
  const write = (next: { p?: string; t?: string }): void => replaceAddress(installedHref({ q, ...legacy, ...next }));

  const mine = views.filter((view) => view.installed !== null && !view.bundled);
  const shown = mine.filter((view) => matchesName(view, q) && matchesFilter(view.installed!, { provenance: legacy.p, type: legacy.t, query: '' }));
  const groups = groupInstalled(shown);
  const notes = useReleaseNotes(shown, catalogOn);
  // The connected MCP connectors are installed too: what this machine can use.
  const sources = useOptionalAreaSources();
  const connectors = sources?.offered.includes('connectors') ? sources.connectors : null;
  const declared = declaredFirst(connectors?.items ?? []);
  const named = (entry: ConnectorEntry): boolean => fold(entry.item.name).includes(fold(q));
  // The provenance and type kept from the old gallery are about plugins only.
  const pluginsOnly = legacy.p !== 'all' || legacy.t !== 'all';
  const linked = pluginsOnly ? [] : declared.filter(named);
  // Skills are installed too. Timon's own stand apart; those of other tools,
  // projects and plugins can be dozens, so only the first are shown.
  const skillSource = sources?.offered.includes('skills') ? sources.skills : null;
  const skills = skillSource?.items ?? [];
  const skillNamed = (entry: SkillEntry): boolean => fold(`${entry.item.name} ${entry.item.id}`).includes(fold(q));
  const foundSkills = pluginsOnly ? [] : skills.filter(skillNamed);
  const own = foundSkills.filter((entry) => entry.origin === 'timon');
  const others = foundSkills.filter((entry) => entry.origin !== 'timon');
  // What the link's list will hold: the search reads more than the name.
  const linkedSkills = q ? searchSkills(skills, searchTerms(q)).length : skills.length;
  const everything = mine.length + declared.length + skills.length;
  const unread = (status: string): boolean => status === 'idle' || status === 'loading';
  const reading = (connectors !== null && unread(connectors.status)) || (skillSource !== null && unread(skillSource.status));
  const noneByName = everything > 0 && !reading && q.trim() !== ''
    && !mine.some((view) => matchesName(view, q)) && !declared.some(named) && !skills.some(skillNamed);
  const everywhere = useSearchEverywhere(q);

  const outcomeOf = (view: PluginView): UpdateOutcome | undefined => (view.update ? batch.outcomes[outcomeKey(view.id, view.update)] : undefined);
  const needsAgreement = (view: PluginView): boolean => view.installed?.update?.consent === 'required' || outcomeOf(view)?.kind === 'consent';
  // Every update waiting, not only those a filter shows: "all" means all.
  const pending: PendingUpdate[] = groupInstalled(mine)
    .filter((entry) => entry.group === 'updates')
    .flatMap((entry) => entry.views)
    .map((view) => ({ id: view.id, version: view.update!, consent: view.installed?.update?.consent ?? 'unknown' }));
  const canUpdateAll = canInstall && pending.length > 1 && pending.some((item) => item.consent !== 'required');

  return (
    <Screen testId="plugins-installed">
      <ScreenHead title={t('pluginsInstalled.title')} />
      {pluginsOnly && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {legacy.p !== 'all' && <FilterChip label={t(`pluginsPage.provenance.${legacy.p}`)} onRemove={() => write({ p: 'all' })} />}
          {legacy.t !== 'all' && <FilterChip label={kindLabel(legacy.t)} onRemove={() => write({ t: 'all' })} />}
        </div>
      )}
      <AreaNotices />
      {installed === null && <Loading />}
      {installed !== null && everything === 0 && !reading && (
        <PluginEmptyState
          title={t('pluginsInstalled.empty')}
          text={t('pluginsInstalled.emptyText')}
          action={catalogOn ? { label: t('pluginsInstalled.discover'), run: () => router.push(PLUGINS_HOME) } : null}
        />
      )}
      {noneByName && (
        <PluginEmptyState
          title={t('pluginsInstalled.noName')}
          text={catalogOn ? t('pluginsInstalled.noNameText') : null}
          action={everywhere}
        />
      )}
      {!noneByName && !reading && everything > 0 && shown.length === 0 && linked.length === 0 && foundSkills.length === 0 && (
        <PluginEmptyState
          title={t('pluginsArea.pieces.noMatch')}
          action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => replaceAddress(installedHref()) }}
        />
      )}
      {groups.map(({ group, views: rows }) => (
        <section key={group} className="mt-7" data-group={group}>
          <header className="mb-2 flex min-h-[34px] flex-wrap items-center gap-2.5">
            <h2 className="m-0 text-[14.5px] font-semibold">
              {t(`pluginsInstalled.group.${group}`)} <span className="font-normal tabular-nums text-muted-foreground">{rows.length}</span>
            </h2>
            {group === 'updates' && canUpdateAll && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-auto"
                disabled={batch.running || staging !== null}
                onClick={() => { void startUpdateAll(pending, reload); }}
              >
                {batch.running && <Loader2 className="animate-spin" aria-hidden />}
                {t(batch.running ? 'pluginsInstalled.updating' : 'pluginsInstalled.updateAll')}
              </Button>
            )}
          </header>
          <RowList>
            {rows.map((view) => (
              <ViewRow
                key={view.id}
                view={rowView(view, group, view.update ? notes[outcomeKey(view.id, view.update)] : undefined, outcomeOf(view))}
                meta={[
                  view.update ? t('pluginsInstalled.versions', { from: view.version ?? '', to: view.update }) : view.version ?? '',
                  t(`pluginsArea.categories.${view.category}.name`),
                  group === 'updates' && needsAgreement(view) ? t('pluginsInstalled.needsAgreement') : '',
                ].filter(Boolean)}
                action={<RowAction view={view} group={group} updating={batch.waiting.has(view.id)} />}
              />
            ))}
          </RowList>
        </section>
      ))}
      {connectors && <SourceNotice space="connectors" standing={connectors} />}
      {linked.length > 0 && (
        <section className="mt-9" data-group="connectors">
          <header className="mb-3 flex min-h-[34px] flex-wrap items-center gap-2.5">
            <h2 className="m-0 text-[14.5px] font-semibold">
              {t('pluginsArea.types.mcp')} <span className="font-normal tabular-nums text-muted-foreground">{linked.length}</span>
            </h2>
            <Link href={CONNECTORS_CONNECTED} className={cn('ml-auto', GROUP_LINK)}>
              {t('connectorsSpace.home.manage')}
            </Link>
          </header>
          <ul className={CARD_COLUMNS}>
            {linked.map((entry) => <li key={entry.item.id} className="min-w-0"><ConnectorEntryRow entry={entry} layout="card" /></li>)}
          </ul>
        </section>
      )}
      {skillSource && <SourceNotice space="skills" standing={skillSource} />}
      {own.length > 0 && (
        <SkillGroup group="skills" title={t('pluginsInstalled.skills', { brand: BRAND.displayName })} count={own.length} manage={skillsOriginHref('timon')}>
          <SkillCards entries={own} tagged />
        </SkillGroup>
      )}
      {others.length > 0 && (
        <SkillGroup group="other-skills" title={t('pluginsInstalled.otherSkills')} count={others.length} manage={SKILLS_HOME}>
          <SkillCards entries={others.slice(0, OTHER_SKILLS_SHOWN)} tagged />
          {others.length > OTHER_SKILLS_SHOWN && (
            <p className="m-0 mt-3">
              <Link href={q ? spaceSearchHref('skills', q) : SKILLS_HOME} className={GROUP_LINK}>
                {t('pluginsInstalled.seeSkills', { count: linkedSkills })}
              </Link>
            </p>
          )}
        </SkillGroup>
      )}
    </Screen>
  );
}
