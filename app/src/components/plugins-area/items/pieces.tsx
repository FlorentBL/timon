'use client';

/**
 * The tile, row and page connectors and skills are shown with: each is a host
 * that paints its slot's occupant, the product's while no plugin took it, and
 * the product's occupant beside it.
 */
import type { CSSProperties, ReactElement } from 'react';
import Link from 'next/link';
import { ArrowLeft, Plug, ScrollText } from 'lucide-react';
import { glyphOf } from '@/components/agent-avatar';
import { monogramInk } from '@/components/app-card/app-card';
import { t } from '@/lib/i18n';
import { ITEMS_PAGE_SLOT, ITEMS_ROW_SLOT, ITEMS_TILE_SLOT } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import { HeadingBar, TileOnCover } from '../cover-heading';
import { Piece } from '../pieces';
import { ProviderWords } from '../provided-by';
import { Marked, RowShell } from '../row-shell';
import {
  ItemPageProvider,
  ItemRowProvider,
  ItemTileProvider,
  useItemPage,
  useItemRow,
  useItemTile,
  type AreaItem,
  type ItemPageValue,
  type ItemRowValue,
  type ItemTileValue,
} from './context';

const TILE_SIZES: Record<ItemTileValue['size'], { box: string; glyph: string; letters: string }> = {
  sm: { box: 'h-9 w-9', glyph: 'h-4 w-4', letters: 'text-[13px]' },
  md: { box: 'h-11 w-11', glyph: 'h-5 w-5', letters: 'text-[15px]' },
  lg: { box: 'h-[84px] w-[84px]', glyph: 'h-9 w-9', letters: 'text-[26px]' },
};

export function ProductItemTile(): ReactElement | null {
  const tile = useItemTile();
  if (!tile) return null;
  const { box, glyph, letters } = TILE_SIZES[tile.size];
  if (tile.logo) {
    const ink = monogramInk(tile.logo.color);
    return (
      <span
        aria-hidden
        data-item-tile={tile.id}
        // The ring keeps a white tile visible on a light surface.
        className={cn('grid shrink-0 place-items-center rounded-[26%] font-semibold ring-1 ring-inset ring-black/[0.06] dark:ring-white/10', box, letters)}
        style={{ backgroundColor: tile.logo.color, color: ink }}
      >
        {tile.logo.mark ? (
          <svg viewBox={tile.logo.mark.viewBox} className={glyph} focusable="false">
            {tile.logo.mark.paths.map((path, index) => <path key={index} d={path.d} fill={path.fill ?? ink} />)}
          </svg>
        ) : tile.logo.monogram}
      </span>
    );
  }
  const Icon = tile.kind === 'skill' ? ScrollText : Plug;
  return (
    <span
      aria-hidden
      data-item-tile={tile.id}
      className={cn('timon-plugin-tile grid shrink-0 place-items-center rounded-[26%]', box)}
      style={{ '--tile-h': tile.hue } as CSSProperties}
    >
      <Icon className={glyph} />
    </span>
  );
}

export function ItemTile({ value }: { value: ItemTileValue }): ReactElement {
  return (
    <ItemTileProvider value={value}>
      <Piece slot={ITEMS_TILE_SLOT} Product={ProductItemTile} />
    </ItemTileProvider>
  );
}

/** How many holders a card names before it counts them. */
const NAMED_HOLDERS = 1;
const SHOWN_INITIALS = 3;

/** Who holds it, at the foot of a card: initials, then the name or how many. */
function Holders({ agents }: { agents: AreaItem['usedBy'] }): ReactElement | null {
  if (agents.length === 0) return null;
  return (
    <span data-item-users title={agents.map((agent) => agent.name).join(', ')} className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground">
      <span aria-hidden className="flex shrink-0 -space-x-1.5">
        {agents.slice(0, SHOWN_INITIALS).map((agent) => (
          <span key={agent.id} className="grid size-6 place-items-center rounded-full bg-muted text-[11px] font-semibold text-foreground ring-2 ring-card">
            {glyphOf(agent.name)}
          </span>
        ))}
      </span>
      <span className="truncate">
        {agents.length > NAMED_HOLDERS ? t('pluginsArea.items.agentCount', { count: agents.length }) : agents[0]!.name}
      </span>
    </span>
  );
}

