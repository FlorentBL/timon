'use client';

/**
 * How one connector reads wherever it is listed: where it stands, the gesture
 * that repairs it, and its card. The gestures come from the Connectors space;
 * outside it (a search of another space), a row only leads to the page.
 */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { Check, Pencil, Plug, Trash2 } from 'lucide-react';
import { AppCardHost } from '@/components/app-card/app-card';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { GOOGLE_CONNECTOR_ROUTE } from '@/plugins-client/google-connector/model';
import { CARD_GRID } from '@/plugins-client/mcp-apps/connectors-section';
import type { CoverSource } from '../cover';
import type { ItemTileValue } from '../items/context';
import { ItemTile } from '../items/pieces';
import { ProviderWords } from '../provided-by';
import { useConnectorActions, useOptionalConnectorActions } from './actions-context';
import { repairOf, type ConnectorRepair } from './model';
import type { ConnectorEntry } from './source';

/** The hue of a tile without a publisher's mark. */
const CONNECTOR_HUE = 220;

export function connectorTile(entry: ConnectorEntry, size: ItemTileValue['size']): ItemTileValue {
  return { kind: 'connector', id: entry.item.id, name: entry.item.name, logo: entry.logo, hue: CONNECTOR_HUE, size };
}

/** The publisher's mark in one ink, for the watermark; else what the tile would show. */
function connectorMark(entry: ConnectorEntry): ReactElement {
  if (entry.logo?.mark) {
    return (
      <svg viewBox={entry.logo.mark.viewBox} className="size-full" focusable="false">
        {entry.logo.mark.paths.map((path, index) => <path key={index} d={path.d} fill="currentColor" />)}
      </svg>
    );
  }
  if (entry.logo) return <span className="text-[120px] font-bold leading-none max-[760px]:text-[84px]">{entry.logo.monogram}</span>;
  return <Plug className="size-full" strokeWidth={1.1} />;
}

/** The banner of a connector's page: the catalogue's palette, else its mark's colours. */
export function connectorCover(entry: ConnectorEntry): CoverSource {
  const logo = entry.logo
    ? [...(entry.logo.mark?.paths ?? []).flatMap((path) => (path.fill ? [path.fill] : [])), entry.logo.color]
    : [];
  return {
    kind: 'connector',
    id: entry.item.id,
    name: entry.item.name,
    imageUrl: null,
    palette: entry.view?.palette,
    logo,
    hue: CONNECTOR_HUE,
    mark: connectorMark(entry),
  };
}

export function repairFor(entry: ConnectorEntry): ConnectorRepair {
  return repairOf(entry.health, entry.origin, entry.view?.auth.type ?? null, entry.server?.transport_type);
}

/** A server a person, a mission or a plugin declared by address or command: its form is here. */
export function isEditable(entry: ConnectorEntry): boolean {
  return entry.server !== null && (entry.origin === 'manual' || (entry.origin === 'plugin' && entry.server.transport_type !== 'plugin'));
}

export function ConnectorState({ entry }: { entry: ConnectorEntry }): ReactElement {
  const { health } = entry;
  if (health === 'connected') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-[13px] text-muted-foreground" data-connector-state={health}>
        <Check className="h-3.5 w-3.5 text-success" aria-hidden />
        {t('apps.status.connected')}
      </span>
    );
  }
  const quiet = health === 'unchecked' || health === 'available';
  return (
    <span className={`whitespace-nowrap text-[13px] ${quiet ? 'text-muted-foreground' : 'text-warning'}`} data-connector-state={health}>
      {t(`connectorsSpace.state.${health}`)}
    </span>
  );
}

