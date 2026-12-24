'use client';

/**
 * The page of one connector, on the common item page: what it is and how it is
 * reached, the agents that use it, and the tools Timon has read from it.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { getLocale, t } from '@/lib/i18n';
import { formatDateTime } from '@/lib/intl';
import { connectorDomainKey } from '@/lib/plugin-browse';
import { connectorsLocation } from '@/lib/plugins-routes';
import { GOOGLE_CONNECTOR_ROUTE } from '@/plugins-client/google-connector/model';
import { appCardApp } from '@/plugins-client/mcp-apps/connectors-section';
import { SourceNotice } from '../../also-in';
import { useAreaNav } from '../../area-nav';
import { PluginCover } from '../../cover';
import { ItemDetails } from '../../items/details';
import { ItemPage, ItemTile } from '../../items/pieces';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { useScopeRights } from '../access';
import { ConnectorAccess } from '../access-piece';
import { useConnectorActions } from '../actions-context';
import { Holders } from '../agent-picker';
import { assignServer, excludeServer, fetchAgents, fetchServer, setServerScope, type ServerDetail } from '../api';
import { CopyField } from '../copy-field';
import { assignable, displayCommand, displayUrl, holds, holdersKnown, type AgentRef } from '../model';
import { OutcomeBanner } from '../outcome-banner';
import { ConnectorState, RepairAction, connectorCover, connectorTile, isEditable, repairFor } from '../parts';
import { CONNECTORS_CHANGED, originLabel, type ConnectorEntry } from '../source';

type Tab = 'overview' | 'agents' | 'tools';

function Panel({ title, children }: { title?: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-[20px] bg-card p-5">
      {title && <h2 className="m-0 text-[15px] font-semibold">{title}</h2>}
      {children}
    </section>
  );
}

function Note({ children }: { children: ReactNode }): ReactElement {
  return <p className="m-0 max-w-[70ch] break-words text-[13.5px] text-muted-foreground">{children}</p>;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }): ReactElement {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-[13.5px] text-primary hover:underline focus-visible:underline">
      {children}
    </a>
  );
}

/** How an official connector signs in, from the catalogue's own entry. */
function CatalogueConnection({ entry }: { entry: ConnectorEntry }): ReactElement | null {
  const { consentUrl } = useConnectorActions();
  if (!entry.view) return null;
  const app = appCardApp(entry.view, getLocale());
  const consent = consentUrl(entry.item.id);
  return (
    <Panel title={t('apps.details.connection')}>
      {app.auth.type === 'oauth' && <Note>{t('apps.details.signInWith', { name: app.publisher })}</Note>}
      {app.auth.type === 'none' && <Note>{t('apps.details.noAccount')}</Note>}
      {app.auth.type === 'key' && (
        <Note>
          {app.auth.label}. {t('apps.details.keyKept')}{' '}
          <ExternalLink href={app.auth.helpUrl}>{t('apps.details.getKey')}</ExternalLink>
        </Note>
      )}
      {entry.vaultOff && <p className="m-0 text-[13.5px] text-warning">{t('apps.details.vaultOff')}</p>}
      {consent && entry.health !== 'connected' && (
        <Note>
          {t('apps.details.consentPending')} <ExternalLink href={consent}>{t('apps.details.openConsent')}</ExternalLink>
        </Note>
      )}
      <Note>{t('apps.details.remoteOnly')}</Note>
      <CopyField value={app.url} label={t('connectorsSpace.page.endpoint')} code />
    </Panel>
  );
}

