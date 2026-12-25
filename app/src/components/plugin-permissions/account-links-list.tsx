'use client';

/**
 * The account links as lists of rows: a person's own, in Settings › Security
 * ("Linked plugins"), and one plugin's for every account, in
 * that plugin's rights. Each row opens the core's dialog for the link; ending
 * a link is the row's one action.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ShieldQuestion, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { ProviderSection } from '@/components/provider-page/provider-section';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { useMe } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import type { PluginPublic } from '@/lib/plugin-gallery';
import {
  accountLinkActionLabel, accountLinkStatusText, accountLinkTone, answerAccountLink, isLiveAccountLink, type AccountLink,
} from '@/lib/plugin-account-links';
import { useAccountLinks, type AccountLinksState } from '@/lib/use-account-links';
import { cn } from '@/lib/utils';
import { AccountLinkDialog, type AccountLinkDialogTarget } from './account-link-dialog';

type PluginIdentity = Pick<PluginPublic, 'id' | 'label'>;

/** Plugin names for the rows; the id stands in while they load, or for a plugin since removed. */
function usePluginLabels(enabled: boolean): ReadonlyMap<string, string> {
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void fetch('/api/ui/plugins', { cache: 'no-store', signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { plugins?: PluginIdentity[] } | null) => {
        if (abort.signal.aborted || !Array.isArray(body?.plugins)) return;
        setLabels(new Map(body.plugins.flatMap(({ id, label }) => (label ? [[id, label] as const] : []))));
      })
      .catch(() => { /* the ids stay */ });
    return () => abort.abort();
  }, [enabled]);
  return labels;
}

/** Account names, for a superadmin reading every account's links. */
function useAccountNames(enabled: boolean): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void fetch('/api/ui/users/directory', { cache: 'no-store', signal: abort.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { users?: { id: string; name?: string | null }[] } | null) => {
        if (abort.signal.aborted || !Array.isArray(body?.users)) return;
        setNames(new Map(body.users.map(({ id, name }) => [id, name?.trim() || id] as const)));
      })
      .catch(() => { /* the ids stay */ });
    return () => abort.abort();
  }, [enabled]);
  return names;
}

function LinkRow({
  link, title, holder, saving, onOpen, onRevoke,
}: {
  link: AccountLink;
  title: string;
  /** The holder is the reader: a request waiting is theirs to answer. */
  holder: boolean;
  saving: boolean;
  onOpen: (button: HTMLButtonElement) => void;
  onRevoke: (button: HTMLButtonElement) => void;
}): ReactElement {
  const live = isLiveAccountLink(link);
  const answer = holder && link.status === 'pending';
  return (
    <li className="flex min-w-0 items-center gap-1 rounded-lg" data-account-link-row={link.id} data-status={link.status}>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={(event) => onOpen(event.currentTarget)}
        className="min-w-0 flex-1 rounded-lg px-3 py-2 text-left transition-colors hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          {/* The name keeps its room; the subject gives way first. */}
          <span className="max-w-full shrink-0 truncate text-[13px] font-medium" dir="auto">{title}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground" dir="auto"><bdi>{link.subject}</bdi></span>
        </span>
        <TonePill tone={accountLinkTone(link)} className="mt-0.5 flex">{accountLinkStatusText(link)}</TonePill>
        <span className={cn('mt-0.5 block truncate text-xs', live ? 'text-muted-foreground' : 'text-muted-foreground/70')}>
          {link.actions.map(accountLinkActionLabel).join(' · ')}
        </span>
      </button>
      {answer ? (
        <Button
          type="button" size="icon" variant="ghost" className="mr-1 size-8 shrink-0 text-amber-600 hover:text-foreground dark:text-amber-300"
          aria-haspopup="dialog"
          disabled={saving}
          aria-label={t('accountLinks.reviewOf', { name: title })}
          title={t('accountLinks.review')}
          onClick={(event) => onOpen(event.currentTarget)}
        >
          <ShieldQuestion aria-hidden className="size-4" />
        </Button>
      ) : live ? (
        <Button
          type="button" size="icon" variant="ghost" className="mr-1 size-8 shrink-0 text-muted-foreground hover:text-foreground"
          disabled={saving}
          aria-label={t(link.status === 'pending' ? 'accountLinks.withdrawOf' : 'accountLinks.revokeOf', { name: title })}
          title={t(link.status === 'pending' ? 'accountLinks.withdrawRequest' : 'accountLinks.revoke')}
          onClick={(event) => onRevoke(event.currentTarget)}
        >
          <Unlink aria-hidden className="size-4" />
        </Button>
      ) : null}
    </li>
  );
}

