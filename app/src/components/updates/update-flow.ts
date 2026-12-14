'use client';

/**
 * The steps of "update now" (docs/AUTO-UPDATE.md §10): in the desktop app the
 * shell downloads, verifies, then installs the system's way, missions counted
 * first; elsewhere (a browser, a window on another machine) the daemon does
 * the same on its own machine (`update-remote.ts`), and only a machine it
 * cannot update from here falls back to the installer link, for the computer
 * the page runs on. One state machine painted in three
 * places — the update notice card, the update window it opens, and the lock
 * screen of an ended build — so the view is text and gestures only, each place
 * deciding its own look.
 */

import { useEffect, useMemo, useState } from 'react';
import { formatBytes, formatPercent } from '@/lib/intl';
import type { UpdateDownloadErrorCode, UpdateInstallOutcome } from '@/lib/update-download';
import type { RemoteUpdateControl, RemoteUpdateOutcome, RemoteUpdateState } from '@/lib/update-remote';
import { copyToClipboard } from '@/lib/clipboard';
import { t } from '@/lib/i18n';
import { installerLink } from '@/lib/update-settings';
import type { UpdateStatusValue } from './update-status-context';

export type UpdateFlowAction = {
  label: string;
  run: () => void;
  /** What the gesture is, for a `data-` attribute. */
  marker: string;
};

export type UpdateFlowView = {
  /** Where the flow stands, for a `data-` attribute. */
  step: string;
  /** One line under the title: the progress, a refusal, what follows. */
  line: string | null;
  /** A command to paste in a terminal: a `.deb` the system did not install. */
  command: string | null;
  alert: boolean;
  /** At most two, the main one first. */
  actions: UpdateFlowAction[];
};

const DOWNLOAD_ERROR: Record<UpdateDownloadErrorCode, string> = {
  no_offer: 'updates.download.error.noOffer',
  daemon: 'updates.download.error.daemon',
  network: 'updates.download.error.network',
  http: 'updates.download.error.http',
  insecure_redirect: 'updates.download.error.insecure',
  too_many_redirects: 'updates.download.error.insecure',
  size: 'updates.download.error.integrity',
  integrity: 'updates.download.error.integrity',
  disk_full: 'updates.download.error.diskFull',
  filesystem: 'updates.download.error.filesystem',
};

/**
 * The server's update this page drives: the daemon's own machine, when the
 * desktop shell does not download here and the daemon can install from here.
 */
export function remoteOf(value: UpdateStatusValue | null): RemoteUpdateControl | null {
  if (!value || value.download) return null;
  return value.remote?.state.host.supported ? value.remote : null;
}

/**
 * Starts the flow where it stands: the shell's download, the install of a
 * file already verified, the server's own update, or — when neither can run
 * here — the installer for this computer (the install page when none fits).
 */
export function beginUpdate(value: UpdateStatusValue, install: () => void, remote: { download: () => void; install: () => void } | null = null): void {
  const { download } = value;
  if (download) {
    if (download.state.phase === 'ready') install();
    else if (download.state.phase !== 'downloading' && download.state.phase !== 'verifying') download.start();
    return;
  }
  const server = remoteOf(value);
  if (server && remote) {
    if (server.state.phase === 'ready') remote.install();
    else if (server.state.phase === 'idle' || server.state.phase === 'failed') remote.download();
    return;
  }
  window.open(installerLink(value.installers).href, '_blank', 'noopener,noreferrer');
}

/** A gesture on the server that did not go through, kept until the server's state moves. */
type RemoteMiss = { action: 'download' | 'install' | 'apply'; outcome: Exclude<RemoteUpdateOutcome, { status: 'done' }> };

type RemoteHandlers = {
  update: UpdateFlowAction;
  download: () => void;
  cancel: () => void;
  install: (force: boolean) => void;
  apply: (force: boolean) => void;
  wait: () => void;
  copy: (command: string) => void;
};

