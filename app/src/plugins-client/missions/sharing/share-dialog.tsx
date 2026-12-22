'use client';

/**
 * The product's occupant of `mission.share`: who a conversation is shared
 * with, and who it could be shared with, as two short cards of rows.
 *
 * One main action per row (share, or withdraw as a picto), one for the dialog
 * (Done). Every change answers with the daemon's own list of shares, so what
 * is drawn is what is stored.
 */

import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { initialsOf } from '@/components/user-avatar';
import { useMissionShare } from '@/components/chat/mission-share';
import {
  fetchShareCandidates, fetchShares, shareMission, unshareMission,
  type ShareAccount, type ShareGrant,
} from '@/lib/mission-sharing';
import { t } from '@/lib/i18n';

function Initials({ name }: { name: string }): ReactElement {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-background text-[11px] font-medium text-muted-foreground">
      {initialsOf({ name, email: '' })}
    </span>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="m-0 px-1 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{label}</h3>
      <ul className="m-0 flex list-none flex-col gap-0.5 rounded-xl bg-muted/50 p-1 dark:bg-surface-2">{children}</ul>
    </section>
  );
}

function Row({ name, note, action }: { name: string; note?: string; action: ReactNode }): ReactElement {
  return (
    <li className="flex min-h-11 items-center gap-3 rounded-lg px-2.5 py-1.5">
      <Initials name={name} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={name}>{name}</span>
      {note && <span className="shrink-0 text-[12px] text-muted-foreground">{note}</span>}
      {action}
    </li>
  );
}

function EmptyRow({ text }: { text: string }): ReactElement {
  return <li className="px-3 py-3 text-[12.5px] text-muted-foreground">{text}</li>;
}

export function MissionShareDialog(): ReactElement | null {
  const share = useMissionShare();
  const missionId = share?.missionId ?? null;
  const [grants, setGrants] = useState<ShareGrant[] | null>(null);
  const [candidates, setCandidates] = useState<ShareAccount[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!missionId) return;
    let live = true;
    void Promise.all([
      fetchShares(missionId, t('missionSharing.loadFailed')),
      fetchShareCandidates(missionId, t('missionSharing.loadFailed')),
    ]).then(([shares, offered]) => {
      if (!live) return;
      if (!shares.ok) setFailure(shares.message);
      else if (!offered.ok) setFailure(offered.message);
      else {
        setGrants(shares.value);
        setCandidates(offered.value);
      }
    });
    return () => { live = false; };
  }, [missionId]);

  if (!share) return null;

  async function change(account: ShareAccount, add: boolean): Promise<void> {
    if (!share || busy) return;
    setBusy(account.id);
    const fallback = t(add ? 'missionSharing.shareFailed' : 'missionSharing.unshareFailed');
    const outcome = add
      ? await shareMission(share.missionId, account.id, fallback)
      : await unshareMission(share.missionId, account.id, fallback);
    setBusy(null);
    if (!outcome.ok) {
      toast.error(outcome.message);
      return;
    }
    setGrants(outcome.value);
    // The account moves between the two cards: no second request needed.
    setCandidates((previous) => {
      const rest = (previous ?? []).filter((entry) => entry.id !== account.id);
      return add ? rest : [...rest, account].sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  const known = new Map((candidates ?? []).map((entry) => [entry.id, entry.name]));
  const loading = grants === null && failure === null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) share.close(); }}>
      <DialogContent
        hideClose
        data-mission-share-dialog=""
        // Above the context menu that opened it (z-80) and the other layers.
        overlayClassName="z-[100]"
        className="z-[100] max-w-md gap-5"
      >
        <div className="flex flex-col gap-1">
          <DialogTitle className="m-0 text-base font-semibold leading-snug">{t('missionSharing.dialog.title')}</DialogTitle>
          <DialogDescription className="m-0 line-clamp-2 break-words text-sm text-muted-foreground" title={share.title}>
            {share.title}
          </DialogDescription>
        </div>

        {failure ? (
          <p role="alert" className="m-0 rounded-xl bg-destructive/10 px-4 py-3 text-[13px] text-destructive">{failure}</p>
        ) : loading ? (
          <p role="status" className="m-0 px-1 text-[13px] text-muted-foreground">{t('missionSharing.loading')}</p>
        ) : (
          <>
            <Section label={t('missionSharing.dialog.sharedWith')}>
              {(grants ?? []).length === 0
                ? <EmptyRow text={t('missionSharing.dialog.nobody')} />
                : (grants ?? []).map((grant) => {
                  const name = grant.name ?? known.get(grant.user_id) ?? t('missionSharing.unknownAccount');
                  return (
                    <Row
                      key={grant.user_id}
                      name={name}
                      note={t('missionSharing.access.read')}
                      action={(
                        <button
                          type="button"
                          title={t('missionSharing.dialog.withdraw', { name })}
                          aria-label={t('missionSharing.dialog.withdraw', { name })}
                          disabled={busy !== null}
                          onClick={() => void change({ id: grant.user_id, name }, false)}
                          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                        >
                          <X aria-hidden className="size-3.5" />
                        </button>
                      )}
                    />
                  );
                })}
            </Section>
            <Section label={t('missionSharing.dialog.add')}>
              {(candidates ?? []).length === 0
                ? <EmptyRow text={t('missionSharing.dialog.noCandidates')} />
                : (candidates ?? []).map((account) => (
                  <Row
                    key={account.id}
                    name={account.name}
                    action={(
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 text-[12px]"
                        disabled={busy !== null}
                        onClick={() => void change(account, true)}
                      >
                        {t('missionSharing.dialog.share')}
                      </Button>
                    )}
                  />
                ))}
            </Section>
          </>
        )}

        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={share.close} data-share-done="">{t('missionSharing.dialog.done')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