/** Rows of links, with the dialog they open and the revocation they offer. */
function LinkRows({
  links, titleOf, holderOf, onError, onChanged, empty,
}: {
  links: readonly AccountLink[];
  titleOf: (link: AccountLink) => string;
  /** The holder's name, shown in the dialog when the reader is not them. */
  holderOf?: (link: AccountLink) => string | undefined;
  onError: (message: string | null) => void;
  onChanged: () => void;
  empty: string;
}): ReactElement {
  const me = useMe();
  const myId = me?.user?.id ?? null;
  const [saving, setSaving] = useState<string | null>(null);
  const [target, setTarget] = useState<AccountLinkDialogTarget | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLUListElement>(null);

  async function revoke(link: AccountLink, button: HTMLButtonElement): Promise<void> {
    setSaving(link.id);
    onError(null);
    try {
      await answerAccountLink(link.id, 'revoke');
      if (document.activeElement === button) list.current?.focus();
    } catch (error) {
      onError(error instanceof Error ? error.message : t('accountLinks.errors.answer'));
    } finally {
      setSaving(null);
      onChanged();
    }
  }

  if (!links.length) return <p className="m-0 px-3 py-2.5 text-[13px] text-muted-foreground">{empty}</p>;
  return (
    <>
      <ul ref={list} tabIndex={-1} className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 outline-none" aria-busy={saving !== null}>
        {links.map((link) => {
          const title = titleOf(link);
          const holder = link.userId === myId;
          return (
            <LinkRow
              key={link.id}
              link={link}
              title={title}
              holder={holder}
              saving={saving !== null}
              onOpen={(button) => {
                trigger.current = button;
                setTarget({ link, holder: holder ? undefined : holderOf?.(link) });
              }}
              onRevoke={(button) => void revoke(link, button)}
            />
          );
        })}
      </ul>
      <AccountLinkDialog
        target={target}
        onClose={() => setTarget(null)}
        onChanged={onChanged}
        restoreFocus={() => (trigger.current?.isConnected ? trigger.current : list.current)?.focus()}
      />
    </>
  );
}

/** Account settings: the plugins acting for the signed-in person. */
export function AccountLinksSettings(): ReactElement {
  const { links, error, reload } = useAccountLinks();
  const labels = usePluginLabels(true);
  const [answerError, setAnswerError] = useState<string | null>(null);
  return (
    // A tab of Settings › Security: the dialog's tab panel brings the padding and the scroll.
    <div className="flex flex-col gap-4" data-account-links-settings>
      <ProviderSection title={t('accountLinks.settings.title')} className="max-w-3xl">
        {links === null && !error
          ? <p role="status" className="m-0 px-3 py-2.5 text-[13px] text-muted-foreground">{t('accountLinks.dialog.loading')}</p>
          : (
            <LinkRows
              links={links ?? []}
              titleOf={(link) => labels.get(link.pluginId) ?? link.pluginId}
              onError={setAnswerError}
              onChanged={reload}
              empty={t('accountLinks.settings.empty')}
            />
          )}
      </ProviderSection>
      {(error ?? answerError) && <p role="alert" className="m-0 max-w-3xl text-sm text-destructive">{error ?? answerError}</p>}
    </div>
  );
}

