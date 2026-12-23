'use client';

/**
 * "Timon in your other tools", at the head of the MCP tab: the ONE address an
 * outside AI app (Claude, ChatGPT, Cursor, another agent) is given to drive
 * Timon with its tools. Nothing else to copy: the app finds Timon's sign-in on
 * its own (OAuth, `orchestrator/src/remote-mcp/oauth-routes.ts`) and the person
 * approves it there. Below the address, the apps already approved, each
 * revocable from its "…" menu.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Copy, Laptop } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ProviderSection, ProviderSettingMenu, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { MakeReachable } from '@/components/settings/devices-settings';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { useMcpTab } from '@/lib/mcp-tab-context';
import { BRAND } from '@/lib/brand';
import { copyToClipboard } from '@/lib/clipboard';
import { t } from '@/lib/i18n';
import { formatRelativeTime } from '@/lib/intl';
import {
  fetchConnectedApps, fetchRemoteAccess, revokeConnectedApp, type ConnectedApp, type RemoteAccessAddress,
} from '@/lib/mcp-remote-access';

export const REMOTE_ACCESS_DOCS_URL = `https://docs.${BRAND.domain}/usage/connect-ai-tools`;

// Named after how each app adds a server, so no provider name is spelled in code: the tab labels come from the locales.
const HOW_TO_TABS = ['customConnector', 'developerMode', 'other'] as const;

async function copy(text: string): Promise<void> {
  if (await copyToClipboard(text)) toast.success(t('remoteAccess.copied'));
  else toast.error(t('remoteAccess.copyFailed'));
}

function AddressMenu({ address }: { address: RemoteAccessAddress }): ReactElement {
  return (
    <ProviderSettingMenu label={t('remoteAccess.more')}>
      <DropdownMenuItem onSelect={() => void copy(address.localUrl)}>
        <Laptop aria-hidden />
        {t('remoteAccess.copyLocal')}
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <a href={REMOTE_ACCESS_DOCS_URL} target="_blank" rel="noopener noreferrer">
          <BookOpen aria-hidden />
          {t('remoteAccess.guide')}
        </a>
      </DropdownMenuItem>
    </ProviderSettingMenu>
  );
}

function statusLine(address: RemoteAccessAddress): string {
  return address.source === 'tailnet' ? t('remoteAccess.status.tailnet') : t('remoteAccess.status.public');
}

function Reachable({ address, url }: { address: RemoteAccessAddress; url: string }): ReactElement {
  return (
    <div className="rounded-xl bg-panel px-4 py-4">
      <div className="flex min-w-0 items-center gap-2">
        <input
          readOnly
          value={url}
          aria-label={t('remoteAccess.addressLabel')}
          onFocus={(event) => event.currentTarget.select()}
          // code-font: an address to copy
          className="h-11 min-w-0 flex-1 truncate rounded-lg bg-field-page px-3 font-mono text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring [@media_(pointer:coarse)]:text-[16px]"
        />
        <Button type="button" className="h-11 gap-1.5 px-4" onClick={() => void copy(url)}>
          <Copy aria-hidden className="size-4" />
          {t('remoteAccess.copy')}
        </Button>
        <AddressMenu address={address} />
      </div>
      <p className="m-0 mt-2 text-xs text-muted-foreground">{statusLine(address)}</p>
    </div>
  );
}

function NotReachable({ address, onPublished }: { address: RemoteAccessAddress; onPublished: () => void }): ReactElement {
  const [publishing, setPublishing] = useState(false);
  return (
    <div className="rounded-xl bg-panel p-1">
      <ProviderSettingRow
        title={t('remoteAccess.notReachable.title')}
        status={t('remoteAccess.notReachable.status')}
        action={address.canPublish && !publishing ? (
          <Button type="button" size="sm" onClick={() => setPublishing(true)}>{t('remoteAccess.notReachable.publish')}</Button>
        ) : undefined}
        menu={<>
          <DropdownMenuItem onSelect={() => void copy(address.localUrl)}>
            <Laptop aria-hidden />
            {t('remoteAccess.copyLocal')}
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={REMOTE_ACCESS_DOCS_URL} target="_blank" rel="noopener noreferrer">
              <BookOpen aria-hidden />
              {t('remoteAccess.guide')}
            </a>
          </DropdownMenuItem>
        </>}
        menuLabel={t('remoteAccess.more')}
      >
        {publishing ? <MakeReachable onAddress={onPublished} /> : null}
      </ProviderSettingRow>
    </div>
  );
}

function HowTo(): ReactElement {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="mt-2">
      <Button type="button" variant="ghost" size="sm" className="-ml-2 h-7 gap-1 text-[12.5px] text-muted-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Chevron aria-hidden className="size-3.5" />
        {t('remoteAccess.howTo.toggle')}
      </Button>
      {open ? (
        <Tabs defaultValue={HOW_TO_TABS[0]} className="mt-1">
          <TabsList>
            {HOW_TO_TABS.map((tab) => <TabsTrigger key={tab} value={tab}>{t(`remoteAccess.howTo.tabs.${tab}`)}</TabsTrigger>)}
          </TabsList>
          {HOW_TO_TABS.map((tab) => (
            <TabsContent key={tab} value={tab} className="mt-2">
              <p className="m-0 max-w-[760px] text-[13px] text-muted-foreground">{t(`remoteAccess.howTo.steps.${tab}`)}</p>
            </TabsContent>
          ))}
        </Tabs>
      ) : null}
    </div>
  );
}

function appStatus(app: ConnectedApp): string {
  const when = formatRelativeTime(app.lastUsedAt ?? app.createdAt);
  const used = app.lastUsedAt === null ? t('remoteAccess.apps.approved', { when }) : t('remoteAccess.apps.lastUsed', { when });
  return app.redirectHost ? `${app.redirectHost} · ${used}` : used;
}

function ConnectedApps({ apps, onRevoke }: { apps: ConnectedApp[]; onRevoke: (app: ConnectedApp) => void }): ReactElement | null {
  if (apps.length === 0) return null;
  return (
    <ProviderSection title={t('remoteAccess.apps.title')} className="mt-5">
      {apps.map((app) => (
        <ProviderSettingRow
          key={app.id}
          title={<span className="truncate">{app.clientName}</span>}
          status={<span className="block truncate">{appStatus(app)}</span>}
          menuLabel={t('remoteAccess.apps.menu', { name: app.clientName })}
          menu={(
            <DropdownMenuItem variant="destructive" onSelect={() => onRevoke(app)}>
              {t('remoteAccess.apps.revoke')}
            </DropdownMenuItem>
          )}
        />
      ))}
    </ProviderSection>
  );
}

export function RemoteAccessSection(): ReactElement | null {
  const tab = useMcpTab();
  const [address, setAddress] = useState<RemoteAccessAddress | null | undefined>(undefined);
  const [apps, setApps] = useState<ConnectedApp[]>([]);

  const load = useCallback(async () => {
    const [next, list] = await Promise.all([fetchRemoteAccess(), fetchConnectedApps()]);
    setAddress(next);
    if (list) setApps(list);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const revoke = useCallback(async (app: ConnectedApp) => {
    const ok = await confirmAction({
      title: t('remoteAccess.apps.confirmTitle', { name: app.clientName }),
      description: t('remoteAccess.apps.confirmDetail'),
      confirmLabel: t('remoteAccess.apps.revoke'),
      destructive: true,
    });
    if (!ok) return;
    if (await revokeConnectedApp(app.id)) {
      setApps((rows) => rows.filter((row) => row.id !== app.id));
      toast.success(t('remoteAccess.apps.revoked', { name: app.clientName }));
    } else {
      toast.error(t('remoteAccess.apps.revokeFailed'));
    }
  }, []);

  // Not loaded, or the daemon too old to answer: nothing rather than a broken card.
  // A view of one category, or of what is connected, is about connectors only.
  if (!address || tab?.category || tab?.connectedOnly) return null;
  return (
    <section aria-labelledby="mcp-remote-access" className="mb-8">
      <h2
        id="mcp-remote-access"
        data-toc={t('remoteAccess.title')}
        className="m-0 mb-3 text-[18px] font-semibold -tracking-[0.01em]"
      >
        {t('remoteAccess.title')}
      </h2>
      {address.url
        ? <Reachable address={address} url={address.url} />
        : <NotReachable address={address} onPublished={() => void load()} />}
      <HowTo />
      <ConnectedApps apps={apps} onRevoke={(app) => void revoke(app)} />
    </section>
  );
}
