'use client';

/**
 * The pieces the screens of the Plugins area share: tile, row, install button
 * and empty state. Each is a host that paints its slot's occupant, the
 * product's while no plugin took it, and the product's occupant beside it.
 * The trust badge and the switch are the app's own (`CatalogTrustBadge`,
 * `Switch`).
 */
import { useState, type ComponentType, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import {
  Activity, AudioLines, Blocks, Check, CodeXml, Cpu, Loader2, MessageCircle, Palette, PenLine, Users, type LucideIcon,
} from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { Picto } from '@/components/picto';
import { CatalogTrustBadge } from '@/components/plugin-install-catalog';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import type { PluginCategory } from '@/lib/plugin-categories';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { CardShell, KindTag } from './card-shell';
import { pluginLook } from './icon-look';
import { ProBadge } from './pro-badge';
import { Marked, RowShell } from './row-shell';
import {
  PLUGINS_EMPTY_SLOT,
  PLUGINS_INSTALL_SLOT,
  PLUGINS_ROW_SLOT,
  PLUGINS_TILE_SLOT,
} from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import {
  PluginEmptyStateProvider,
  PluginInstallButtonProvider,
  PluginRowProvider,
  PluginTileProvider,
  usePluginEmptyState,
  usePluginInstallButton,
  usePluginRow,
  usePluginTile,
  type PluginEmptyStateValue,
  type PluginInstallButtonValue,
  type PluginRowValue,
  type PluginTileValue,
} from './pieces-context';

export const CATEGORY_ICONS: Record<PluginCategory, LucideIcon> = {
  ai: Cpu,
  communication: MessageCircle,
  development: CodeXml,
  publishing: PenLine,
  agents: Users,
  voice: AudioLines,
  monitoring: Activity,
  appearance: Palette,
  other: Blocks,
};

/** A plugin took the slot: what it paints is not Timon's to move or to hide. */
export function useClaimed(slot: string): boolean {
  return useSlotEntries(slot).some((entry) => !entry.fallback);
}

/** A slot's occupant, the product's while no plugin took it. */
export function Piece({ slot, Product }: { slot: string; Product: ComponentType }): ReactElement {
  const claimed = useSlotEntries(slot).length > 0;
  return claimed ? <SlotSingle name={slot} /> : <Product />;
}

const TILE_SIZES: Record<PluginTileValue['size'], { box: string; glyph: string }> = {
  sm: { box: 'h-9 w-9', glyph: 'h-4 w-4' },
  md: { box: 'h-11 w-11', glyph: 'h-5 w-5' },
  lg: { box: 'h-[84px] w-[84px]', glyph: 'h-9 w-9' },
};

/** A tile in a logo's own colours; the ring keeps a white one, or a black one, visible. */
export const LOGO_TILE = 'ring-1 ring-inset ring-black/[0.06] dark:ring-white/10';

export function ProductPluginTile(): ReactElement | null {
  const tile = usePluginTile();
  // Keyed by address: a tile reused for another plugin tries that one's picture.
  const [broken, setBroken] = useState<string | null>(null);
  if (!tile) return null;
  const { box, glyph } = TILE_SIZES[tile.size];
  const Icon = CATEGORY_ICONS[tile.category];
  const look = pluginLook(tile);
  if (look.drawn === 'image' && look.url !== broken) {
    return (
      <span aria-hidden data-plugin-tile={tile.id} className={cn('shrink-0 overflow-hidden rounded-[26%] bg-secondary', box)}>
        <img src={look.url} alt="" className="size-full object-cover" onError={() => setBroken(look.url)} />
      </span>
    );
  }
  const own = look.drawn === 'image' ? look.otherwise : look;
  return (
    <span
      aria-hidden
      data-plugin-tile={tile.id}
      className={cn('grid shrink-0 place-items-center rounded-[26%]', own.drawn === 'logo' ? LOGO_TILE : 'timon-plugin-tile', box)}
      style={own.drawn === 'logo' ? { backgroundColor: own.fill, color: own.ink } : { '--tile-h': own.hue } as CSSProperties}
    >
      {tile.brand
        ? <BrandMark brand={tile.brand} className={glyph} />
        : tile.iconUrl
          ? <Picto icon={tile.iconUrl} className={glyph} />
          : <Icon className={glyph} />}
    </span>
  );
}

export function PluginTile({ value }: { value: PluginTileValue }): ReactElement {
  return (
    <PluginTileProvider value={value}>
      <Piece slot={PLUGINS_TILE_SLOT} Product={ProductPluginTile} />
    </PluginTileProvider>
  );
}

export function ProductPluginRow(): ReactElement | null {
  const row = usePluginRow();
  if (!row) return null;
  const { plugin, dense, highlight } = row;
  const notice = plugin.refusal && (
    <p className={cn('m-0 mt-0.5 line-clamp-2 text-[12.5px] max-[680px]:line-clamp-4', plugin.revoked ? 'text-destructive' : 'text-warning')}>
      {plugin.refusal}
    </p>
  );
  if (row.layout === 'card') {
    // The publisher stands under the name, not again among the other words.
    const words = row.meta.filter((line) => line !== plugin.publisher);
    return (
      <CardShell
        data-plugin-row={plugin.id}
        data-state={plugin.state}
        tile={row.tile}
        name={plugin.name}
        href={row.href}
        badge={(
          <>
            {plugin.pro && <ProBadge />}
            {plugin.trust && <CatalogTrustBadge trust={plugin.trust} plain />}
          </>
        )}
        subtitle={plugin.publisher && <Marked text={plugin.publisher} words={highlight} />}
        description={plugin.description}
        highlight={highlight}
        extra={(
          <>
            {words.length > 0 && (
              <p className="m-0 mt-1.5 flex flex-wrap gap-x-2.5 text-[12px] tabular-nums text-muted-foreground">
                {words.map((line) => <span key={line}><Marked text={line} words={highlight} /></span>)}
              </p>
            )}
            {notice}
          </>
        )}
        footer={row.kindTag && <KindTag tag={row.kindTag} />}
        action={row.action}
      />
    );
  }
  return (
    <RowShell
      data-plugin-row={plugin.id}
      data-state={plugin.state}
      tile={row.tile}
      name={plugin.name}
      href={row.href}
      badge={(
        <>
          {plugin.pro && <ProBadge />}
          {plugin.trust && !dense && !row.bare && <CatalogTrustBadge trust={plugin.trust} plain />}
        </>
      )}
      description={plugin.description}
      dense={dense}
      lines={row.lines}
      highlight={highlight}
      meta={row.meta.length > 0 && (
        <p className="m-0 mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] tabular-nums text-muted-foreground">
          {row.meta.map((line) => <span key={line}><Marked text={line} words={highlight} /></span>)}
        </p>
      )}
      notice={notice}
      action={row.action}
    />
  );
}

export function PluginRow({ value }: { value: PluginRowValue }): ReactElement {
  return (
    <PluginRowProvider value={value}>
      <Piece slot={PLUGINS_ROW_SLOT} Product={ProductPluginRow} />
    </PluginRowProvider>
  );
}

export function ProductPluginInstallButton(): ReactElement | null {
  const button = usePluginInstallButton();
  if (!button) return null;
  const { step, run, name, size } = button;
  if (step === 'installed') {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-muted-foreground" data-plugin-install="installed">
        <Check className="h-4 w-4 text-success" aria-hidden />
        {t('pluginsArea.pieces.installed')}
      </span>
    );
  }
  if (!run && step !== 'reading') return null;
  const label = step === 'reading'
    ? t('pluginsArea.pieces.reading')
    : t(step === 'update' ? 'pluginsArea.pieces.update' : 'pluginsArea.pieces.install');
  return (
    <Button
      type="button"
      size={size === 'lg' ? 'lg' : 'sm'}
      variant={step === 'update' || size === 'lg' ? 'default' : 'secondary'}
      disabled={step === 'reading'}
      onClick={run ?? undefined}
      aria-label={step === 'reading' ? undefined : t(step === 'update' ? 'pluginsArea.pieces.updateNamed' : 'pluginsArea.pieces.installNamed', { name })}
      data-plugin-install={step}
    >
      {step === 'reading' && <Loader2 className="animate-spin" aria-hidden />}
      {label}
    </Button>
  );
}