/**
 * The plugin's rights: how many accounts it acts for, and the list behind it.
 * The section reads the links (`useAccountLinks({ all: true, pluginId })`):
 * it shows itself for them even when the plugin holds no other right.
 */
export function PluginAccountLinksRight({ plugin, state }: {
  plugin: PluginIdentity;
  state: AccountLinksState;
}): ReactElement | null {
  const { links, error, reload } = state;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!links?.length && !error) return null;
  const live = (links ?? []).filter(isLiveAccountLink);
  const count = (status: AccountLink['status']) => live.filter((link) => link.status === status).length;
  const parts = ([
    ['active', 'accountLinks.rights.active'], ['pending', 'accountLinks.rights.pending'], ['suspended', 'accountLinks.rights.suspended'],
  ] as const).flatMap(([status, key]) => (count(status) ? [t(key, { count: count(status) })] : []));
  const summary = parts.length ? parts.join(' · ') : t('accountLinks.rights.none');
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2" data-account-links-right>
      <div className="min-w-0">
        <p className="m-0 break-words text-sm font-medium">{t('accountLinks.rights.title')}</p>
        <p className="m-0 mt-0.5 break-words text-xs text-muted-foreground">{error ?? summary}</p>
      </div>
      {links && links.length > 0 && (
        <Button
          ref={button} type="button" size="sm" variant="outline" className="shrink-0" aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          {t('accountLinks.rights.show')}
        </Button>
      )}
      <PluginAccountLinksDialog
        open={open}
        plugin={plugin}
        links={links ?? []}
        onClose={() => setOpen(false)}
        onChanged={reload}
        restoreFocus={() => button.current?.focus()}
      />
    </li>
  );
}

function PluginAccountLinksDialog({
  open, plugin, links, onClose, onChanged, restoreFocus,
}: {
  open: boolean;
  plugin: PluginIdentity;
  links: readonly AccountLink[];
  onClose: () => void;
  onChanged: () => void;
  restoreFocus: () => void;
}): ReactElement {
  const names = useAccountNames(open);
  const [error, setError] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const live = links.filter(isLiveAccountLink);
  const nameOf = (link: AccountLink) => names.get(link.userId) ?? link.userId;

  async function revokeAll(): Promise<void> {
    setRevokingAll(true);
    setError(null);
    const failures: string[] = [];
    for (const link of live) {
      await answerAccountLink(link.id, 'revoke').catch((failure: unknown) => {
        failures.push(failure instanceof Error ? failure.message : t('accountLinks.errors.answer'));
      });
    }
    setRevokingAll(false);
    if (failures.length) setError(failures[0] ?? null);
    onChanged();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !revokingAll) onClose(); }}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] gap-4 overflow-y-auto rounded-lg sm:max-w-lg"
        hideClose
        data-plugin-account-links
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle>{t('accountLinks.rights.dialogTitle', { plugin: plugin.label ?? plugin.id })}</DialogTitle>
          <DialogDescription>{t('accountLinks.rights.dialogDescription')}</DialogDescription>
        </DialogHeader>
        {/* min-w-0: a grid child, else the truncated lines widen the dialog past its edge. */}
        <div className="min-w-0 rounded-xl bg-panel p-1">
          <LinkRows
            links={links}
            titleOf={nameOf}
            holderOf={nameOf}
            onError={setError}
            onChanged={onChanged}
            empty={t('accountLinks.rights.none')}
          />
        </div>
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <DialogFooter className="flex-row flex-wrap justify-end gap-2 sm:space-x-0" aria-busy={revokingAll}>
          <Button type="button" variant="ghost" disabled={revokingAll} onClick={onClose}>{t('accountLinks.dialog.close')}</Button>
          {live.length > 0 && (
            <Button type="button" variant="outline" disabled={revokingAll} onClick={() => void revokeAll()}>
              {t(revokingAll ? 'accountLinks.revoking' : 'accountLinks.rights.revokeAll')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
