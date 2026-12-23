'use client';

/**
 * "Timon in your other tools", in the Connectors space: the ONE address an
 * outside AI app (Claude, ChatGPT, Cursor, another agent) is given to drive
 * Timon with its tools. Nothing else to copy: the app finds Timon's sign-in on
 * its own (OAuth, `orchestrator/src/remote-mcp/oauth-routes.ts`) and the person
 * approves it there. Below the address, the apps already approved, each
 * revocable.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Laptop, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CopyField } from '@/components/plugins-area/connectors/copy-field';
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

/** The two secondary ways: the address of this machine only, and the guide. */
function Ways({ address }: { address: RemoteAccessAddress }): ReactElement {
  const link = 'h-7 gap-1.5 px-2 text-[12.5px] text-muted-foreground';
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button type="button" variant="ghost" size="sm" className={link} onClick={() => void copy(address.localUrl)}>
        <Laptop aria-hidden className="size-3.5" />
        {t('remoteAccess.copyLocal')}
      </Button>
      <Button asChild variant="ghost" size="sm" className={link}>
        <a href={REMOTE_ACCESS_DOCS_URL} target="_blank" rel="noopener noreferrer">
          <BookOpen aria-hidden className="size-3.5" />
          {t('remoteAccess.guide')}
        </a>
      </Button>
    </div>
  );
}

function statusLine(address: RemoteAccessAddress): string {
  return address.source === 'tailnet' ? t('remoteAccess.status.tailnet') : t('remoteAccess.status.public');
}

function NotReachable({ address, onPublished }: { address: RemoteAccessAddress; onPublished: () => void }): ReactElement {
  const [publishing, setPublishing] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="m-0 text-[13.5px] font-medium">{t('remoteAccess.notReachable.title')}</p>
          <p className="m-0 mt-0.5 text-[12.5px] text-muted-foreground">{t('remoteAccess.notReachable.status')}</p>
        </div>
        {address.canPublish && !publishing && (
          <Button type="button" size="sm" onClick={() => setPublishing(true)}>{t('remoteAccess.notReachable.publish')}</Button>
        )}
      </div>
      {publishing && <MakeReachable onAddress={onPublished} />}
    </div>
  );
}

function HowTo(): ReactElement {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12.5px] text-muted-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Chevron aria-hidden className="size-3.5" />
        {t('remoteAccess.howTo.toggle')}
      </Button>
      {open ? (
        <Tabs defaultValue={HOW_TO_TABS[0]} className="mt-1">
          <TabsList className="h-auto max-w-full flex-wrap">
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
    <section aria-label={t('remoteAccess.apps.title')}>
      <h3 className="m-0 mb-1 text-[13px] font-medium text-muted-foreground">{t('remoteAccess.apps.title')}</h3>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {apps.map((app) => (
          <li key={app.id} className="flex min-w-0 items-center gap-3 rounded-xl py-1.5">
            <div className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{app.clientName}</span>
              <span className="block truncate text-[12.5px] text-muted-foreground">{appStatus(app)}</span>
            </div>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8 shrink-0"
              title={t('remoteAccess.apps.revoke')}
              aria-label={t('remoteAccess.apps.revokeNamed', { name: app.clientName })}
              onClick={() => onRevoke(app)}
            >
              <Trash2 aria-hidden className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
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
  if (!address || tab?.category || tab?.connectedOnly || tab?.query) return null;
  return (
    <section aria-labelledby="mcp-remote-access" className="mb-8">
      <h2
        id="mcp-remote-access"
        data-toc={t('remoteAccess.title')}
        className="m-0 mb-3 text-[18px] font-semibold -tracking-[0.01em]"
      >
        {t('remoteAccess.title')}
      </h2>
      <div className="flex flex-col gap-3 rounded-[20px] bg-card p-4">
        {address.url
          ? (
            <div>
              <CopyField value={address.url} label={t('remoteAccess.addressLabel')} code />
              <p className="m-0 mt-1.5 text-[12.5px] text-muted-foreground">{statusLine(address)}</p>
            </div>
          )
          : <NotReachable address={address} onPublished={() => void load()} />}
        <div className="-ml-2 flex flex-wrap items-center justify-between gap-2">
          <HowTo />
          <Ways address={address} />
        </div>
        <ConnectedApps apps={apps} onRevoke={(app) => void revoke(app)} />
      </div>
    </section>
  );
}
