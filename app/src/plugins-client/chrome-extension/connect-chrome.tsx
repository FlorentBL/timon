'use client';

/**
 * Connect Chrome: the one screen. Every browser profile on this computer with where its Timon extension stands, one action
 * per profile (never an extension id to type), and the single switch that lets the agents browse on their own in all of them.
 * The extension pairs itself as soon as it shows up in the profile; this screen only watches the list.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  actionOf, addToProfile, CHROME_EXTENSION_MODULE, getAutonomy, getProfiles, needsConnectCard, setAutonomy, setEverywhere,
  type Autonomy, type Everywhere, type ProfilesView, type SetupProfile,
} from '@/lib/chrome-extension/pairing';
import { t } from '@/lib/i18n';
import { openSettingsFromAnywhere } from '@/lib/settings-navigation';
import { PairRequests } from './all-profiles';
import { ConnectBrowserBlock } from './connect-browser';

const FAST_MS = 2_000;
const SLOW_MS = 8_000;

/** Reads the list now and again soon: fast while a profile waits for its extension, slowly otherwise. */
function useProfiles(): { view: ProfilesView | null; failed: boolean; refresh: () => Promise<void> } {
  const [view, setView] = useState<ProfilesView | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    const next = await getProfiles();
    setFailed(next === null);
    if (next) setView(next);
  }, []);
  const waiting = view?.profiles.some((p) => p.adding) ?? false;
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, waiting ? FAST_MS : SLOW_MS);
    return () => clearInterval(timer);
  }, [refresh, waiting]);
  return { view, failed, refresh };
}

function ProfileRow({ profile, onAdd }: { profile: SetupProfile; onAdd: (id: string) => void }): ReactElement {
  const action = actionOf(profile);
  const who = profile.email ? `${profile.name} · ${profile.email}` : profile.name;
  return (
    <li className="flex flex-col gap-2 rounded-md bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-between" data-testid="chrome-profile" data-state={profile.state} data-profile={profile.id}>
      <div className="min-w-0 space-y-0.5">
        <p className="truncate text-[13px] font-medium">
          {profile.remote ? t('chromeExtension.connect.remote.label', { name: who, origin: profile.remote }) : t('chromeExtension.connect.browserProfile', { name: who, browser: profile.browser })}
        </p>
        <p className="text-[12px] text-muted-foreground" role="status">
          {t(profile.removed ? 'chromeExtension.connect.state.removed' : `chromeExtension.connect.state.${profile.state}`)}
          {profile.state === 'connected' && profile.autonomy !== null && ` · ${t(profile.autonomy ? 'chromeExtension.connect.autonomy.on' : 'chromeExtension.connect.autonomy.off')}`}
        </p>
        {profile.remote && <p className="max-w-[65ch] text-[11px] leading-snug text-muted-foreground" data-testid="chrome-remote-note">{t('chromeExtension.connect.remote.note')}</p>}
        {action === 'waiting' && <p className="text-[11px] text-muted-foreground">{t('chromeExtension.connect.waitingHint')}</p>}
        {action === 'retry' && <p className="text-[11px] text-destructive">{t('chromeExtension.connect.failedHint')}</p>}
      </div>
      {action && (
        <Button type="button" size="sm" variant={action === 'waiting' ? 'outline' : 'default'} className="h-7 text-[12px]" disabled={action === 'waiting'} onClick={() => onAdd(profile.id)}>
          {t(`chromeExtension.connect.action.${action}`)}
        </Button>
      )}
    </li>
  );
}

/**
 * The main button: offer the extension to every profile of the browsers on this computer, through the browsers' own entry.
 * Chrome then asks, once in each profile, to enable it, and the rows below turn to "Connected" as that happens. It waits, off,
 * for the publication on the Chrome Web Store: without a store id there is nothing for the browsers to install.
 */
