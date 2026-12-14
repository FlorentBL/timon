'use client';

/**
 * Which computer the agent controls: the one the daemon runs on (the default), or a computer that shares
 * its screen with this daemon (`GET /api/computer/hosts`, announced by the host itself). A computer is
 * "online" while it keeps announcing itself. The prerequisites card under the choice describes THAT
 * computer: this one's desktop, or what the chosen host last reported.
 */
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t } from '@/lib/i18n';
import { fetchComputerHosts, fetchComputerSetup, fetchThisMachine, type ComputerHost } from '@/lib/computer-use';
import { ComputerUseSetup, ComputerUseSetupView } from './computer-use-setup';

const THIS_COMPUTER = '__local__';
const POLL_MS = 10_000;

/** The host the agent is set to, or null when it controls this computer. */
export function targetHost(machine: string, hosts: readonly ComputerHost[]): ComputerHost | null {
  return machine ? hosts.find((host) => host.id === machine) ?? null : null;
}

export function ComputerUseTargetView({
  machine, hosts, onChange,
}: {
  machine: string;
  /** Null while the list is being read, or when it cannot be. */
  hosts: ComputerHost[] | null;
  onChange: (next: string) => void;
}): React.ReactElement {
  const list = hosts ?? [];
  const chosen = targetHost(machine, list);
  const unknown = machine !== '' && chosen === null;
  return (
    <div data-computer-use-target className="mt-2 rounded-lg bg-muted/30 px-3.5 py-3">
      <div className="text-[13px] font-medium">{t('computerTarget.title')}</div>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('computerTarget.hint')}</p>
      <div className="mt-2">
        <Select value={machine || THIS_COMPUTER} onValueChange={(next) => onChange(next === THIS_COMPUTER ? '' : next)}>
          <SelectTrigger className="max-w-[320px]" aria-label={t('computerTarget.title')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={THIS_COMPUTER}>{t('computerTarget.thisComputer')}</SelectItem>
            {list.map((host) => (
              <SelectItem key={host.id} value={host.id}>
                {host.name} · {t(host.online ? 'computerTarget.online' : 'computerTarget.offline')}
              </SelectItem>
            ))}
            {unknown && <SelectItem value={machine}>{t('computerTarget.unknown')}</SelectItem>}
          </SelectContent>
        </Select>
      </div>
      {hosts !== null && hosts.length === 0 && !unknown && (
        <p className="mt-1.5 text-[11.5px] text-muted-foreground" data-computer-target-empty>{t('computerTarget.none')}</p>
      )}
    </div>
  );
}

/**
 * Shown when this machine has no Timon screen: says why the choice above matters and how to get another computer,
 * and offers the first computer that already shares in one click.
 */
export function NoScreenNotice({ here, suggestion, onPick }: { here: string | null; suggestion: ComputerHost | null; onPick: (id: string) => void }): React.ReactElement {
  const name = here ?? t('computerTarget.thisMachine');
  return (
    <div data-computer-target-noscreen className="mt-2 rounded-lg bg-amber-500/10 px-3.5 py-3">
      <p className="text-[12px]">{t('computerTarget.noScreen', { here: name })}</p>
      {suggestion && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => onPick(suggestion.id)} data-computer-target-suggest>{t('computerTarget.control', { name: suggestion.name })}</Button>
          <span className="text-[11.5px] text-muted-foreground">{t('computerTarget.alreadySharing', { name: suggestion.name })}</span>
        </div>
      )}
    </div>
  );
}

/** What the card under the choice says about a chosen computer that is not connected. */
function Disconnected({ name }: { name: string | null }): React.ReactElement {
  return (
    <div data-computer-target-offline className="mt-2 rounded-lg bg-muted/30 px-3.5 py-3">
      <div className="text-[13px] font-medium">{name ? t('computerSetup.titleRemote', { name }) : t('computerTarget.unknown')}</div>
      <p className="mt-1 text-[12px] text-muted-foreground">
        {name ? t('computerTarget.offlineHint', { name }) : t('computerTarget.unknownHint')}
      </p>
    </div>
  );
}

/** The choice of computer and the prerequisites of the one chosen. */
export function ComputerUseTarget({
  machine, onChange, load = fetchComputerHosts, loadSetup = fetchComputerSetup, loadThisMachine = fetchThisMachine,
}: {
  machine: string;
  onChange: (next: string) => void;
  /** Injected by tests. */
  load?: typeof fetchComputerHosts;
  loadSetup?: typeof fetchComputerSetup;
  loadThisMachine?: typeof fetchThisMachine;
}): React.ReactElement {
  const [hosts, setHosts] = useState<ComputerHost[] | null>(null);
  // Null until this machine's desktop has answered once: a card is never shown on a guess.
  const [localReachable, setLocalReachable] = useState<boolean | null>(null);
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadThisMachine().then((name) => { if (!cancelled) setHere(name); });
    return () => { cancelled = true; };
  }, [loadThisMachine]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const next = document.visibilityState === 'hidden' ? null : await load();
      if (cancelled) return;
      if (next) setHosts(next);
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [load]);

  const host = targetHost(machine, hosts ?? []);
  return (
    <>
      <ComputerUseTargetView machine={machine} hosts={hosts} onChange={onChange} />
      {machine === '' && localReachable === false && hosts !== null && (
        <NoScreenNotice here={here} suggestion={hosts.find((candidate) => candidate.online) ?? null} onPick={onChange} />
      )}
      {machine === '' && <ComputerUseSetup load={loadSetup} onSetup={(setup) => setLocalReachable(setup.reachable)} />}
      {machine !== '' && host?.online && host.setup && (
        <ComputerUseSetupView setup={host.setup} busy={false} onAllow={() => undefined} onRestart={() => undefined} remoteName={host.name} />
      )}
      {machine !== '' && host?.online && host.stopped && (
        <p className="mt-2 text-[12px] text-amber-700 dark:text-amber-400" data-computer-target-stopped>{t('computerTarget.stopped', { name: host.name })}</p>
      )}
      {machine !== '' && !(host?.online && host.setup) && hosts !== null && <Disconnected name={host?.name ?? null} />}
    </>
  );
}
