'use client';

/**
 * A `PluginView` drawn with the shared pieces: its tile, its row and the one
 * action each screen gives it.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactElement, ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { catalogMediaProxyUrl } from '@/lib/marketplace';
import { pluginType } from '@/lib/plugin-browse';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { isUnsigned, type PluginView } from '@/lib/plugin-view';
import { pluginHref } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { PluginInstallButton, PluginRow, PluginTile } from './pieces';
import type { PluginTileValue } from './pieces-context';

export function tileOf(view: PluginView, size: PluginTileValue['size'] = 'md'): PluginTileValue {
  const imageUrl = catalogMediaProxyUrl(view.entry?.icon ?? null);
  return { id: view.id, name: view.name, category: view.category, brand: view.brand, iconUrl: view.iconUrl, imageUrl, size };
}

export function ViewTile({ view, size }: { view: PluginView; size?: PluginTileValue['size'] }): ReactElement {
  return <PluginTile value={tileOf(view, size)} />;
}

/** The words under a row's description: publisher, category (unless the page is one), installs. */
export function rowMeta(view: PluginView, options: { category?: boolean } = {}): string[] {
  return [
    view.publisher,
    options.category === false ? null : t(`pluginsArea.categories.${view.category}.name`),
    view.installs === null ? null : t('pluginsArea.pieces.installs', { count: view.installs }),
  ].filter((line): line is string => Boolean(line));
}

/**
 * What no state or trust badge says: an unsigned package, a browser half not yet
 * approved on this computer, a module running with a part missing.
 */
export function viewStates(view: PluginView): string[] {
  const { card } = view;
  return [
    isUnsigned(view) ? t('pluginsArea.pieces.unsigned') : null,
    card.awaitingApproval ? t('pluginsPage.awaitingApproval') : null,
    card.note,
  ].filter((line): line is string => Boolean(line));
}

export function ViewRow({ view, meta = [], dense = false, bare, lines, highlight, action = null, layout }: {
  view: PluginView;
  meta?: string[];
  dense?: boolean;
  bare?: boolean;
  lines?: 1 | 2;
  highlight?: string[];
  action?: ReactNode;
  /** `card`: in a grid of cards, which say their type. */
  layout?: 'card';
}): ReactElement {
  const router = useRouter();
  const href = pluginHref(view.id);
  const type = layout === 'card' ? pluginType(view) : null;
  return (
    <li data-plugin-id={view.id} className={layout === 'card' ? 'min-w-0' : undefined}>
      <PluginBoundary pluginId={view.id}>
        <PluginRow
          value={{
            plugin: {
              id: view.id,
              name: view.name,
              description: view.description,
              category: view.category,
              publisher: view.publisher,
              trust: view.trust,
              state: view.state,
              version: view.version,
              update: view.update,
              refusal: view.refusal,
              revoked: view.revoked,
              installs: view.installs,
              pro: view.pro,
            },
            tile: <ViewTile view={view} size={dense ? 'sm' : 'md'} />,
            meta: [...meta, ...viewStates(view)],
            dense,
            bare,
            lines,
            highlight,
            href,
            open: () => router.push(href),
            action,
            layout,
            kindTag: type ? { type, label: t(`pluginsArea.types.one.${type}`) } : undefined,
          }}
        />
      </PluginBoundary>
    </li>
  );
}

/** The switch of an installed plugin. A module of the core has none to flip. */
export function EnableSwitch({ view }: { view: PluginView }): ReactElement {
  const { toggle, busy } = usePluginsArea();
  const { card } = view;
  if (card.locked) {
    return <span className="whitespace-nowrap text-[13px] text-muted-foreground">{t('pluginsArea.pieces.alwaysOn')}</span>;
  }
  return (
    <Switch
      checked={card.enabled === true}
      disabled={!toggle || view.state === 'blocked' || busy === view.id}
      onCheckedChange={(enabled) => toggle?.(view.id, enabled)}
      aria-label={t('pluginsArea.pieces.enable', { name: view.name })}
    />
  );
}

export function InstallAction({ view, size = 'md' }: { view: PluginView; size?: 'md' | 'lg' }): ReactElement | null {
  const { canInstall, install, update, staging } = usePluginsArea();
  const reading = staging === view.id;
  const step = reading ? 'reading' : view.update ? 'update' : view.installed ? 'installed' : 'install';
  const run = !canInstall || reading || view.state === 'refused' ? null
    : view.update ? () => update(view.id)
      : view.installed ? null : () => install(view.id);
  if (!run && (step === 'install' || step === 'update')) return null;
  return <PluginInstallButton value={{ id: view.id, name: view.name, step, run, size }} />;
}

/** The few words that stand where a button would, and their colour. */
export function standing(view: PluginView): { key: string; tone: string } | null {
  if (view.revoked) return { key: 'pluginsArea.pieces.revoked', tone: 'text-destructive' };
  if (view.state === 'blocked') return { key: 'pluginsArea.pieces.notLoaded', tone: 'text-warning' };
  if (view.state === 'disabled') return { key: 'pluginsArea.pieces.disabled', tone: 'text-muted-foreground' };
  if (view.state !== 'refused') return null;
  const withdrawn = view.entry?.refusal?.code === 'yanked';
  return { key: withdrawn ? 'pluginsArea.pieces.withdrawn' : 'pluginsArea.pieces.incompatible', tone: 'text-warning' };
}

/** The action of a row among the catalog's: Install, Update, or where it already stands. */
export function DirectoryAction({ view }: { view: PluginView }): ReactElement | null {
  const { canInstall, proLocked } = usePluginsArea();
  const stands = view.update && canInstall ? null : standing(view);
  if (stands) return <span className={`whitespace-nowrap text-[13px] ${stands.tone}`}>{t(stands.key)}</span>;
  // Without a licence a Pro plugin is looked at, not installed: its page says what opens it.
  if (view.pro && proLocked && !view.installed) {
    return (
      <Button asChild size="sm" variant="secondary">
        <Link href={pluginHref(view.id)} aria-label={t('pluginsPro.discoverNamed', { name: view.name })}>
          <Lock aria-hidden />
          {t('pluginsPro.discover')}
        </Link>
      </Button>
    );
  }
  return <InstallAction view={view} />;
}
