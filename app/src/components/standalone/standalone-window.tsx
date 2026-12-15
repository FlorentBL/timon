'use client';

/**
 * The window of a standalone app, `/standalone/<id>` (docs/PLUGINS.md,
 * "Standalone apps"): the `app-frame` layout. One title bar, then the page of
 * the app's plugin and nothing else: no navigation, no rails, no cockpit. The
 * route sits outside `(main)`, so the product layout (`SlotRoot` and the
 * `root` slot) is never mounted here and stays untouched everywhere else.
 *
 * It never paints a blank window. While the app is read, it says so; when
 * Timon does not answer, a reconnection screen tries again by itself; a
 * session that ended signs in again in this window and comes back here; an
 * app whose plugin was turned off or uninstalled says so, with the way to
 * Timon. Once shown, the page stays mounted if Timon stops answering: the bar
 * says it reconnects, and nothing the person typed is lost.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { CircleOff, LogIn, PackageX, PlugZap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { useSlotEntry } from '@/lib/plugin-host/render';
import { pluginsSynced, subscribePluginSync } from '@/lib/plugin-host/loader';
import { sseOn } from '@/lib/sse-stream';
import { openInNewWindow } from '@/lib/open-window';
import { t } from '@/lib/i18n';
import { machineSessionStorage } from '@/lib/machines/machine-storage';
import {
  loadStandaloneApp, reconnectDelayMs, standaloneDocumentTitle, standaloneLoginHref,
  type StandaloneAppState, type StandaloneAppSummary, type StandalonePermission,
} from '@/lib/standalone-app';
import { StandaloneAppProvider, standaloneAppValue } from './standalone-app-context';
import { StandaloneTitleBar } from './standalone-title-bar';
import { StandaloneHomeScreen } from './standalone-home-screen';

/** The last name and logo seen for an app, so a window that cannot reach Timon still says whose window it is. */
const SEEN_KEY = 'timon:standalone-app:';

function rememberSeen(app: StandaloneAppSummary): void {
  try { machineSessionStorage()?.setItem(`${SEEN_KEY}${app.id}`, JSON.stringify({ name: app.name, logo: app.logo })); } catch { /* storage refused */ }
}

function seenApp(id: string): { name: string | null; logo: string | null } {
  try {
    const raw = JSON.parse(machineSessionStorage()?.getItem(`${SEEN_KEY}${id}`) ?? 'null') as { name?: unknown; logo?: unknown } | null;
    return {
      name: typeof raw?.name === 'string' ? raw.name : null,
      logo: typeof raw?.logo === 'string' && raw.logo.startsWith('data:image/') ? raw.logo : null,
    };
  } catch {
    return { name: null, logo: null };
  }
}

/** Timon's main window: one more desktop window, or this tab in a browser. */
async function openTimon(route: string): Promise<void> {
  if (await openInNewWindow(route)) return;
  window.location.assign(route);
}

function serverSynced(): boolean { return false; }

