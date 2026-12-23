'use client';

/**
 * The pieces the screens of the Plugins area share: tile, row, install button
 * and empty state. Each is a host that paints its slot's occupant, the
 * product's while no plugin took it, and the product's occupant beside it.
 * The trust badge and the switch are the app's own (`CatalogTrustBadge`,
 * `Switch`).
 */
import { useState, type ComponentType, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity, AudioLines, Blocks, Check, CodeXml, Cpu, Loader2, MessageCircle, Palette, PenLine, Users, type LucideIcon,
} from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { Picto } from '@/components/picto';
import { CatalogTrustBadge } from '@/components/plugin-install-catalog';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { CATEGORY_HUES, type PluginCategory } from '@/lib/plugin-categories';
import { highlightParts } from '@/lib/plugin-search';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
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

/** Hues of the providers' logos, where a brand has a colour of its own. */
const BRAND_HUES: Record<string, number> = {
  anthropic: 45, claude: 45, openai: 170, xai: 270, grok: 270, github: 285, moonshot: 255,
  zhipu: 250, qwen: 295, ollama: 80, opencode: 60, pi: 150, llmtr: 20,
};

function Piece({ slot, Product }: { slot: string; Product: ComponentType }): ReactElement {
  const claimed = useSlotEntries(slot).length > 0;
  return claimed ? <SlotSingle name={slot} /> : <Product />;
}

const TILE_SIZES: Record<PluginTileValue['size'], { box: string; glyph: string }> = {
  sm: { box: 'h-9 w-9', glyph: 'h-4 w-4' },
  md: { box: 'h-11 w-11', glyph: 'h-5 w-5' },
  lg: { box: 'h-[84px] w-[84px]', glyph: 'h-9 w-9' },
};

export function ProductPluginTile(): ReactElement | null {
  const tile = usePluginTile();
  // Keyed by address: a tile reused for another plugin tries that one's picture.
  const [broken, setBroken] = useState<string | null>(null);
  if (!tile) return null;
  const { box, glyph } = TILE_SIZES[tile.size];
  const Icon = CATEGORY_ICONS[tile.category];
  const hue = (tile.brand ? BRAND_HUES[tile.brand] : undefined) ?? CATEGORY_HUES[tile.category];
  const image = tile.imageUrl;
  if (image && image !== broken) {
    return (
      <span aria-hidden data-plugin-tile={tile.id} className={cn('shrink-0 overflow-hidden rounded-[26%] bg-secondary', box)}>
        <img src={image} alt="" className="size-full object-cover" onError={() => setBroken(image)} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-plugin-tile={tile.id}
      className={cn('timon-plugin-tile grid shrink-0 place-items-center rounded-[26%]', box)}
      style={{ '--tile-h': hue } as CSSProperties}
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

/** `text` with the searched words marked. */
function Marked({ text, words }: { text: string; words: readonly string[] | undefined }): ReactNode {
  if (!words?.length) return text;
  return highlightParts(text, words).map((part, index) => (part.mark
    ? <mark key={index} className="-mx-0.5 rounded bg-primary/15 px-0.5 text-primary">{part.text}</mark>
    : part.text));
}

export function ProductPluginRow(): ReactElement | null {
  const row = usePluginRow();
  if (!row) return null;
  const { plugin, dense, highlight } = row;
  return (
    <div
      data-plugin-row={plugin.id}
      data-state={plugin.state}
      className={cn('relative flex min-w-0 items-center gap-3.5 rounded-2xl px-3 transition-colors hover:bg-card', dense ? 'py-2' : 'py-3')}
    >
      {row.tile}
      <div className="min-w-0 flex-1">
        {/* The badge drops under a long name rather than cutting it. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {/* The whole row is the link: its `after` covers it, the action sits above. */}
          <Link
            href={row.href}
            className={cn(
              'truncate font-semibold after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring',
              dense ? 'text-[13.5px]' : 'text-[14.5px]',
            )}
          >
            <Marked text={plugin.name} words={highlight} />
          </Link>
          {plugin.trust && !dense && !row.bare && <CatalogTrustBadge trust={plugin.trust} plain />}
        </div>
        {plugin.description && (
          <p className={cn('m-0 text-muted-foreground', row.lines === 2 ? 'line-clamp-2' : 'line-clamp-1', dense ? 'text-[12.5px]' : 'text-[13.5px]')}>
            <Marked text={plugin.description} words={highlight} />
          </p>
        )}
        {row.meta.length > 0 && (
          <p className="m-0 mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] tabular-nums text-muted-foreground">
            {row.meta.map((line) => <span key={line}><Marked text={line} words={highlight} /></span>)}
          </p>
        )}
        {plugin.refusal && (
          <p className={cn('m-0 mt-0.5 line-clamp-2 text-[12.5px] max-[680px]:line-clamp-4', plugin.revoked ? 'text-destructive' : 'text-warning')}>
            {plugin.refusal}
          </p>
        )}
      </div>
      {row.action && <div className="relative z-[1] flex shrink-0 items-center gap-2">{row.action}</div>}
    </div>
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

/** A heading with rows under it: one column, or two on a wide island. */
export function RowList({ children, columns = 1 }: { children: ReactNode; columns?: 1 | 2 }): ReactElement {
  return <ul className={cn('-mx-3 my-0 grid list-none grid-cols-[minmax(0,1fr)] gap-x-5 gap-y-0.5 p-0', columns === 2 && 'min-[681px]:grid-cols-[repeat(2,minmax(0,1fr))]')}>{children}</ul>;
}