/** How a server that is not an official connector is reached, as the daemon answers it. */
function ServerConnection({ entry, detail }: { entry: ConnectorEntry; detail: ServerDetail | null }): ReactElement | null {
  if (entry.view) return null;
  const transport = detail?.transport;
  return (
    <Panel title={t('apps.details.connection')}>
      {(entry.origin === 'claude_ai' || entry.origin === 'claude_cli') && (
        <Note>{t(entry.origin === 'claude_ai' ? 'mcpPage.external.claudeAi.hint' : 'mcpPage.external.claudeCli.hint')}</Note>
      )}
      {entry.origin === 'google' && (
        <Note>
          {t('connectorsSpace.page.google')}{' '}
          <Link href={GOOGLE_CONNECTOR_ROUTE} className="text-primary hover:underline focus-visible:underline">{t('connectorsSpace.repair.google')}</Link>
        </Note>
      )}
      {transport?.type === 'plugin' && (
        <>
          <Note>{t('mcpPage.editor.pluginRoute', { plugin: transport.plugin_id, path: transport.path })}</Note>
          {/* No link to a plugin that is gone: its page would say it is unknown. */}
          {entry.item.providedBy?.href && (
            <Link href={entry.item.providedBy.href} className="self-start text-[13.5px] text-primary hover:underline focus-visible:underline">
              {t('connectorsSpace.repair.plugin')}
            </Link>
          )}
        </>
      )}
      {transport?.type === 'stdio' && (
        <>
          <CopyField value={displayCommand(transport.command, transport.args)} label={t('mcpPage.editor.command')} code />
          {Object.keys(transport.env ?? {}).length > 0 && (
            <Note>{t('connectorsSpace.page.env', { names: Object.keys(transport.env ?? {}).join(', ') })}</Note>
          )}
        </>
      )}
      {transport?.type === 'http' && (
        <>
          <CopyField value={displayUrl(transport.url)} label={t('mcpPage.editor.url')} code />
          {Object.keys(transport.headers ?? {}).length > 0 && (
            <Note>{t('connectorsSpace.page.headers', { names: Object.keys(transport.headers ?? {}).join(', ') })}</Note>
          )}
        </>
      )}
    </Panel>
  );
}

function Overview({ entry, detail }: { entry: ConnectorEntry; detail: ServerDetail | null }): ReactElement {
  const app = entry.view ? appCardApp(entry.view, getLocale()) : null;
  return (
    <div className="flex flex-col gap-3">
      {entry.shadows && <p className="m-0 rounded-xl bg-warning/10 px-4 py-3 text-[13.5px] text-warning">{t('connectorsSpace.page.shadows', { name: entry.shadows })}</p>}
      {app && app.examples.length > 0 && (
        <Panel title={t('apps.details.examples')}>
          <ul className="m-0 flex list-none flex-col items-start gap-2 p-0 text-[13.5px]">
            {app.examples.map((example) => <li key={example} className="rounded-2xl rounded-bl-[5px] bg-muted px-3.5 py-2">{example}</li>)}
          </ul>
        </Panel>
      )}
      {app && (
        <Panel title={t('apps.details.info')}>
          <Note>{app.description}</Note>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <ExternalLink href={app.links.website}>{t('apps.details.website')}</ExternalLink>
            <ExternalLink href={app.links.privacy}>{t('apps.details.privacy')}</ExternalLink>
            <ExternalLink href={app.links.terms}>{t('apps.details.terms')}</ExternalLink>
          </div>
        </Panel>
      )}
      <CatalogueConnection entry={entry} />
      <ServerConnection entry={entry} detail={detail} />
    </div>
  );
}