export function PluginInstallButton({ value }: { value: PluginInstallButtonValue }): ReactElement {
  return (
    <PluginInstallButtonProvider value={value}>
      <Piece slot={PLUGINS_INSTALL_SLOT} Product={ProductPluginInstallButton} />
    </PluginInstallButtonProvider>
  );
}

export function ProductPluginEmptyState(): ReactElement | null {
  const empty = usePluginEmptyState();
  if (!empty) return null;
  return (
    <div className="flex flex-col items-center gap-2 py-14 text-center" data-plugin-empty>
      <h2 className="m-0 text-[18px] font-semibold">{empty.title}</h2>
      {empty.text && <p className="m-0 mb-2 max-w-md text-muted-foreground">{empty.text}</p>}
      {empty.action && (
        <Button type="button" variant={empty.action.primary ? 'default' : 'secondary'} size="sm" onClick={empty.action.run}>{empty.action.label}</Button>
      )}
    </div>
  );
}

export function PluginEmptyState({ title, text = null, action = null }: Partial<PluginEmptyStateValue> & { title: string }): ReactElement {
  return (
    <PluginEmptyStateProvider value={{ title, text, action }}>
      <Piece slot={PLUGINS_EMPTY_SLOT} Product={ProductPluginEmptyState} />
    </PluginEmptyStateProvider>
  );
}

/**
 * A group of rows on its panel, one column, or two on a wide island. Every list
 * of the area is one, whichever space it belongs to: white on the light page,
 * lifted by a faint shadow there only, and gone when it holds nothing.
 */
export function RowList({ children, columns = 1 }: { children: ReactNode; columns?: 1 | 2 }): ReactElement {
  return (
    <ul
      data-row-panel
      className={cn(
        'm-0 grid list-none grid-cols-[minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded-[20px] bg-card p-2 empty:hidden',
        '[.light_&]:shadow-[0_1px_2px_hsl(20_25%_30%/0.05),0_8px_24px_-16px_hsl(20_30%_30%/0.22)]',
        columns === 2 && 'min-[681px]:grid-cols-[repeat(2,minmax(0,1fr))]',
      )}
    >
      {children}
    </ul>
  );
}