function EverywhereBox({ everywhere, pending, onChange }: { everywhere: Everywhere; pending: number; onChange: () => Promise<void> }): ReactElement {
  const [busy, setBusy] = useState(false);
  const run = async (on: boolean) => {
    setBusy(true);
    const result = await setEverywhere(on);
    setBusy(false);
    if (!result) toast.error(t('chromeExtension.connect.everywhere.error'));
    await onChange();
  };
  return (
    <section className="space-y-2 rounded-md bg-muted/30 px-4 py-3" aria-label={t('chromeExtension.connect.everywhere.title')} data-testid="chrome-everywhere" data-available={everywhere.available} data-placed={everywhere.placed}>
      <h3 className="text-[13px] font-medium">{t('chromeExtension.connect.everywhere.title')}</h3>
      <p className="max-w-[65ch] text-[12px] leading-snug text-muted-foreground">{t('chromeExtension.connect.everywhere.intro')}</p>
      {!everywhere.available && <p className="text-[12px] text-muted-foreground" role="status">{t('chromeExtension.connect.everywhere.unavailable')}</p>}
      {everywhere.available && everywhere.placed && (
        <p className="max-w-[65ch] text-[12px] leading-snug" role="status">
          {t('chromeExtension.connect.everywhere.placed')}{pending > 0 && ` ${t('chromeExtension.connect.everywhere.waiting', { count: String(pending) })}`}
        </p>
      )}
      <span className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={everywhere.available && !everywhere.placed ? 'default' : 'outline'}
          className="h-7 text-[12px] disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!everywhere.available || busy || everywhere.placed}
          aria-disabled={!everywhere.available || busy || everywhere.placed}
          onClick={() => void run(true)}
        >
          {t('chromeExtension.connect.everywhere.add')}
        </Button>
        {everywhere.placed && (
          <Button type="button" size="sm" variant="outline" className="h-7 text-[12px]" disabled={busy} onClick={() => void run(false)}>
            {t('chromeExtension.connect.everywhere.remove')}
          </Button>
        )}
      </span>
      {everywhere.placed && <p className="max-w-[65ch] text-[11px] leading-snug text-muted-foreground">{t('chromeExtension.connect.everywhere.removeHint')}</p>}
    </section>
  );
}

function AutonomySwitch({ profiles }: { profiles: SetupProfile[] }): ReactElement {
  const [state, setState] = useState<Autonomy | null>(null);
  const [asking, setAsking] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void getAutonomy().then(setState); }, []);

  const apply = async (enabled: boolean, consent: boolean) => {
    setBusy(true);
    const result = await setAutonomy(enabled, consent);
    setBusy(false);
    if (result.ok) { setState(result.state); setAsking(false); setAgreed(false); return; }
    toast.error(t('chromeExtension.connect.autonomy.error'));
  };

  const connected = profiles.filter((p) => p.state === 'connected');
  const applied = connected.filter((p) => p.autonomy === true).length;
  const on = state?.enabled === true;

  return (
    <section className="space-y-3 rounded-md bg-muted/30 px-4 py-3" aria-label={t('chromeExtension.connect.autonomy.title')}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-[13px] font-medium">{t('chromeExtension.connect.autonomy.title')}</h3>
          <p className="text-[12px] text-muted-foreground">{t('chromeExtension.connect.autonomy.intro')}</p>
        </div>
        <Switch
          aria-label={t('chromeExtension.connect.autonomy.title')}
          checked={on || asking}
          disabled={busy || state === null}
          onCheckedChange={(next) => {
            if (!next) { if (asking) setAsking(false); else void apply(false, false); return; }
            // Already agreed once: switching on again is just the person's click. First time: the explicit agreement.
            if (state?.consented_at) void apply(true, false); else setAsking(true);
          }}
        />
      </div>
      {on && connected.length > 0 && (
        <p className="text-[12px] text-muted-foreground" role="status">{t('chromeExtension.connect.autonomy.applied', { count: String(applied), total: String(connected.length) })}</p>
      )}
      {asking && (
        <div className="space-y-2 rounded-md bg-background px-3 py-3" role="group" aria-label={t('chromeExtension.connect.autonomy.consentTitle')}>
          <h4 className="text-[13px] font-medium">{t('chromeExtension.connect.autonomy.consentTitle')}</h4>
          <p className="max-w-[65ch] text-[12px] leading-snug">{t('chromeExtension.connect.autonomy.consentBody')}</p>
          <p className="max-w-[65ch] text-[12px] leading-snug text-muted-foreground">{t('chromeExtension.connect.autonomy.guardrails')}</p>
          <label className="flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
            <span>{t('chromeExtension.connect.autonomy.agree')}</span>
          </label>
          <span className="flex gap-2">
            <Button type="button" size="sm" className="h-7 text-[12px]" disabled={!agreed || busy} onClick={() => void apply(true, true)}>{t('chromeExtension.connect.autonomy.confirm')}</Button>
            <Button type="button" size="sm" variant="outline" className="h-7 text-[12px]" onClick={() => { setAsking(false); setAgreed(false); }}>{t('chromeExtension.connect.autonomy.cancel')}</Button>
          </span>
        </div>
      )}
    </section>
  );
}