/** What the server's update looks like at `state`, after the gesture that failed, if any. */
export function remoteFlowView(input: {
  state: RemoteUpdateState;
  installed: string;
  busy: boolean;
  miss: RemoteMiss | null;
  copied: boolean;
  on: RemoteHandlers;
}): UpdateFlowView {
  const { state, installed, busy, miss, copied, on } = input;
  const retry = (action: RemoteMiss['action']): UpdateFlowAction => ({
    label: t('updates.download.retry'),
    run: () => { if (action === 'download') on.download(); else on[action](false); },
    marker: 'retry',
  });
  const downloadAgain: UpdateFlowAction = { label: t('updates.download.downloadAgain'), run: on.download, marker: 'download-again' };
  const finish: UpdateFlowAction = { label: t('updates.remote.finish'), run: () => on.apply(false), marker: 'finish' };
  const command = state.commands.length > 0 ? state.commands.join(' && ') : null;
  const copy = (text: string): UpdateFlowAction => ({
    label: t(copied ? 'updates.download.copied' : 'updates.download.copyCommand'),
    run: () => on.copy(text),
    marker: 'copy',
  });
  const view = (step: string, line: string | null, actions: UpdateFlowAction[], alert = false, shown: string | null = null): UpdateFlowView => (
    { step, line, command: shown, alert, actions }
  );

  if (busy) return view('installing', t('updates.remote.installing'), []);
  if (miss) {
    const { action, outcome } = miss;
    switch (outcome.status) {
      case 'missions':
        return view('missions', t('updates.download.missions', { count: outcome.count }), [
          { label: t('updates.download.installAnyway'), run: () => { if (action === 'download') on.download(); else on[action](true); }, marker: 'install-anyway' },
          { label: t('updates.download.wait'), run: on.wait, marker: 'wait' },
        ], true);
      case 'refused': return view('refused', t('updates.remote.refused'), [], true);
      case 'not_downloaded': return view('none', t('updates.remote.notDownloaded'), [downloadAgain], true);
      case 'not_installed': return view('server-command', t('updates.remote.notInstalledYet'), command ? [copy(command), finish] : [finish], true, command);
      default: return view('server-failed', t('updates.remote.failed'), [retry(action)], true);
    }
  }
  switch (state.phase) {
    case 'downloading':
      return view('downloading', t('updates.remote.progress', {
        percent: formatPercent(state.total ? (state.received ?? 0) / state.total : 0),
        received: formatBytes(state.received ?? 0),
        total: formatBytes(state.total ?? 0),
      }), [{ label: t('updates.download.cancel'), run: on.cancel, marker: 'cancel' }]);
    case 'verifying': return view('verifying', t('updates.remote.verifying'), []);
    case 'ready':
      return view('ready', t('updates.remote.ready'), [{ label: t('updates.remote.install'), run: () => on.install(false), marker: 'install' }]);
    case 'installing': return view('installing', t('updates.remote.installing'), []);
    case 'applying': return view('restarting', t('updates.remote.restarting', { version: state.version ?? '' }), []);
    case 'needs_privileges':
      return view('server-command', t('updates.remote.needsPrivileges'), command ? [copy(command), finish] : [finish], false, command);
    case 'manual': {
      const key = state.code === 'handed_over' ? 'updates.remote.handedOver'
        : state.code === 'finisher_not_started' ? 'updates.remote.finishOnServer'
          : command ? 'updates.remote.manual' : 'updates.remote.manualNoCommand';
      return view('server-command', t(key), command ? [copy(command)] : [], !command, command);
    }
    case 'failed':
      if (state.code && state.code in DOWNLOAD_ERROR) {
        const code = state.code as UpdateDownloadErrorCode;
        return view('download-failed', t(code === 'no_offer' ? 'updates.remote.noOffer' : DOWNLOAD_ERROR[code]), [retry('download')], true);
      }
      return view('install-failed', t('updates.remote.installFailed', { installed }), [retry('install')], true);
    default:
      return view('idle', null, [on.update]);
  }
}

/**
 * The flow for `value`, `null` while there is nothing to offer. `open` is
 * the main gesture before anything started: the card goes through
 * `openUpdateDialog()`, the lock screen starts at once.
 */
