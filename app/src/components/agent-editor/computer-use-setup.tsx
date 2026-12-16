'use client';

/**
 * The setup card under the Computer use switch: one line per prerequisite the
 * desktop reports (✅/❌), the "Allow" button that triggers the macOS prompts,
 * and the exact steps where the system cannot be asked. It refreshes itself
 * while something is missing, so the person sees each line turn green as they
 * grant it, without leaving Timon.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import {
  COMPUTER_CHECK_KEYS, COMPUTER_UNREACHABLE, fetchComputerJournal, fetchComputerSetup, repairComputerPermissions, requestComputerPermissions, resetComputerPermission, restartComputerApp, runComputerCuaGesture,
  type ComputerCheck, type ComputerCuaGesture, type ComputerCheckKey, type ComputerEngine, type ComputerPermissionKind, type ComputerJournalEntry, type ComputerSetup,
} from '@/lib/computer-use';
import { formatTime } from '@/lib/intl';
import { ComputerUseCursor } from './computer-use-cursor';

const POLL_MS = 3_000;

/** The Settings path to follow when the direct link opens the wrong pane (not detectable, so always shown). */
const MAC_PATHS: Partial<Record<ComputerCheckKey, string>> = {
  accessibility: 'computerSetup.pathAccessibility',
  screen: 'computerSetup.pathScreen',
};

/** Whether anything still needs the person: drives the polling. */
export function setupIncomplete(setup: ComputerSetup): boolean {
  // The accessibility tree is optional (the agent falls back to screenshots): only a missing one is worth polling for, never an unsupported one.
  const { a11y, ...required } = setup.checks;
  if (setup.cua && !setup.cua.ready) return true;
  return !setup.reachable || setup.needsRestart || a11y === 'missing' || Object.values(required).some((state) => state !== 'ok');
}

function Line({ label, state, children }: { label: string; state: ComputerCheck; children?: React.ReactNode }): React.ReactElement {
  const ok = state === 'ok';
  return (
    <li data-computer-check-state={state} className="flex items-start gap-2 py-1">
      <div className="min-w-0 flex-1 leading-snug">
        <div className="text-[12.5px] font-medium">
          <span aria-hidden>{ok ? '✅' : '❌'}</span>
          <span className="sr-only">{t(ok ? 'computerSetup.stateOk' : 'computerSetup.stateMissing')}</span> {label}
        </div>
        {!ok && children}
      </div>
    </li>
  );
}

/**
 * The engine that drives the computer right now, so that the limits of the legacy one are known before a
 * task rather than met in the middle of it. The install itself stays on the Cua Driver line below.
 */
function EngineLine({ engine, cua }: { engine: ComputerEngine; cua: ComputerSetup['cua'] }): React.ReactElement {
  const onCua = engine === 'cua';
  const name = onCua
    ? (cua?.version ? t('computerSetup.engineCua', { version: cua.version }) : t('computerSetup.engineCuaNoVersion'))
    : t('computerSetup.engineLegacy');
  // Installed and recent enough, yet not driving: it did not answer, and the next action starts it again.
  const cuaDown = !onCua && !!cua?.installed && cua.versionOk;
  return (
    <div data-computer-engine={engine} className="mt-1.5 rounded-md bg-card px-2.5 py-1.5 dark:bg-background/70">
      <div className="text-[12.5px]">
        <span className="text-muted-foreground">{t('computerSetup.engine')}</span> <span className="font-medium">{name}</span>
      </div>
      {!onCua && <p className="text-[11.5px] text-muted-foreground">{t('computerSetup.engineLegacyHint')}</p>}
      {cuaDown && <p className="text-[11.5px] text-muted-foreground" data-computer-engine-down>{t('computerSetup.engineCuaDown')}</p>}
    </div>
  );
}