/** Settings › Chrome: what a person needs, and nothing else. */
export function ConnectChromePanel(): ReactElement {
  const { view, failed, refresh } = useProfiles();
  const addOne = async (id: string) => {
    if (!(await addToProfile(id))) toast.error(t('chromeExtension.connect.loadError'));
    await refresh();
  };
  return (
    <div className="space-y-4">
      <p className="max-w-[65ch] text-[13px] leading-snug text-muted-foreground">{t('chromeExtension.connect.intro')}</p>
      <ConnectBrowserBlock profiles={view?.profiles ?? []} />
      {view && <EverywhereBox everywhere={view.everywhere} pending={view.profiles.filter((p) => p.state !== 'connected' && p.state !== 'paired').length} onChange={refresh} />}
      {failed && <p role="alert" className="text-[12px] text-destructive">{t('chromeExtension.connect.loadError')}</p>}
      {view && view.profiles.length === 0 && <p className="text-[12px] text-muted-foreground">{t('chromeExtension.connect.none')}</p>}
      {view && view.profiles.length > 0 && (
        <ul className="space-y-2">{view.profiles.map((p) => <ProfileRow key={p.id} profile={p} onAdd={(id) => void addOne(id)} />)}</ul>
      )}
      {view && (
        <p className="max-w-[65ch] text-[12px] leading-snug text-muted-foreground">
          <span className="font-medium">{t(view.install.store ? 'chromeExtension.connect.store.title' : 'chromeExtension.connect.provisional.title')}. </span>
          {t(view.install.store ? 'chromeExtension.connect.store.body' : 'chromeExtension.connect.provisional.body')}
        </p>
      )}
      <AutonomySwitch profiles={view?.profiles ?? []} />
    </div>
  );
}

/**
 * The home's "Connect Chrome" card: shown while no profile is connected, gone once one is. A profile that asks to connect (the
 * extension installed on its own) is approved right here, so a first-time person is never sent hunting for a settings page.
 */
export function ConnectChromeCard(): ReactElement | null {
  const { view } = useProfiles();
  const settled = useRef(false);
  if (view && !needsConnectCard(view.profiles)) settled.current = true;
  if (!view || settled.current) return null;
  return (
    <div className="flex h-full flex-col justify-center gap-3 p-4" data-testid="connect-chrome-card">
      <h3 className="text-[14px] font-medium">{t('chromeExtension.connect.card.title')}</h3>
      <p className="text-[12.5px] leading-snug text-muted-foreground">{t('chromeExtension.connect.card.body')}</p>
      <PairRequests />
      <Button type="button" size="sm" className="h-8 w-fit text-[12.5px]" onClick={() => openSettingsFromAnywhere({ category: 'plugins', tab: CHROME_EXTENSION_MODULE })}>
        {t('chromeExtension.connect.card.action')}
      </Button>
    </div>
  );
}