export function StandaloneWindow({ id, load = loadStandaloneApp }: {
  id: string;
  /** Injected by the tests; the daemon's read otherwise. */
  load?: (id: string) => Promise<StandaloneAppState>;
}): ReactElement {
  const [state, setState] = useState<StandaloneAppState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [seen, setSeen] = useState<{ name: string | null; logo: string | null }>({ name: null, logo: null });
  const current = useRef(state);
  current.current = state;

  const refresh = useCallback(async () => {
    const next = await load(id);
    // Counted once the read is back: the next try waits for it, never two at once.
    setAttempt((n) => (next.kind === 'unreachable' ? n + 1 : 0));
    // A page on screen stays mounted while Timon is away: the bar says it reconnects.
    if (next.kind === 'unreachable' && current.current.kind === 'ready') {
      setOffline(true);
      return;
    }
    setOffline(false);
    setState(next);
  }, [id, load]);

  useEffect(() => { setSeen(seenApp(id)); void refresh(); }, [id, refresh]);

  // Timon does not answer: try again, quickly at first, then every 15 s.
  useEffect(() => {
    if (state.kind !== 'unreachable' && !offline) return;
    const timer = setTimeout(() => { void refresh(); }, reconnectDelayMs(attempt - 1));
    return () => clearTimeout(timer);
  }, [state.kind, offline, attempt, refresh]);

  // Renamed, uninstalled, its plugin turned off or on, the stream lost: read again.
  useEffect(() => {
    const again = () => { void refresh(); };
    const offs = [sseOn('standalone_apps_changed', again), sseOn('plugins_changed', again), sseOn('error', again)];
    const onVisible = () => { if (document.visibilityState === 'visible') again(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { for (const off of offs) off(); document.removeEventListener('visibilitychange', onVisible); };
  }, [refresh]);

  // A session that ended signs in again here, then comes back to this window.
  useEffect(() => {
    if (state.kind === 'signed-out') window.location.replace(standaloneLoginHref(id, true));
  }, [state.kind, id]);

  const app = state.kind === 'ready' || state.kind === 'unavailable' ? state.app : null;
  useEffect(() => { if (app) rememberSeen(app); }, [app]);
  const name = app?.name ?? seen.name;
  const logo = app ? app.logo : seen.logo;

  useEffect(() => {
    if (name) document.title = standaloneDocumentTitle(name, state.kind === 'ready' ? title : null);
  }, [name, title, state.kind]);

  return (
    <div data-timon-layout="app-frame" className="flex h-dvh flex-col bg-background text-foreground">
      <StandaloneTitleBar name={name} logo={logo} title={state.kind === 'ready' ? title : null} reconnecting={offline} />
      {state.kind === 'ready' ? <StandaloneHomeScreen app={state.app} /> : null}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-auto">
        <StandaloneBody
          state={state}
          name={name}
          onRetry={() => { setState({ kind: 'loading' }); void refresh(); }}
          onTitle={setTitle}
        />
      </div>
    </div>
  );
}

function StandaloneBody({ state, name, onRetry, onTitle }: {
  state: StandaloneAppState;
  name: string | null;
  onRetry: () => void;
  onTitle: (title: string | null) => void;
}): ReactElement {
  switch (state.kind) {
    case 'loading':
      return <Waiting />;
    case 'unreachable':
      return (
        <StateScreen
          icon={<PlugZap className="size-5" aria-hidden />}
          title={t('standaloneApp.unreachable.title')}
          body={name ? t('standaloneApp.unreachable.bodyNamed', { name }) : t('standaloneApp.unreachable.body')}
          live
        >
          <Button type="button" size="sm" onClick={onRetry}>{t('standaloneApp.unreachable.retry')}</Button>
        </StateScreen>
      );
    case 'signed-out':
      return (
        <StateScreen icon={<LogIn className="size-5" aria-hidden />} title={t('standaloneApp.signedOut.title')} body={t('standaloneApp.signedOut.body')} />
      );
    case 'unknown':
      return (
        <StateScreen icon={<PackageX className="size-5" aria-hidden />} title={t('standaloneApp.unknown.title')} body={t('standaloneApp.unknown.body')}>
          <OpenTimonButton route="/" />
        </StateScreen>
      );
    case 'unavailable':
      return <Unavailable name={state.app.name} />;
    case 'ready':
      return <ReadyPage app={state.app} pagePath={state.pagePath} permissions={state.permissions} onTitle={onTitle} />;
  }
}

function ReadyPage({ app, pagePath, permissions, onTitle }: {
  app: StandaloneAppSummary;
  pagePath: string;
  permissions: readonly StandalonePermission[];
  onTitle: (title: string | null) => void;
}): ReactElement {
  const synced = useSyncExternalStore(subscribePluginSync, pluginsSynced, serverSynced);
  const exact = useSlotEntry('page', pagePath);
  const wildcard = useSlotEntry('page', `/${pagePath.split('/').filter(Boolean)[0] ?? ''}/*`);
  const value = useMemo(() => standaloneAppValue(app, permissions, onTitle), [app, permissions, onTitle]);
  // The title belongs to the page: another page, or none, starts from the name alone.
  useEffect(() => () => onTitle(null), [onTitle, pagePath]);
  const entry = exact ?? wildcard;
  // Only the app's own plugin paints its window, and gets its badge and notifications.
  if (entry && entry.pluginId === app.pluginId) {
    const Page = entry.Component;
    return (
      <StandaloneAppProvider value={value}>
        <PluginBoundary pluginId={entry.pluginId}><Page /></PluginBoundary>
      </StandaloneAppProvider>
    );
  }
  // The browser half of the plugin may still be on its way.
  if (!synced) return <Waiting />;
  return <Unavailable name={app.name} />;
}

function Waiting(): ReactElement {
  return (
    <main className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground" aria-busy="true">
      {t('standaloneApp.loading')}
    </main>
  );
}

function Unavailable({ name }: { name: string }): ReactElement {
  return (
    <StateScreen icon={<CircleOff className="size-5" aria-hidden />} title={t('standaloneApp.unavailable.title', { name })} body={t('standaloneApp.unavailable.body')}>
      <OpenTimonButton route="/plugins" />
    </StateScreen>
  );
}

function OpenTimonButton({ route }: { route: string }): ReactElement {
  return <Button type="button" size="sm" onClick={() => { void openTimon(route); }}>{t('standaloneApp.openTimon')}</Button>;
}

function StateScreen({ icon, title, body, live = false, children }: {
  icon: ReactNode;
  title: string;
  body: string;
  /** Says the screen changes by itself (the reconnection), for a screen reader. */
  live?: boolean;
  children?: ReactNode;
}): ReactElement {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="grid w-full max-w-sm justify-items-center gap-3 text-center" role={live ? 'status' : undefined}>
        <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">{icon}</div>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-sm leading-snug text-muted-foreground">{body}</p>
        {children && <div className="mt-1 flex flex-wrap justify-center gap-2">{children}</div>}
      </div>
    </main>
  );
}