/** The Cua Driver block: install or update with the person's agreement, and its own macOS grants (named "Cua Driver"). */
function CuaLines({ cua, mac, linux, busy, onInstall, onUpdate, onGrant }: {
  cua: NonNullable<ComputerSetup['cua']>;
  mac: boolean;
  linux: boolean;
  busy: boolean;
  onInstall?: () => void;
  onUpdate?: () => void;
  onGrant?: () => void;
}): React.ReactElement {
  const needsGrant = mac && cua.installed && (cua.accessibility === false || cua.screenRecording === false);
  const problem = cua.problem;
  const searched = !cua.installed && problem?.code === 'absent' ? problem.searched : [];
  // Installed and recent, yet the engine is down: the install line is green, so the cause needs its own line.
  const engineDown = cua.installed && cua.versionOk && problem && problem.code !== 'absent' && problem.code !== 'version' ? problem : null;
  return (
    <ul data-computer-cua>
      <Line label={t('computerSetup.cuaInstalled')} state={cua.installed && cua.versionOk ? 'ok' : 'missing'}>
        <p className="text-[11.5px] text-muted-foreground">{t(cua.installed ? 'computerSetup.cuaTooOld' : 'computerSetup.cuaInstallHint')}</p>
        {onInstall && (
          <div className="mt-1"><Button size="sm" disabled={busy} onClick={cua.installed ? onUpdate : onInstall} data-computer-cua-install>{t(cua.installed ? 'computerSetup.cuaUpdate' : 'computerSetup.cuaInstall')}</Button></div>
        )}
        {searched.length > 0 && (
          <details data-computer-cua-searched className="mt-1 text-[11.5px] text-muted-foreground">
            <summary className="cursor-pointer">{t('computerSetup.cuaSearched')}</summary>
            <ul className="mt-1 space-y-0.5">
              {searched.map((path) => <li key={path} /* code-font: file path */ className="break-all font-mono">{path}</li>)}
            </ul>
            <p className="mt-1">{t('computerSetup.cuaSearchedEnv')}</p>
          </details>
        )}
      </Line>
      {engineDown && (
        <Line label={t('computerSetup.cuaEngine')} state="missing">
          <p data-computer-cua-problem={engineDown.code} className="text-[11.5px] text-muted-foreground">
            {engineDown.code === 'daemon_lost' || engineDown.code === 'timeout' ? t('computerSetup.cuaEngineDown') : t('computerSetup.cuaEngineRefused', { reason: engineDown.message })}
          </p>
        </Line>
      )}
      {cua.installed && cua.versionOk && cua.updateAvailable && (
        <li data-computer-cua-update className="py-1 text-[11.5px] text-muted-foreground">
          {t('computerSetup.cuaUpdateAvailable', { version: cua.latestVersion ?? '' })}
          {onUpdate && <> <Button size="sm" variant="outline" disabled={busy} onClick={onUpdate}>{t('computerSetup.cuaUpdate')}</Button></>}
        </li>
      )}
      {mac && cua.installed && cua.accessibility !== null && <Line label={t('computerSetup.cuaAccessibility')} state={cua.accessibility ? 'ok' : 'missing'} />}
      {mac && cua.installed && cua.screenRecording !== null && <Line label={t('computerSetup.cuaScreen')} state={cua.screenRecording ? 'ok' : 'missing'} />}
      {mac && cua.installed && cua.ownerOk === false && <Line label={t('computerSetup.cuaOwner')} state="missing"><p className="text-[11.5px] text-muted-foreground">{t('computerSetup.cuaOwnerHint')}</p></Line>}
      {needsGrant && (
        <li className="mt-1 flex flex-wrap items-center gap-2">
          {onGrant && <Button size="sm" disabled={busy} onClick={onGrant} data-computer-cua-grant>{t('computerSetup.cuaGrant')}</Button>}
          <span className="text-[11.5px] text-muted-foreground">{t('computerSetup.cuaGrantHint')}</span>
        </li>
      )}
      {linux && cua.installed && (
        <li data-computer-cua-uinput className="mt-1 text-[11.5px] text-muted-foreground">
          <p className="font-medium">{t('computerSetup.cuaUinputTitle')}</p>
          <p>{t('computerSetup.cuaUinputHint')}</p>
        </li>
      )}
    </ul>
  );
}