/** Who can use it, each change written at once: the server's scope, or an agent's own config. */
function Agents({ entry, agents, onChanged }: {
  entry: ConnectorEntry;
  agents: AgentRef[] | null | 'failed';
  onChanged: () => Promise<void>;
}): ReactElement {
  const rights = useScopeRights();
  const [busy, setBusy] = useState(false);
  const id = entry.item.id;
  if (entry.origin === 'claude_ai' || entry.origin === 'claude_cli') {
    return <Panel><Note>{t('connectorsSpace.page.agentsClaude')}</Note></Panel>;
  }
  if (entry.health === 'available') return <Panel><Note>{t('connectorsSpace.page.agentsFirst')}</Note></Panel>;
  if (agents === null) return <Loading />;
  if (agents === 'failed' || !holdersKnown(agents)) return <Panel><Note>{t('connectorsSpace.page.agentsUnknown')}</Note></Panel>;
  const all = entry.server?.scope === 'all';
  const write = async (change: () => Promise<string[]>): Promise<void> => {
    setBusy(true);
    try {
      const refused = await change();
      if (refused.length > 0) toast.error(t('connectorsSpace.agents.failed', { error: refused.join(' · ').slice(0, 200) }));
    } catch (err) {
      toast.error(t('connectorsSpace.agents.failed', { error: (err as Error).message.slice(0, 200) }));
    } finally {
      await onChanged();
      setBusy(false);
    }
  };
  return (
    <Panel>
      {!rights.some && <Note>{t('connectorsSpace.page.agentsReadOnly')}</Note>}
      <ConnectorAccess
        agents={assignable(agents)}
        mode={all ? 'all' : 'some'}
        offersAll={rights.all && entry.origin !== 'google'}
        listsInAll
        disabled={!rights.some || busy}
        onMode={(mode) => void write(async () => { await setServerScope(id, mode === 'all' ? 'all' : 'agents'); return []; })}
        checked={(agent) => (all ? !agent.excluded_mcp_servers?.includes(id) : holds(agent, id))}
        onCheck={(names, on) => void write(() => (all ? excludeServer(id, names, !on) : assignServer(id, names, new Set(on ? names : []))))}
      />
      <Note>{t('connectorsSpace.page.agentsNextStart')}</Note>
    </Panel>
  );
}

/** Only what is known: the names Timon read when an agent last started with the server. */
function Tools({ detail, reading }: { detail: ServerDetail | null; reading: boolean }): ReactElement {
  if (reading) return <Loading />;
  const tools = detail?.tools_cache ?? [];
  if (tools.length === 0) return <Panel><Note>{t('mcpPage.toolsEmpty')}</Note></Panel>;
  return (
    <Panel>
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {tools.map((tool) => <li key={tool} className="max-w-full break-all rounded-lg bg-muted px-2.5 py-1 text-[12.5px]">{tool}</li>)}
      </ul>
    </Panel>
  );
}

function Gestures({ entry }: { entry: ConnectorEntry }): ReactElement {
  const actions = useConnectorActions();
  const { id, name } = entry.item;
  const { view, origin, health } = entry;
  if (health === 'available') {
    if (!actions.canManage || !view) return <ConnectorState entry={entry} />;
    return (
      <Button disabled={entry.vaultOff} onClick={() => void actions.connect(view)}>
        {t('apps.action.connect')}
      </Button>
    );
  }
  const repair = repairFor(entry);
  const repaired = repair !== null && (actions.canManage || repair === 'secrets' || repair === 'google' || repair === 'plugin');
  const editable = actions.canManage && entry.server !== null && (isEditable(entry) || origin === 'google');
  const removable = actions.canManage && entry.server !== null && (origin === 'manual' || origin === 'google' || origin === 'plugin');
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {repaired ? <RepairAction entry={entry} size="default" /> : <ConnectorState entry={entry} />}
      {editable && <Button variant="secondary" onClick={() => actions.edit(id)}>{t('connectorsSpace.edit')}</Button>}
      {actions.canManage && view?.state.connected && (
        <Button variant="secondary" onClick={() => void actions.disconnect(view)}>{t('apps.action.disconnect')}</Button>
      )}
      {removable && !view && <Button variant="secondary" onClick={() => void actions.remove(id, name)}>{t('confirmDialog.delete')}</Button>}
    </span>
  );
}

function facts(entry: ConnectorEntry): { label: string; value: string }[] {
  const app = entry.view ? appCardApp(entry.view, getLocale()) : null;
  const seen = entry.server?.last_seen_at;
  return [
    { label: t('pluginsArea.items.type'), value: t('pluginsArea.items.connector') },
    { label: t('pluginsArea.items.origin'), value: originLabel(entry.origin, entry.server) },
    ...(app ? [
      { label: t('apps.details.developer'), value: app.publisher },
      { label: t('apps.details.category'), value: t(connectorDomainKey(app.category)) },
    ] : []),
    { label: t('pluginsArea.items.identifier'), value: entry.item.id },
    ...(seen ? [{ label: t('connectorsSpace.page.lastSeen'), value: formatDateTime(seen) }] : []),
  ];
}

