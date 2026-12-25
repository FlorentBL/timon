'use client';

/**
 * The gestures of the Connectors space, shared by its screens and by the
 * catalogue's section (`mcp.featured`): connect, sign in, disconnect, remove,
 * the form of a server, and what the publisher's consent page answered.
 */
import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import type { AppCardValue } from '@/components/app-card/app-card-context';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { agentLabel } from '@/lib/agent-display-name-rule';
import { getLocale, t } from '@/lib/i18n';
import { missingPermissionText } from '@/lib/permission-refusal';
import { CONNECTORS_CONNECTED, connectorHref, connectorsLocation } from '@/lib/plugins-routes';
import { useReturnFocus } from '@/lib/return-focus';
import { appCardApp, appStatus, type AppView } from '@/plugins-client/mcp-apps/connectors-section';
import { useAreaSources } from '../sources';
import { useMayManageConnectors } from './access';
import { ConnectorActionsContext, type ConnectorActions, type OAuthOutcome } from './actions-context';
import { AddDialog } from './add-dialog';
import { Holders } from './agent-picker';
import { deleteServer, disconnectApp, startSignIn } from './api';
import { ConnectDialog, type ConnectRequest } from './connect-dialog';
import { EditDialog } from './edit-dialog';
import { CONNECTORS_CHANGED, type ConnectorEntry } from './source';

/** The read of the list's own states while a consent runs in another tab. */
const POLL_MS = 10_000;

/** What the confirmation of a removal says: who loses the server's tools. */
export function losingSentence(entry: Pick<ConnectorEntry, 'holders' | 'server'> | undefined): string {
  if (entry?.server?.scope === 'all') return t('connectorsSpace.remove.all');
  const holders = entry?.holders ?? null;
  if (holders === null) return t('connectorsSpace.remove.unknown');
  if (holders.length === 0) return t('connectorsSpace.remove.nobody');
  return t('connectorsSpace.remove.losers', { agents: holders.map(agentLabel).join(', ') });
}

function changed(): void {
  window.dispatchEvent(new Event(CONNECTORS_CHANGED));
}

/**
 * One provider for the whole space (its layout): a consent link and a gesture
 * under way survive the change from a list to a connector's page.
 */