export function ComputerUseSetupView({
  setup, busy, onAllow, onRestart, onReset, onRepair, remoteName, onCuaInstall, onCuaUpdate, onCuaGrant,
}: {
  /** Cua Driver gestures. Each one runs only after the person clicked it; absent on a remote card. */
  onCuaInstall?: () => void;
  onCuaUpdate?: () => void;
  onCuaGrant?: () => void;
  setup: ComputerSetup;
  busy: boolean;
  onAllow: () => void;
  onRestart: () => void;
  /** Clears the stale macOS entry of the missing grant. Absent on a remote card: only the person at that computer can. */
  onReset?: (kind: ComputerPermissionKind) => void;
  /** Clears both macOS entries and asks again. Absent on a remote card, as the reset. */
  onRepair?: () => void;
  /** The setup is another computer's: its grants are given there, so no button acts on this one. */
  remoteName?: string;
}): React.ReactElement {
  const mac = setup.platform === 'darwin';
  // With Cua Driver the grants are Cua's, shown in its own block: the generic Timon lines would name the wrong app.
  const cua = setup.cua ?? null;
  const rows = COMPUTER_CHECK_KEYS.filter((key) => setup.checks[key] !== undefined && !(cua && (key === 'accessibility' || key === 'screen' || key === 'inputTool' || key === 'a11y')));
  const grantMissing = !remoteName && mac && !cua && (setup.checks.accessibility === 'missing' || setup.checks.screen === 'missing');
  const canRepair = grantMissing && !!onRepair;
  return (
    <div data-computer-use-setup className="mt-2 rounded-lg bg-muted/30 px-3.5 py-3">
      <div className="text-[13px] font-medium">{remoteName ? t('computerSetup.titleRemote', { name: remoteName }) : t('computerSetup.title')}</div>
      {remoteName && <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('computerSetup.remoteHint', { name: remoteName })}</p>}
      {setup.reachable && setup.engine && <EngineLine engine={setup.engine} cua={cua} />}
      <ul className="mt-1.5">
        {rows.map((key) => {
          const state = setup.checks[key]!;
          const path = mac ? MAC_PATHS[key] : undefined;
          const label = key === 'inputTool'
            ? t(!mac ? 'computerSetup.inputToolLinux' : 'computerSetup.inputToolMac')
            : t(`computerSetup.${key}`);
          return (
            <Line key={key} label={label} state={state}>
              {key === 'desktop' && <p className="text-[11.5px] text-muted-foreground">{t(setup.reachable ? 'computerSetup.desktopNoScreen' : remoteName ? 'computerSetup.desktopHintRemote' : 'computerSetup.desktopHint')}</p>}
              {path && <p className="text-[11.5px] text-muted-foreground">{t('computerSetup.pathLead')} {t(path)}</p>}
              {path && (key === 'accessibility' || key === 'screen') && (
                // Seen by the agent's side too: the hint explains why a ticked entry can still be refused.
                <p className="text-[11.5px] text-muted-foreground" data-computer-stale-hint={key}>{t('computerSetup.staleHint')}</p>
              )}
              {path && (key === 'accessibility' || key === 'screen') && !remoteName && onReset && (
                <div className="mt-1">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onReset(key)} data-computer-use-reset={key}>{t('computerSetup.reset')}</Button>
                </div>
              )}
              {key === 'inputTool' && !mac && (
                <div className="text-[11.5px] text-muted-foreground">
                  <p>{t('computerSetup.installXdotool')}</p>
                  <ul className="mt-0.5 space-y-0.5">
                    {['sudo apt install xdotool', 'sudo dnf install xdotool', 'sudo pacman -S xdotool'].map((command) => (
                      <li key={command}>
                        {/* code-font: shell command to copy */}
                        <code className="font-mono text-[11px]">{command}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {key === 'a11y' && (
                <div className="text-[11.5px] text-muted-foreground">
                  <p>{t(state === 'unsupported' ? 'computerSetup.a11yUnsupported' : 'computerSetup.a11yOptional')}</p>
                  {state === 'missing' && mac && <p>{t('computerSetup.pathLead')} {t('computerSetup.pathAccessibility')}</p>}
                  {state === 'missing' && setup.platform === 'linux' && <p>{t('computerSetup.a11yLinux')}</p>}
                </div>
              )}
              {key === 'session' && <p className="text-[11.5px] text-muted-foreground">{t(state === 'unsupported' ? 'computerSetup.needX11' : 'computerSetup.noSession')}</p>}
            </Line>
          );
        })}
      </ul>
      {cua && <CuaLines cua={cua} mac={mac} linux={setup.platform === 'linux'} busy={busy} onInstall={remoteName ? undefined : onCuaInstall} onUpdate={remoteName ? undefined : onCuaUpdate} onGrant={remoteName ? undefined : onCuaGrant} />}
      {grantMissing && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={onAllow} data-computer-use-allow>{t('computerSetup.allow')}</Button>
          <span className="text-[11.5px] text-muted-foreground">{t('computerSetup.allowHint')}</span>
        </div>
      )}
      {canRepair && (
        <div className="mt-2" data-computer-use-repair-row>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={onRepair} data-computer-use-repair>{t('computerSetup.repair')}</Button>
            <span className="text-[11.5px] text-muted-foreground">{t('computerSetup.repairHint')}</span>
          </div>
        </div>
      )}
      {remoteName ? null : setup.needsRestart ? (
        <div className="mt-2 flex flex-wrap items-center gap-2" data-computer-use-restart>
          <Button size="sm" variant="outline" disabled={busy} onClick={onRestart}>{t('computerSetup.restart')}</Button>
          <span className="text-[11.5px] text-muted-foreground">{t('computerSetup.restartHint')}</span>
        </div>
      ) : (
        setup.checks.screen === 'missing' && <p className="mt-2 text-[11.5px] text-muted-foreground">{t('computerSetup.restartMaybe')}</p>
      )}
      {setup.reachable && (cua ? cua.ready : setup.available) && !setup.needsRestart && (
        <p className="mt-2 text-[12px] text-emerald-700 dark:text-emerald-400" data-computer-use-ready>{t('computerSetup.ready')}</p>
      )}
    </div>
  );
}

/** A command as the journal names it; the switch of "All applications" reads as a sentence. */
export function journalCommand(command: string, args: Record<string, unknown> = {}): string {
  if (command === 'all_apps_on') return t('computerSetup.journalAllAppsOn');
  if (command === 'all_apps_off') return t('computerSetup.journalAllAppsOff');
  // An application a person allowed from a card, for one conversation only.
  if (command === 'app_allowed_conversation' && typeof args.app === 'string') {
    return t('computerSetup.journalAllowedConversation', { app: args.app, mode: t(args.mode === 'background' ? 'computerProposal.modeBackground' : 'computerProposal.modeForeground') });
  }
  return command;
}

/** The last actions of the agent: time, action, result. `entries` null means the journal could not be read. */
export function ComputerJournalView({
  entries, onRefresh,
}: {
  entries: ComputerJournalEntry[] | null;
  onRefresh: () => void;
}): React.ReactElement {
  return (
    <div data-computer-journal className="mt-2 rounded-lg bg-muted/30 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium">{t('computerSetup.journalTitle')}</div>
        <Button size="sm" variant="outline" onClick={onRefresh} data-computer-journal-refresh>{t('computerSetup.journalRefresh')}</Button>
      </div>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('computerSetup.journalHint')}</p>
      {entries === null && <p className="mt-1.5 text-[12px] text-muted-foreground">{t('computerSetup.journalUnreadable')}</p>}
      {entries !== null && entries.length === 0 && <p className="mt-1.5 text-[12px] text-muted-foreground" data-computer-journal-empty>{t('computerSetup.journalEmpty')}</p>}
      {entries !== null && entries.length > 0 && (
        <ul className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.id} data-computer-journal-row className="flex items-baseline gap-2 text-[12px]">
              <span className="shrink-0 text-muted-foreground">{formatTime(entry.at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span className="min-w-0 flex-1 truncate">{journalCommand(entry.command, entry.args)}</span>
              <span className={entry.result === 'ok' ? 'shrink-0 text-emerald-700 dark:text-emerald-400' : 'shrink-0 text-amber-700 dark:text-amber-400'}>
                {entry.result === 'ok' ? t('computerSetup.journalResultOk') : t('computerSetup.journalResultRefused', { code: entry.result })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ComputerJournal({ agent }: { agent: string }): React.ReactElement {
  const [entries, setEntries] = useState<ComputerJournalEntry[] | null>([]);
  const load = useCallback(async () => { setEntries(await fetchComputerJournal(agent, 50)); }, [agent]);
  useEffect(() => { void load(); }, [load]);
  return <ComputerJournalView entries={entries} onRefresh={() => void load()} />;
}

export function ComputerUseSetup({ load = fetchComputerSetup, onSetup }: {
  /** Injected by tests. */
  load?: typeof fetchComputerSetup;
  /** Told each answer, so the card around this one can tell whether this machine has a desktop. */
  onSetup?: (setup: ComputerSetup) => void;
} = {}): React.ReactElement {
  const [setup, setSetup] = useState<ComputerSetup>(COMPUTER_UNREACHABLE);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      // A hidden window needs no refresh; skip the call, not the schedule.
      const next = document.visibilityState === 'hidden' ? null : await load();
      if (cancelled) return;
      if (next) { setSetup(next); onSetup?.(next); }
      // Light polling only while something is missing; a complete setup stops asking.
      if (!next || setupIncomplete(next)) timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `onSetup` only reports: a new one must not restart the polling
  }, [load]);

  const allow = useCallback(async () => {
    setBusy(true);
    const ok = await requestComputerPermissions();
    setBusy(false);
    if (!ok) { toast.error(t('computerSetup.allowFailed')); return; }
    setSetup(await fetchComputerSetup());
  }, []);

  const reset = useCallback(async (kind: ComputerPermissionKind) => {
    setBusy(true);
    const ok = await resetComputerPermission(kind);
    setBusy(false);
    if (!ok) { toast.error(t('computerSetup.resetFailed')); return; }
    setSetup(await fetchComputerSetup());
  }, []);

  const repair = useCallback(async () => {
    setBusy(true);
    const ok = await repairComputerPermissions();
    setBusy(false);
    if (!ok) { toast.error(t('computerSetup.repairFailed')); return; }
    setSetup(await fetchComputerSetup());
  }, []);

  const cuaGesture = useCallback(async (command: ComputerCuaGesture) => {
    setBusy(true);
    const ok = await runComputerCuaGesture(command);
    setBusy(false);
    if (!ok) { toast.error(t('computerSetup.cuaFailed')); return; }
    setSetup(await fetchComputerSetup());
  }, []);

  const restart = useCallback(async () => {
    setBusy(true);
    const ok = await restartComputerApp();
    setBusy(false);
    if (!ok) toast.error(t('computerSetup.restartFailed'));
  }, []);

  return (
    <>
      <ComputerUseSetupView setup={setup} busy={busy} onAllow={() => void allow()} onRestart={() => void restart()} onReset={(kind) => void reset(kind)} onRepair={() => void repair()} onCuaInstall={() => void cuaGesture('cua_install')} onCuaUpdate={() => void cuaGesture('cua_update')} onCuaGrant={() => void cuaGesture('cua_grant')} />
      {setup.reachable && <ComputerUseCursor />}
    </>
  );
}