/** The one button that repairs this connector, or nothing. */
export function RepairAction({ entry, size = 'sm' }: { entry: ConnectorEntry; size?: 'sm' | 'default' }): ReactElement | null {
  const actions = useOptionalConnectorActions();
  const repair = repairFor(entry);
  const { id, name } = entry.item;
  if (!repair) return null;
  const link = (href: string, label: string): ReactElement => (
    <Button asChild size={size} variant="secondary"><Link href={href}>{label}</Link></Button>
  );
  if (repair === 'secrets') return link('/secrets', t('connectorsSpace.repair.secrets'));
  if (repair === 'google') return link(GOOGLE_CONNECTOR_ROUTE, t('connectorsSpace.repair.google'));
  const reconnect = entry.health === 'signin' ? t('connectorsSpace.repair.signin') : t('connectorsSpace.repair.reconnect');
  // A plugin's route is repaired in the plugin, which the connector's page names.
  if (repair === 'plugin' || !actions) return link(entry.href, repair === 'plugin' ? t('connectorsSpace.repair.plugin') : reconnect);
  if (!actions.canManage) return null;
  const label = repair === 'key' ? t('connectorsSpace.repair.key') : repair === 'edit' ? t('connectorsSpace.repair.edit') : reconnect;
  return (
    <Button
      size={size}
      aria-label={t('connectorsSpace.repair.named', { action: label, name })}
      onClick={() => {
        if (repair === 'edit') actions.edit(id);
        else if (entry.view) void actions.connect(entry.view);
        else void actions.signIn(id);
      }}
    >
      {label}
    </Button>
  );
}

/** A row's right side: the repair when there is one, else the state; then a hand-added server's two gestures. */
export function ConnectorRowAction({ entry }: { entry: ConnectorEntry }): ReactElement {
  const actions = useOptionalConnectorActions();
  const { id, name } = entry.item;
  if (entry.health === 'available') {
    return (
      <Button asChild size="sm" variant="secondary">
        <Link href={entry.href}>{t('apps.action.connect')}</Link>
      </Button>
    );
  }
  const repair = repairFor(entry);
  const repaired = repair !== null && (!actions || actions.canManage || repair === 'secrets' || repair === 'google' || repair === 'plugin');
  return (
    // On a phone the gestures stand under the state, which leaves the name its room.
    <span className="flex items-center gap-2 max-[520px]:flex-col max-[520px]:items-end max-[520px]:gap-1">
      {repaired ? <RepairAction entry={entry} /> : <ConnectorState entry={entry} />}
      {actions?.canManage && isEditable(entry) && (
        <span className="flex items-center">
          <Button size="icon" variant="ghost" className="h-8 w-8" title={t('connectorsSpace.edit')} aria-label={t('connectorsSpace.editNamed', { name })} onClick={() => actions.edit(id)}>
            <Pencil className="h-4 w-4" aria-hidden />
          </Button>
          <Button size="icon" variant="ghost" className="h-8 w-8" title={t('confirmDialog.delete')} aria-label={t('connectorsSpace.deleteNamed', { name })} onClick={() => void actions.remove(id, name)}>
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </span>
      )}
    </span>
  );
}

/** The card of a server no entry of the catalogue paints. */
function ServerCard({ entry }: { entry: ConnectorEntry }): ReactElement {
  const actions = useConnectorActions();
  const repair = repairFor(entry);
  return (
    <article data-server-card={entry.item.id} className="relative flex min-w-0 flex-col gap-3 rounded-[20px] bg-card p-4 transition-colors hover:bg-muted/60">
      <div className="flex min-w-0 items-center gap-3">
        <ItemTile value={connectorTile(entry, 'md')} />
        <div className="min-w-0">
          <Link
            href={entry.href}
            className="block truncate text-[14.5px] font-semibold after:absolute after:inset-0 after:rounded-[20px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {entry.item.name}
          </Link>
          {entry.item.author && (
            <div className="truncate text-[12.5px] text-muted-foreground"><ProviderWords item={entry.item} line={entry.item.author} /></div>
          )}
        </div>
      </div>
      <p className="m-0 line-clamp-2 flex-1 text-[13.5px] text-muted-foreground">{entry.item.description}</p>
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2">
        {actions.holders(entry.item.id)}
        <span className="relative z-[1] ml-auto inline-flex items-center gap-2">
          {repair && (actions.canManage || repair === 'secrets' || repair === 'google' || repair === 'plugin')
            ? <RepairAction entry={entry} />
            : <ConnectorState entry={entry} />}
        </span>
      </div>
    </article>
  );
}

/** Cards of connected connectors: the catalogue's through `apps.card`, the others drawn here. */
export function ConnectorGrid({ entries }: { entries: readonly ConnectorEntry[] }): ReactElement {
  const actions = useConnectorActions();
  return (
    <div className={CARD_GRID}>
      {entries.map((entry) => (entry.view
        ? <AppCardHost key={entry.item.id} value={actions.cardValue(entry.view)} />
        : <ServerCard key={entry.item.id} entry={entry} />))}
    </div>
  );
}
