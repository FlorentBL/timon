'use client';

/**
 * The update of the machine the daemon runs on, asked from this page
 * (`GET/POST /api/ui/updates/remote/*`, docs/AUTO-UPDATE.md): a browser on
 * another computer, or a desktop window showing a remote machine, where the
 * desktop shell's own download (`update-download.ts`) is absent or refuses.
 *
 * The daemon downloads the installer of its own system, verifies it, installs
 * it with the system's package tool and restarts on it. The page sends
 * gestures and the version the person saw, nothing else: no URL, no file.
 * Installing needs a signed-in person with `settings:write`; running missions
 * refuse it unless the person insists (`force`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { loadUpdateStatus } from './updates';

export const REMOTE_UPDATE_URL = '/api/ui/updates/remote';

export type RemoteUpdatePhase =
  | 'idle' | 'downloading' | 'verifying' | 'ready'
  | 'installing' | 'needs_privileges' | 'manual' | 'applying' | 'failed';

/** The daemon's `RemoteUpdateState`. */
export type RemoteUpdateState = {
  phase: RemoteUpdatePhase;
  version: string | null;
  received: number | null;
  total: number | null;
  /** What a person runs on the server, in order (`needs_privileges`, `manual`). */
  commands: string[];
  /** `failed`, `manual`: a stable code; the daemon's English sentence is not shown. */
  code: string | null;
  message: string | null;
  host: {
    os: 'linux' | 'mac' | 'win' | null;
    format: 'appimage' | 'deb' | 'pkg' | 'dmg' | 'nsis' | null;
    /** The daemon can install an update on its machine from here. */
    supported: boolean;
    reason: string | null;
  };
};

/**
 * What a gesture got. `missions`: nothing done, `count` missions work and
 * would stop — ask, then call again with `force`. `refused`: this account may
 * not update the server. `not_downloaded`: the verified file is gone, download
 * again. `not_installed`: nothing to apply yet.
 */
export type RemoteUpdateOutcome =
  | { status: 'done' }
  | { status: 'missions'; count: number }
  | { status: 'refused' | 'not_downloaded' | 'not_installed' }
  | { status: 'failed'; code: string | null };

/** What the update flow drives; `null` when this page cannot update the server. */
export type RemoteUpdateControl = {
  state: RemoteUpdateState;
  download: () => Promise<RemoteUpdateOutcome>;
  cancel: () => Promise<RemoteUpdateOutcome>;
  /** Installs the verified file on the server, then restarts it there. */
  install: (force: boolean) => Promise<RemoteUpdateOutcome>;
  /** Moves the server onto a version a person installed there by hand. */
  apply: (force: boolean) => Promise<RemoteUpdateOutcome>;
};

const PHASES = new Set<string>(['idle', 'downloading', 'verifying', 'ready', 'installing', 'needs_privileges', 'manual', 'applying', 'failed']);
const VERSION = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function parseRemoteState(value: unknown): RemoteUpdateState | null {
  if (!value || typeof value !== 'object') return null;
  const read = value as Record<string, unknown>;
  if (typeof read.phase !== 'string' || !PHASES.has(read.phase)) return null;
  const host = read.host && typeof read.host === 'object' ? read.host as Record<string, unknown> : {};
  const os = host.os === 'linux' || host.os === 'mac' || host.os === 'win' ? host.os : null;
  const format = typeof host.format === 'string' && ['appimage', 'deb', 'pkg', 'dmg', 'nsis'].includes(host.format)
    ? host.format as RemoteUpdateState['host']['format'] : null;
  return {
    phase: read.phase as RemoteUpdatePhase,
    version: text(read.version),
    received: count(read.received),
    total: count(read.total),
    commands: Array.isArray(read.commands) ? read.commands.filter((item): item is string => typeof item === 'string') : [],
    code: text(read.code),
    message: text(read.message),
    host: { os, format, supported: host.supported === true, reason: text(host.reason) },
  };
}

/** One read of the server's update. A refusal (no `settings`, an older daemon, a locked build) or a failure is `null`. */
export function fetchRemoteState(fetcher: typeof fetch = fetch): Promise<RemoteUpdateState | null> {
  return fetcher(REMOTE_UPDATE_URL, { cache: 'no-store' })
    .then(async (res) => (res.ok ? parseRemoteState(await res.json()) : null))
    .catch(() => null);
}

