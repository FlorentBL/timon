'use client';

/**
 * The app's answer to the agent import's "Teams already installed"
 * (`PICK_TEAM_EVENT`): a plugin cannot list the other plugins, so the app
 * lists the enabled team packs and opens the assistant for the chosen one.
 * Mounted on the Agents page, where that entry lives.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { TeamAvatars } from '@/components/team-avatars';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { installedHref } from '@/lib/plugins-routes';
import {
  PICK_TEAM_EVENT, enabledTeamPacks, openTeamAssistant, usePackInstallations, useTeamAgents, type TeamPack,
} from '@/lib/team-packs';

export function TeamPackPicker(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [packs, setPacks] = useState<TeamPack[] | null>(null);

  useEffect(() => {
    const onPick = (event: Event): void => {
      event.preventDefault();
      setPacks(null);
      setOpen(true);
      void fetch('/api/ui/plugins', { cache: 'no-store' })
        .then(async (r) => (r.ok ? ((await r.json()) as { plugins?: PluginPublic[] }).plugins ?? [] : []))
        .catch(() => [] as PluginPublic[])
        .then((list) => setPacks(enabledTeamPacks(list)));
    };
    window.addEventListener(PICK_TEAM_EVENT, onPick);
    return () => window.removeEventListener(PICK_TEAM_EVENT, onPick);
  }, []);

  const installations = usePackInstallations(open);
  const pick = (pack: TeamPack): void => {
    setOpen(false);
    openTeamAssistant(pack.id, pack.label);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('pluginsPage.team.pickTitle')}</DialogTitle>
          <DialogDescription>{t('pluginsPage.team.pickDescription')}</DialogDescription>
        </DialogHeader>
        {packs === null && <p className="m-0 text-sm text-muted-foreground">{t('common.loading')}</p>}
        {packs?.length === 0 && (
          <p className="m-0 text-sm text-muted-foreground">
            {t('pluginsPage.team.pickEmpty')}{' '}
            <Link href={installedHref({ t: 'team' })} onClick={() => setOpen(false)} className="font-medium text-primary hover:underline">
              {t('pluginsPage.team.pickBrowse')}
            </Link>
          </p>
        )}
        {packs && packs.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {packs.map((pack) => (
              <PackRow
                key={pack.id}
                pack={pack}
                installed={(installations ?? []).filter((i) => i.id === pack.id).length}
                onPick={() => pick(pack)}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PackRow({ pack, installed, onPick }: { pack: TeamPack; installed: number; onPick: () => void }): React.ReactElement {
  const agents = useTeamAgents(pack.id, true);
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        className="flex w-full items-center gap-3 rounded-md bg-muted/40 px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <TeamAvatars names={agents.map((a) => a.displayName)} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{pack.label}</span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {t('pluginsPage.team.pickLine', { count: agents.length, installed })}
          </span>
        </span>
      </button>
    </li>
  );
}