export function useUpdateFlow(value: UpdateStatusValue | null, open?: () => void): { view: UpdateFlowView | null; begin: () => void } {
  const control = value?.download ?? null;
  const state = control?.state ?? null;
  const [installing, setInstalling] = useState(false);
  const [outcome, setOutcome] = useState<UpdateInstallOutcome | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const readyFile = state?.phase === 'ready' ? `${state.version}/${state.name}` : null;
  // A new file (another version, a new download) starts from "Install" again.
  useEffect(() => { setOutcome(null); setOpenFailed(false); setCopied(false); }, [readyFile]);

  const remote = remoteOf(value);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteMiss, setRemoteMiss] = useState<RemoteMiss | null>(null);
  // The server moved on (a download done, a restart begun): the last refusal no longer applies.
  const remoteAt = remote ? `${remote.state.phase}/${remote.state.version ?? ''}` : null;
  useEffect(() => { setRemoteMiss(null); setCopied(false); }, [remoteAt]);

  const onServer = useMemo(() => {
    if (!remote) return null;
    const run = (action: RemoteMiss['action'], call: () => Promise<RemoteUpdateOutcome>): void => {
      setRemoteMiss(null);
      if (action !== 'download') setRemoteBusy(true);
      void call().then((result) => {
        setRemoteBusy(false);
        setRemoteMiss(result.status === 'done' ? null : { action, outcome: result });
      });
    };
    return {
      download: () => run('download', remote.download),
      cancel: () => { void remote.cancel(); },
      install: (force: boolean) => run('install', () => remote.install(force)),
      apply: (force: boolean) => run('apply', () => remote.apply(force)),
      wait: () => setRemoteMiss(null),
      copy: (command: string) => { void copyToClipboard(command).then(setCopied); },
    };
  }, [remote]);

  const gestures = useMemo(() => {
    const openWith = (gesture: () => Promise<{ status: string }>): void => {
      setOpenFailed(false);
      void gesture().then((result) => { setOpenFailed(result.status !== 'opened'); });
    };
    const install = (confirmed: boolean): void => {
      if (!control) return;
      setInstalling(true);
      setOpenFailed(false);
      void control.install(confirmed).then((result) => {
        setInstalling(false);
        // A desktop older than the installation step: open the installer as before.
        if (result.status === 'unsupported') { setOutcome(null); openWith(control.openInstaller); return; }
        // The password prompt was dismissed: back to "Install", nothing to report.
        if (result.status === 'cancelled') { setOutcome(null); return; }
        setOutcome(result);
      });
    };
    const begin = (): void => {
      if (value) beginUpdate(value, () => install(false), onServer && { download: onServer.download, install: () => onServer.install(false) });
    };
    return { begin, install, openWith };
  }, [control, onServer, value]);

  const view = useMemo((): UpdateFlowView | null => {
    if (!value) return null;
    const { begin, install, openWith } = gestures;
    const update: UpdateFlowAction = { label: t('updates.notice.update'), run: open ?? begin, marker: 'update' };
    if (remote && onServer) {
      return remoteFlowView({ state: remote.state, installed: value.installed, busy: remoteBusy, miss: remoteMiss, copied, on: { ...onServer, update } });
    }
    if (!control || !state) return { step: 'offer', line: null, command: null, alert: false, actions: [update] };
    const showFolder: UpdateFlowAction = { label: t('updates.download.openFolder'), run: () => openWith(control.openFolder), marker: 'open-folder' };
    const downloadAgain = (): void => { setOutcome(null); control.start(); };
    if (state.phase === 'downloading') {
      return {
        step: 'downloading',
        line: t('updates.download.progress', {
          percent: formatPercent(state.total > 0 ? state.received / state.total : 0),
          received: formatBytes(state.received),
          total: formatBytes(state.total),
        }),
        command: null,
        alert: false,
        actions: [{ label: t('updates.download.cancel'), run: control.cancel, marker: 'cancel' }],
      };
    }
    if (state.phase === 'verifying') return { step: 'verifying', line: t('updates.download.verifying'), command: null, alert: false, actions: [] };
    if (state.phase === 'failed') {
      return {
        step: 'download-failed',
        line: t(DOWNLOAD_ERROR[state.code]),
        command: null,
        alert: true,
        actions: [{ label: t(state.resumable ? 'updates.download.resume' : 'updates.download.retry'), run: control.start, marker: 'retry' }],
      };
    }
    if (state.phase !== 'ready') return { step: 'idle', line: null, command: null, alert: false, actions: [update] };

    // Windows installs silently for minutes while Timon is closed: said before it closes, or the wait looks like a failure.
    const windows = state.format === 'nsis';
    if (installing) {
      return { step: 'installing', line: t(windows ? 'updates.download.installingWindows' : 'updates.download.installing'), command: null, alert: false, actions: [] };
    }
    const installAction: UpdateFlowAction = {
      label: t(state.format === 'appimage' ? 'updates.download.installRestart' : 'updates.download.install'),
      run: () => install(false),
      marker: 'install',
    };
    const said = (step: string, key: string): UpdateFlowView => ({ step, line: t(key), command: null, alert: false, actions: [] });
    switch (outcome?.status) {
      case 'missions':
        return {
          step: 'missions',
          line: t('updates.download.missions', { count: outcome.count }),
          command: null,
          alert: true,
          actions: [
            { label: t('updates.download.installAnyway'), run: () => install(true), marker: 'install-anyway' },
            { label: t('updates.download.wait'), run: () => setOutcome(null), marker: 'wait' },
          ],
        };
      case 'restarting': return said('restarting', windows ? 'updates.download.restartingWindows' : 'updates.download.restarting');
      case 'closing': return said('closing', 'updates.download.closing');
      case 'opened': return said('opened', 'updates.download.pkgOpened');
      case 'guided':
        return {
          step: 'guided',
          line: t(outcome.opened ? 'updates.download.debGuided' : 'updates.download.debNotOpened'),
          command: outcome.command,
          alert: false,
          actions: [{
            label: t(copied ? 'updates.download.copied' : 'updates.download.copyCommand'),
            run: () => { void copyToClipboard(outcome.command).then(setCopied); },
            marker: 'copy',
          }],
        };
      case 'not_writable':
        return { step: 'not-writable', line: t('updates.download.notWritable'), command: null, alert: true, actions: [showFolder] };
      case 'none':
        // The shell has no verified file any more (removed from the data folder, a download reset): fetch it again.
        return {
          step: 'none',
          line: t('updates.download.installNone'),
          command: null,
          alert: true,
          actions: [{ label: t('updates.download.downloadAgain'), run: downloadAgain, marker: 'download-again' }],
        };
      case 'failed':
        return { step: 'install-failed', line: t('updates.download.installFailed'), command: null, alert: true, actions: [installAction] };
      default:
        return {
          step: 'ready',
          line: openFailed ? t('updates.download.openFailed') : t(windows ? 'updates.download.readyWindows' : 'updates.download.ready', { name: state.name }),
          command: null,
          alert: openFailed,
          actions: openFailed ? [installAction, showFolder] : [installAction],
        };
    }
  }, [gestures, control, copied, installing, onServer, open, openFailed, outcome, remote, remoteBusy, remoteMiss, state, value]);

  return { view, begin: gestures.begin };
}
