'use client';

/**
 * The core's own view of a plugin's link to act for an account: the request a
 * person answers, and the detail of a link in force, which they can end.
 *
 * Rendered from the link as the core describes it (`/api/plugins/-/account-links`),
 * never from anything the plugin serves. The plugin's sentence is a quote;
 * the actions are the core's words for its closed list. Only the holder sees
 * Allow and Refuse: an administrator who asked for someone else can withdraw
 * the request, never answer it.
 */
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { formatDateTime } from '@/lib/intl';
import type { PluginPublic } from '@/lib/plugin-gallery';
import {
  accountLinkActionLabel, accountLinkStatusText, accountLinkTone, answerAccountLink, fetchAccountLinks, isLiveAccountLink,
  type AccountLink, type AccountLinkAnswer,
} from '@/lib/plugin-account-links';

type PluginIdentity = Pick<PluginPublic, 'id' | 'label' | 'signed' | 'builtin' | 'source'>;

/** A request named by its card (the holder's own), or a link a list already holds. */
export type AccountLinkDialogTarget = { linkId: string } | { link: AccountLink; holder?: string };

async function loadPlugin(pluginId: string, signal: AbortSignal): Promise<PluginIdentity | null> {
  const response = await fetch('/api/ui/plugins', { cache: 'no-store', signal }).catch(() => null);
  if (!response?.ok) return null;
  const body: { plugins?: PluginIdentity[] } | null = await response.json().catch(() => null);
  return Array.isArray(body?.plugins) ? body.plugins.find(({ id }) => id === pluginId) ?? null : null;
}

type Loaded = { link: AccountLink; plugin: PluginIdentity | null; holder?: string };

async function load(target: AccountLinkDialogTarget, signal: AbortSignal): Promise<Loaded | null> {
  let link: AccountLink | undefined;
  if ('link' in target) link = target.link;
  else link = (await fetchAccountLinks({}, signal)).find(({ id }) => id === target.linkId);
  if (!link) return null;
  const plugin = await loadPlugin(link.pluginId, signal);
  return { link, plugin, holder: 'link' in target ? target.holder : undefined };
}

export function AccountLinkDialog({
  target, onClose, onChanged, restoreFocus,
}: {
  target: AccountLinkDialogTarget | null;
  onClose: () => void;
  onChanged?: (link: AccountLink | null) => void;
  restoreFocus?: () => void;
}): ReactElement {
  const busy = useRef(false);
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !busy.current) onClose(); }}>
      {target && <Review target={target} busy={busy} onClose={onClose} onChanged={onChanged} restoreFocus={restoreFocus} />}
    </Dialog>
  );
}