export function ConnectorActionsProvider({ children }: { children: ReactNode }): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  // `?new=1` opens the form of a new server, `?edit=<id>` of this one.
  const openNew = params.get('new') === '1';
  const openId = params.get('edit');
  const result = params.get('oauth');
  const { items } = useAreaSources().connectors;
  const canManage = useMayManageConnectors();
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [consent, setConsent] = useState<Readonly<Record<string, string>>>({});
  // Said on the page it was announced on, not on the ones visited after.
  const [announced, setAnnounced] = useState<{ outcome: OAuthOutcome; path: string } | null>(null);
  const [editor, setEditor] = useState<{ id: string | null } | null>(null);
  const [asked, setAsked] = useState<{ request: ConnectRequest; settle: (connected: boolean) => void } | null>(null);
  const [wanted, setWanted] = useState<{ id: string | null } | null>(null);
  const returnFocus = useReturnFocus();

  const entry = useCallback((id: string) => items.find((candidate) => candidate.item.id === id), [items]);

  const announce = useCallback((next: OAuthOutcome): void => {
    setAnnounced({ outcome: next, path: window.location.pathname });
    if (next.ok) toast.success(next.id ? t('mcpPage.authorizedServer', { id: next.id }) : t('mcpPage.authorized'));
    else toast.error(t('mcpPage.oauthFailed', { error: next.error || t('apiErrors.unknown') }));
  }, []);

  // The answer the daemon's callback puts in the address, read once then taken out of it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const answer = url.searchParams.get('oauth');
    if (answer !== 'success' && answer !== 'error') return;
    // The item's own page carries its id in the path, not in the query.
    const here = connectorsLocation(url.pathname);
    const next = {
      ok: answer === 'success',
      id: url.searchParams.get('id') ?? (here.view === 'item' ? here.id : null),
      error: url.searchParams.get('error')?.slice(0, 200) ?? null,
    };
    for (const name of ['oauth', 'id', 'error']) url.searchParams.delete(name);
    window.history.replaceState(null, '', url.toString());
    announce(next);
  }, [result, announce]);

  useEffect(() => {
    // The consent ends in another tab, or in the system browser on the desktop
    // app, where this broadcast never arrives: a light poll catches it.
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('timon-mcp-oauth');
      channel.onmessage = (event) => {
        const message = event.data as { ok?: boolean; mcpId?: string; error?: string };
        if (typeof message?.ok === 'boolean') {
          announce({ ok: message.ok, id: message.mcpId ?? null, error: message.error ? String(message.error).slice(0, 200) : null });
        }
        changed();
      };
    } catch { /* not supported: the poll and the return address cover it */ }
    const timer = setInterval(changed, POLL_MS);
    return () => { clearInterval(timer); channel?.close(); };
  }, [announce]);

  // `?new=1` and `?edit=<id>` are asked once: a reload must not open the form
  // again. The form waits for the account, which says whether it may.
  useEffect(() => {
    if (!openNew && !openId) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('new');
    url.searchParams.delete('edit');
    window.history.replaceState(null, '', url.toString());
    returnFocus.remember();
    setWanted({ id: openNew ? null : openId });
  }, [openNew, openId, returnFocus]);
  useEffect(() => {
    if (!wanted || !canManage) return;
    setEditor(wanted);
    setWanted(null);
  }, [wanted, canManage]);

  const working = (id: string, on: boolean): void => setBusy((current) => {
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const openConsent = (id: string, address: string): void => {
    setConsent((current) => ({ ...current, [id]: address }));
    // `noopener` makes `window.open` return null even when the tab opened, so
    // its result says nothing: the page keeps a link instead.
    window.open(address, '_blank', 'noopener,noreferrer');
  };

  // The window leads the connection from the question to the answer; the card
  // hears as soon as the server exists, or that nothing was made.
  const connect = async (view: AppView, key?: string): Promise<boolean> => {
    if (!canManage) {
      toast.error(missingPermissionText('mcp:manage'));
      return false;
    }
    const app = appCardApp(view, getLocale());
    returnFocus.remember();
    return new Promise<boolean>((settle) => {
      setAsked({ request: { slug: view.slug, app, first: !view.state.connected, key }, settle });
    });
  };

  const connected = (): void => {
    if (!asked) return;
    const { app, first } = asked.request;
    asked.settle(true);
    changed();
    // The connector's page says where it stands, and keeps the consent link.
    if (first && pathname !== connectorHref(app.mcpId)) router.push(connectorHref(app.mcpId));
  };

  const forget = (id: string): void => setConsent((current) => {
    const next = { ...current };
    delete next[id];
    return next;
  });

  const disconnect = async (view: AppView): Promise<boolean> => {
    const app = appCardApp(view, getLocale());
    const ok = await confirmAction({
      title: t('apps.confirm.disconnect', { name: app.name }),
      description: `${t('connectorsSpace.remove.disconnect')} ${losingSentence(entry(app.mcpId))}`,
      confirmLabel: t('apps.action.disconnect'),
      destructive: true,
    });
    if (!ok) return false;
    working(app.mcpId, true);
    try {
      await disconnectApp(view.slug);
      forget(app.mcpId);
      toast.success(t('apps.toast.disconnected', { name: app.name }));
      return true;
    } catch (err) {
      toast.error(t('apps.toast.disconnectFailed', { name: app.name, error: (err as Error).message.slice(0, 160) }));
      return false;
    } finally {
      working(app.mcpId, false);
      changed();
    }
  };

  const signIn = async (id: string, returnPath?: '/apps'): Promise<boolean> => {
    working(id, true);
    try {
      openConsent(id, await startSignIn(id, returnPath));
      toast.info(t('apps.toast.consentOpened', { name: entry(id)?.item.name ?? id }));
      return true;
    } catch (err) {
      toast.error(t('mcpPage.oauthStartFailed', { error: (err as Error).message.slice(0, 120) }));
      return false;
    } finally {
      working(id, false);
      changed();
    }
  };

  const remove = async (id: string, name: string): Promise<boolean> => {
    const ok = await confirmAction({
      title: t('confirmDialog.deleteMcp', { name }),
      description: losingSentence(entry(id)),
      confirmLabel: t('confirmDialog.delete'),
      destructive: true,
    });
    if (!ok) return false;
    try {
      await deleteServer(id);
      forget(id);
      toast.success(t('mcpPage.deleted', { id }));
      changed();
      if (pathname === connectorHref(id)) router.replace(CONNECTORS_CONNECTED);
      return true;
    } catch (err) {
      toast.error(t('mcpPage.deleteFailed', { error: (err as Error).message }));
      return false;
    }
  };

  const cardValue = (view: AppView, vaultOff = false): AppCardValue => {
    const app = appCardApp(view, getLocale());
    return {
      app,
      status: appStatus(view, busy.has(app.mcpId)),
      consentUrl: consent[app.mcpId] ?? null,
      vaultOff,
      connect: (key) => connect(view, key),
      disconnect: () => disconnect(view),
    };
  };

  const value: ConnectorActions = {
    canManage,
    outcome: announced && announced.path === pathname ? announced.outcome : null,
    entry,
    consentUrl: (id) => consent[id] ?? null,
    holders: (id) => {
      const found = entry(id);
      const all = found?.server?.scope === 'all';
      const agents = found?.holders ?? [];
      return all || agents.length
        ? <Holders agents={agents} all={all} many={(count) => t('connectorsSpace.agents.count', { count })} />
        : null;
    },
    cardValue,
    connect,
    disconnect,
    signIn,
    remove,
    edit: (id) => { returnFocus.remember(); setEditor({ id }); },
  };
  return (
    <ConnectorActionsContext value={value}>
      {children}
      {asked && (
        <ConnectDialog
          request={asked.request}
          entry={entry(asked.request.app.mcpId)}
          onConnected={connected}
          onConsent={openConsent}
          onClose={() => {
            // Already settled when the server was made: this says nothing was.
            asked.settle(false);
            setAsked(null);
            changed();
          }}
          onCloseAutoFocus={returnFocus.restore}
        />
      )}
      {editor && editor.id === null && (
        <AddDialog
          reserved={items.map((each) => each.item.id)}
          onClose={(id) => {
            setEditor(null);
            if (id === null) return;
            changed();
            router.push(connectorHref(id));
          }}
          onConsent={openConsent}
          onCloseAutoFocus={returnFocus.restore}
        />
      )}
      {editor && editor.id !== null && (
        <EditDialog
          id={editor.id}
          entry={entry(editor.id)}
          onClose={() => setEditor(null)}
          onCloseAutoFocus={returnFocus.restore}
          onSaved={() => { setEditor(null); changed(); }}
          onSignIn={(id) => { void signIn(id); }}
          onRemove={(id, name) => { void remove(id, name).then((gone) => { if (gone) setEditor(null); }); }}
        />
      )}
    </ConnectorActionsContext>
  );
}