export function ConnectorItemScreen(): ReactElement {
  const location = connectorsLocation(usePathname());
  const id = location.view === 'item' ? location.id : '';
  const source = useAreaSources().connectors;
  const { back } = useAreaNav();
  const { outcome } = useConnectorActions();
  const [tab, setTab] = useState<Tab>('overview');
  const [detail, setDetail] = useState<ServerDetail | null>(null);
  const [reading, setReading] = useState(false);
  const [agents, setAgents] = useState<AgentRef[] | null | 'failed'>(null);
  const entry = source.items.find((candidate) => candidate.item.id === id);
  const declared = entry?.server != null;
  const tools = entry?.server?.tools_count ?? 0;
  const seen = entry?.server?.last_seen_at;

  // The server's transport and tool names are not in the list: read here, and
  // again when the list says the server has moved.
  useEffect(() => {
    if (!declared) {
      setDetail(null);
      return;
    }
    let live = true;
    setReading(true);
    fetchServer(id)
      .then((read) => { if (live) setDetail(read); })
      .catch(() => { if (live) setDetail(null); })
      .finally(() => { if (live) setReading(false); });
    return () => { live = false; };
  }, [id, declared, tools, seen]);

  const readAgents = async (): Promise<void> => {
    try {
      setAgents(await fetchAgents());
    } catch {
      setAgents('failed');
    }
    // The list's "who uses it" follows.
    window.dispatchEvent(new Event(CONNECTORS_CHANGED));
  };

  useEffect(() => {
    let live = true;
    fetchAgents()
      .then((read) => { if (live) setAgents(read); })
      .catch(() => { if (live) setAgents('failed'); });
    return () => { live = false; };
  }, [id, declared]);

  if (!entry) {
    const loading = source.status === 'idle' || source.status === 'loading';
    return (
      <Screen testId="connectors-item" reading>
        <SourceNotice space="connectors" standing={source} />
        {loading && <Loading />}
        {source.status === 'ready' && <PluginEmptyState title={t('pluginsArea.items.noConnector')} />}
      </Screen>
    );
  }

  const holders = entry.holders;
  return (
    <Screen testId="connectors-item" reading>
      {outcome && (outcome.id === null || outcome.id === id) && (
        <div className="mb-4">
          <OutcomeBanner outcome={outcome} name={entry.item.name} />
        </div>
      )}
      <ItemPage
        value={{
          item: entry.item,
          cover: <PluginCover source={connectorCover(entry)} />,
          tile: <ItemTile value={connectorTile(entry, 'lg')} />,
          back: { label: t('pluginsArea.types.mcp'), run: back },
          action: <Gestures entry={entry} />,
          tabs: [
            { id: 'overview', label: t('connectorsSpace.page.overview'), count: null },
            { id: 'agents', label: t('connectorsSpace.page.agents'), count: holders ? holders.length : null },
            { id: 'tools', label: t('connectorsSpace.page.tools'), count: tools > 0 ? tools : null },
          ],
          tab,
          selectTab: (next) => setTab(next as Tab),
          body: tab === 'agents' ? <Agents entry={entry} agents={agents} onChanged={readAgents} />
            : tab === 'tools' ? <Tools detail={detail} reading={reading && !detail} />
            : <Overview entry={entry} detail={detail} />,
          aside: (
            <>
              {holders !== null && (
                <section className="rounded-2xl bg-card px-4 py-3.5">
                  <h2 className="m-0 text-[13px] font-semibold">{t('connectorsSpace.page.usedBy')}</h2>
                  <div className="mt-2">
                    {holders.length > 0 || entry.server?.scope === 'all'
                      ? <Holders agents={holders} all={entry.server?.scope === 'all'} many={(count) => t('connectorsSpace.agents.count', { count })} />
                      : <p className="m-0 text-[13px] text-muted-foreground">{t('connectorsSpace.page.usedByNobody')}</p>}
                  </div>
                </section>
              )}
              <ItemDetails facts={facts(entry)} />
            </>
          ),
        }}
      />
    </Screen>
  );
}