function Review({
  target, busy, onClose, onChanged, restoreFocus,
}: {
  target: AccountLinkDialogTarget;
  busy: { current: boolean };
  onClose: () => void;
  onChanged?: (link: AccountLink | null) => void;
  restoreFocus?: () => void;
}): ReactElement {
  const me = useMe();
  const myId = me?.user?.id ?? null;
  const superadmin = actingUser(me)?.is_superadmin === true;
  // A list already holds the link: shown at once, the plugin's name follows.
  const [data, setData] = useState<Loaded | null | undefined>(
    'link' in target ? { link: target.link, plugin: null, holder: target.holder } : undefined,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [saving, setSaving] = useState<AccountLinkAnswer | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    void load(target, abort.signal).then(
      (loaded) => { if (!abort.signal.aborted) setData(loaded); },
      (error: unknown) => {
        if (!abort.signal.aborted) setLoadError(error instanceof Error ? error.message : t('accountLinks.errors.load'));
      },
    );
    return () => abort.abort();
  }, [target]);

  const link = data?.link;
  const holder = link !== undefined && link.userId === myId;
  const answerable = link?.status === 'pending' && holder;
  // A card names a request: worded as one while it loads, not as a link in force.
  const request = link ? answerable : 'linkId' in target && data === undefined;
  const revocable = link !== undefined && isLiveAccountLink(link) && !request && (holder || superadmin);

  async function answer(choice: AccountLinkAnswer): Promise<void> {
    if (!link || busy.current) return;
    busy.current = true;
    setSaving(choice);
    setAnswerError(null);
    try {
      const next = await answerAccountLink(link.id, choice);
      onChanged?.(next);
      onClose();
    } catch (error) {
      setAnswerError(error instanceof Error ? error.message : t('accountLinks.errors.answer'));
    } finally {
      busy.current = false;
      setSaving(null);
    }
  }

  return (
    <DialogContent
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] gap-5 overflow-y-auto rounded-lg sm:max-w-md"
      hideClose
      data-account-link-dialog={request ? 'request' : 'detail'}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        cancel.current?.focus();
      }}
      onCloseAutoFocus={restoreFocus ? (event) => {
        event.preventDefault();
        restoreFocus();
      } : undefined}
    >
      <DialogHeader className="text-left">
        <DialogTitle>{t(request ? 'accountLinks.dialog.requestTitle' : 'accountLinks.dialog.detailTitle')}</DialogTitle>
        <DialogDescription>
          {t(request ? 'accountLinks.dialog.requestDescription' : 'accountLinks.dialog.detailDescription')}
        </DialogDescription>
      </DialogHeader>

      {data && <AccountLinkFacts {...data} showStatus={!request} />}
      {loadError && <p role="alert" className="m-0 text-sm text-destructive">{loadError}</p>}
      {data === undefined && !loadError && (
        <p role="status" className="m-0 text-sm text-muted-foreground">{t('accountLinks.dialog.loading')}</p>
      )}
      {data === null && <p role="status" className="m-0 text-sm text-muted-foreground">{t('accountLinks.dialog.unavailable')}</p>}
      {answerError && <p role="alert" className="m-0 text-sm text-destructive">{answerError}</p>}

      <DialogFooter className="flex-row flex-wrap justify-end gap-2 sm:space-x-0" aria-busy={saving !== null}>
        <Button ref={cancel} type="button" variant="ghost" disabled={saving !== null} onClick={onClose}>
          {t(request ? 'common.cancel' : 'accountLinks.dialog.close')}
        </Button>
        {answerable && <>
          <Button type="button" variant="outline" disabled={saving !== null} onClick={() => void answer('decline')}>
            {t(saving === 'decline' ? 'accountLinks.dialog.refusing' : 'accountLinks.dialog.refuse')}
          </Button>
          <Button type="button" disabled={saving !== null} onClick={() => void answer('accept')}>
            {t(saving === 'accept' ? 'accountLinks.dialog.allowing' : 'accountLinks.dialog.allow')}
          </Button>
        </>}
        {revocable && (
          <Button type="button" variant="outline" disabled={saving !== null} onClick={() => void answer('revoke')}>
            {t(saving === 'revoke' ? 'accountLinks.revoking'
              : link?.status === 'pending' ?'accountLinks.withdrawRequest' : 'accountLinks.revoke')}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      {children}
    </div>
  );
}