/** The card layout of `items.row`: name and author, two lines of description, then who holds it and the one action. */
function ProductItemCard({ row }: { row: ItemRowValue }): ReactElement {
  const { item, highlight, meta } = row;
  const [author, ...rest] = meta;
  return (
    <div
      data-item-row={item.id}
      data-kind={item.kind}
      data-state={item.state}
      data-layout="card"
      // The card is white on the light page; its hover is a step off it.
      className="relative flex h-full min-w-0 flex-col gap-3 rounded-[20px] bg-card p-4 transition-colors hover:bg-muted [.light_&]:shadow-[0_1px_2px_hsl(20_25%_30%/0.05),0_8px_24px_-16px_hsl(20_30%_30%/0.22)]"
    >
      <div className="flex min-w-0 items-center gap-3">
        {row.tile}
        <div className="min-w-0 flex-1">
          {/* The whole card is the link: its `after` covers it, the action sits above. */}
          <Link
            href={row.href}
            className="block truncate text-[14.5px] font-semibold after:absolute after:inset-0 after:rounded-[20px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            <Marked text={item.name} words={highlight} />
          </Link>
          {author && <p className="m-0 truncate text-[12.5px] text-muted-foreground"><ProviderWords item={item} line={author} /></p>}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className={cn('m-0 line-clamp-2 break-words text-[13.5px] text-muted-foreground', !item.description && 'italic opacity-70')}>
          {item.description ? <Marked text={item.description} words={highlight} /> : t('pluginsArea.items.noDescription')}
        </p>
        {rest.length > 0 && (
          <p className="m-0 mt-1.5 flex min-w-0 flex-wrap gap-x-2.5 text-[12px] tabular-nums text-muted-foreground">
            {rest.map((line) => <span key={line} className="max-w-full truncate">{line}</span>)}
          </p>
        )}
        {item.note && <p className="m-0 mt-1 line-clamp-2 text-[12.5px] text-warning">{item.note}</p>}
      </div>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <Holders agents={item.usedBy} />
        {row.action && <div className="relative z-[1] ml-auto flex shrink-0 items-center gap-2">{row.action}</div>}
      </div>
    </div>
  );
}

export function ProductItemRow(): ReactElement | null {
  const row = useItemRow();
  if (!row) return null;
  if (row.layout === 'card') return <ProductItemCard row={row} />;
  const { item, highlight } = row;
  const users = item.usedBy.map((agent) => agent.name).join(', ');
  return (
    <RowShell
      data-item-row={item.id}
      data-kind={item.kind}
      data-state={item.state}
      tile={row.tile}
      name={item.name}
      href={row.href}
      description={item.description}
      lines={2}
      highlight={highlight}
      meta={(row.meta.length > 0 || users) && (
        <p className="m-0 mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] tabular-nums text-muted-foreground">
          {row.meta.map((line) => (
            <span key={line}>
              <ProviderWords item={item} line={line}><Marked text={line} words={highlight} /></ProviderWords>
            </span>
          ))}
          {users && <span data-item-users>{users}</span>}
        </p>
      )}
      notice={item.note && <p className="m-0 mt-0.5 line-clamp-2 text-[12.5px] text-warning">{item.note}</p>}
      action={row.action}
    />
  );
}

export function ItemRow({ value }: { value: ItemRowValue }): ReactElement {
  return (
    <ItemRowProvider value={value}>
      <Piece slot={ITEMS_ROW_SLOT} Product={ProductItemRow} />
    </ItemRowProvider>
  );
}

export function ProductItemPage(): ReactElement | null {
  const page = useItemPage();
  if (!page) return null;
  const { item, tabs, tab } = page;
  return (
    <div data-item-page={item.id} data-kind={item.kind}>
      <button
        type="button"
        onClick={page.back.run}
        className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg pl-1.5 pr-2.5 text-[13px] text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {page.back.label}
      </button>
      <div className="mt-3">{page.cover}</div>
      <HeadingBar>
        <TileOnCover>{page.tile}</TileOnCover>
        <div className="min-w-0 flex-1 basis-[200px] pt-11">
          <h1 className="m-0 break-words text-[26px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[22px]">{item.name}</h1>
          {(item.author || item.usedBy.length > 0) && (
            <p className="m-0 mt-1 flex flex-wrap gap-x-3 text-[13px] text-muted-foreground">
              {item.author && <span><ProviderWords item={item} line={item.author} shown /></span>}
              {item.usedBy.length > 0 && <span>{item.usedBy.map((agent) => agent.name).join(', ')}</span>}
            </p>
          )}
        </div>
        {page.action && <div className="flex items-center gap-2 pt-11 max-[680px]:w-full max-[680px]:pt-0">{page.action}</div>}
      </HeadingBar>
      {item.description && <p className="m-0 mt-4 max-w-[70ch] break-words text-[15px]">{item.description}</p>}
      {item.note && <p className="m-0 mt-3 rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-warning">{item.note}</p>}
      {tabs.length > 1 && (
        <div role="tablist" className="mt-6 flex flex-wrap gap-1">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => page.selectTab(entry.id)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[13.5px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                tab === entry.id ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-card hover:text-foreground',
              )}
            >
              {entry.label}
              {entry.count !== null && <span className="tabular-nums opacity-65">{entry.count}</span>}
            </button>
          ))}
        </div>
      )}
      {/* With nothing to read beside them, the facts stand under the text rather than alone on the right. */}
      <div className={cn('mt-6 grid gap-8', page.body && page.aside && 'min-[901px]:grid-cols-[minmax(0,1fr)_260px]')}>
        {page.body && <div role={tabs.length > 1 ? 'tabpanel' : undefined} className="min-w-0">{page.body}</div>}
        {page.aside && <aside className={cn('flex min-w-0 flex-col gap-5', !page.body && 'max-w-md')}>{page.aside}</aside>}
      </div>
    </div>
  );
}

export function ItemPage({ value }: { value: ItemPageValue }): ReactElement {
  return (
    <ItemPageProvider value={value}>
      <Piece slot={ITEMS_PAGE_SLOT} Product={ProductItemPage} />
    </ItemPageProvider>
  );
}