/** Turns an answer of a gesture into its outcome, and the new state when the daemon sent one. */
export async function readRemoteAnswer(res: Response): Promise<{ outcome: RemoteUpdateOutcome; state: RemoteUpdateState | null }> {
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) return { outcome: { status: 'done' }, state: parseRemoteState(body) };
  if (res.status === 401 || res.status === 403) return { outcome: { status: 'refused' }, state: null };
  const read = body && typeof body === 'object' ? body as { code?: unknown; params?: { working?: unknown } } : {};
  const code = text(read.code);
  if (code === 'missions_running') return { outcome: { status: 'missions', count: count(read.params?.working) ?? 1 }, state: null };
  if (code === 'not_downloaded') return { outcome: { status: 'not_downloaded' }, state: null };
  if (code === 'nothing_to_apply') return { outcome: { status: 'not_installed' }, state: null };
  return { outcome: { status: 'failed', code }, state: null };
}

/**
 * The state as it concerns `version`: a download or a verdict about another
 * version (an older offer, since replaced) is not this one's. An installation
 * or a restart under way is the server's whatever its version.
 */
export function remoteStateFor(state: RemoteUpdateState, version: string): RemoteUpdateState {
  if (state.phase === 'idle' || state.phase === 'installing' || state.phase === 'applying') return state;
  if (state.phase === 'failed' && state.version === null) return state;
  return state.version === version ? state : { ...state, phase: 'idle', version: null, received: null, total: null, commands: [], code: null, message: null };
}

/** How often the page reads the server again while something runs there. */
export const REMOTE_POLL_MS = { downloading: 1_000, verifying: 1_000, installing: 2_000, applying: 3_000 } as const;
type Running = keyof typeof REMOTE_POLL_MS;
const running = (phase: RemoteUpdatePhase | undefined): phase is Running => phase !== undefined && phase in REMOTE_POLL_MS;

/**
 * The server's update for the version on offer, or `null` while this page
 * cannot drive it: `enabled` false (the desktop shell downloads for its own
 * machine), nothing on offer, or the daemon refuses or does not know the
 * routes (an account without `settings`, an older daemon, a locked build) —
 * the flow keeps its plain download link then.
 */
export function useRemoteUpdate(version: string | null, enabled: boolean): RemoteUpdateControl | null {
  const [state, setState] = useState<RemoteUpdateState | null>(null);
  const lastPhase = useRef<RemoteUpdatePhase | null>(null);
  const on = enabled && version !== null;

  // A restart ends on a new daemon, whose state starts over: the offer it
  // answers then is read again, and the card goes once it runs the new version.
  const take = useMemo(() => (next: RemoteUpdateState): void => {
    if (lastPhase.current === 'applying' && next.phase !== 'applying') void loadUpdateStatus();
    lastPhase.current = next.phase;
    setState(next);
  }, []);

  useEffect(() => {
    if (!on) { setState(null); lastPhase.current = null; return undefined; }
    let live = true;
    void fetchRemoteState().then((read) => { if (live && read) take(read); });
    return () => { live = false; };
  }, [on, take]);

  const phase = state?.phase;
  useEffect(() => {
    if (!on || !running(phase)) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // One read at a time; a read that fails (the daemon restarting) waits for the next.
    const read = (): void => {
      timer = setTimeout(() => {
        void fetchRemoteState().then((next) => {
          if (!live) return;
          if (next) take(next);
          if (!next || next.phase === phase) read();
        });
      }, REMOTE_POLL_MS[phase]);
    };
    read();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [on, phase, take]);

  return useMemo(() => {
    if (!on || !state || !version) return null;
    const send = async (path: string, body: unknown): Promise<RemoteUpdateOutcome> => {
      try {
        const res = await fetch(`${REMOTE_UPDATE_URL}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const answer = await readRemoteAnswer(res);
        if (answer.state) take(answer.state);
        return answer.outcome;
      } catch {
        return { status: 'failed', code: null };
      }
    };
    return {
      state: remoteStateFor(state, version),
      download: () => send('download', {}),
      cancel: () => send('cancel', {}),
      install: (force) => send('install', { version, force }),
      apply: (force) => send('apply', { version, force }),
    };
  }, [on, state, take, version]);
}