/** Everything the core knows of the link, in its own words. */
export function AccountLinkFacts({ link, plugin, holder, showStatus }: Loaded & { showStatus: boolean }): ReactElement {
  const signature = !plugin ? null
    : plugin.builtin || plugin.source === 'bundled' ? 'pluginsPage.builtin'
      : plugin.signed === true ? 'pluginPermissions.signed'
        : plugin.signed === false ? 'pluginPermissions.unsigned' : 'pluginPermissions.unknownSignature';
  const label = plugin?.label ?? link.pluginId;
  const until = (ms: number) => formatDateTime(ms, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <dl className="m-0 grid gap-3.5 rounded-lg bg-muted/50 p-4 text-sm" data-account-link={link.id}>
      <Fact label={t('pluginPermissions.plugin')}>
        <dd className="m-0 mt-0.5 break-words font-medium" dir="auto">{label}</dd>
        {label !== link.pluginId && <dd className="m-0 mt-0.5 break-all text-xs text-muted-foreground" dir="ltr">{link.pluginId}</dd>}
        {signature && <dd className="m-0 mt-0.5 text-xs text-muted-foreground">{t(signature)}</dd>}
      </Fact>
      {holder && (
        <Fact label={t('accountLinks.facts.account')}>
          <dd className="m-0 mt-0.5 break-words font-medium" dir="auto">{holder}</dd>
        </Fact>
      )}
      <Fact label={t('accountLinks.facts.subject')}>
        <dd className="m-0 mt-0.5 break-all" dir="auto"><bdi>{link.subject}</bdi></dd>
        {link.remote && (
          <dd className="m-0 mt-0.5 text-xs text-muted-foreground">
            {t('accountLinks.facts.remote', { machine: link.remote.machine })}
          </dd>
        )}
      </Fact>
      {showStatus && (
        <Fact label={t('accountLinks.facts.status')}>
          <dd className="m-0 mt-0.5">
            <TonePill tone={accountLinkTone(link)} className="flex">{accountLinkStatusText(link)}</TonePill>
          </dd>
        </Fact>
      )}
      <Fact label={t('accountLinks.facts.actions')}>
        <dd className="m-0 mt-0.5">
          <ul className="m-0 list-none space-y-0.5 p-0">
            {link.actions.map((action) => <li key={action} className="font-medium">{accountLinkActionLabel(action)}</li>)}
          </ul>
        </dd>
      </Fact>
      {link.agents && link.agents.length > 0 && (
        <Fact label={t('accountLinks.facts.agents')}>
          <dd className="m-0 mt-0.5">
            <ul className="m-0 list-none space-y-0.5 p-0">
              {link.agents.map((agent) => <li key={agent} className="break-all" dir="auto">{agent}</li>)}
            </ul>
          </dd>
        </Fact>
      )}
      <Fact label={t('accountLinks.facts.duration')}>
        <dd className="m-0 mt-0.5">
          {link.status === 'pending'
            ? t('accountLinks.facts.days', { days: link.days })
            : t('accountLinks.facts.daysUntil', { days: link.days, date: until(link.expiresAt) })}
        </dd>
      </Fact>
      <Fact label={t('accountLinks.facts.limits')}>
        <dd className="m-0 mt-0.5 tabular-nums">
          {t('accountLinks.facts.limitsValue', {
            spawns: link.limits.spawnsPerHour, sends: link.limits.sendsPerHour, running: link.limits.runningMissions,
          })}
        </dd>
      </Fact>
      {link.reason && (
        <Fact label={t('pluginPermissions.reason')}>
          <dd className="m-0 mt-0.5">
            <blockquote className="m-0 whitespace-pre-wrap break-words rounded-md bg-background/70 px-3 py-2 italic" dir="auto">
              {link.reason}
            </blockquote>
          </dd>
          <dd className="m-0 mt-1 text-xs text-muted-foreground">{t('pluginPermissions.reasonByPlugin')}</dd>
        </Fact>
      )}
    </dl>
  );
}

/** The button a notification card shows: opens the request, in place or in its host's dialog. */
export function AccountLinkReviewButton({
  linkId, onReview,
}: {
  linkId: string;
  onReview?: (linkId: string) => void;
}): ReactElement {
  const [target, setTarget] = useState<AccountLinkDialogTarget | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        type="button" size="sm" variant="outline" aria-haspopup="dialog"
        onClick={() => onReview ? onReview(linkId) : setTarget({ linkId })}
      >
        {t('accountLinks.review')}
      </Button>
      {!onReview && (
        <AccountLinkDialog
          target={target}
          onClose={() => setTarget(null)}
          restoreFocus={() => button.current?.focus()}
        />
      )}
    </>
  );
}
