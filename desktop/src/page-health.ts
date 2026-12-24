import type { ShellTranslator } from './shell-i18n.js';

/**
 * What the shell says when an interface page stops answering or its renderer
 * dies (TODO #1435). Without it the window just stays frozen or blank and the
 * only way out is the task manager. The handlers are plain functions of
 * `WebContents` events, so they are tested without a window.
 */
export const PAGE_HANG_DIALOG_DELAY_MS = 5_000;

export interface PageHealthDialog {
  type: 'warning' | 'error';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  noLink: true;
  signal: AbortSignal;
}

export interface PageHealthDeps {
  t: () => ShellTranslator;
  title: string;
  log: (line: string) => void;
  /** The box over the window; rejected when `signal` aborts it. */
  ask: (dialog: PageHealthDialog) => Promise<{ response: number }>;
  reload: () => void;
  /** The page is closing or the app is quitting: its renderer going away is expected. */
  ignoring: () => boolean;
  hangDelayMs?: number;
}

/** Index of the button that reloads. */
const RELOAD = 0;

export interface PageHealth {
  unresponsive: () => void;
  responsive: () => void;
  renderProcessGone: (details: { reason: string; exitCode?: number }) => void;
  /** Drops the timer and the box: the page is gone. */
  dispose: () => void;
}

type Kind = 'hang' | 'gone';

export function pageHealth(deps: PageHealthDeps): PageHealth {
  let hangTimer: ReturnType<typeof setTimeout> | null = null;
  let open: { kind: Kind; controller: AbortController } | null = null;

  const closeBox = (): void => {
    open?.controller.abort();
    open = null;
  };

  const show = (kind: Kind, reason: string): void => {
    if (open) return;
    const t = deps.t();
    const controller = new AbortController();
    const box = { kind, controller };
    open = box;
    deps.ask({
      type: kind === 'hang' ? 'warning' : 'error',
      title: deps.title,
      message: t(kind === 'hang' ? 'pageHealth.hangMessage' : 'pageHealth.goneMessage'),
      detail: kind === 'hang' ? t('pageHealth.hangDetail') : t('pageHealth.goneDetail', { reason }),
      buttons: [t('pageHealth.reload'), t(kind === 'hang' ? 'pageHealth.wait' : 'pageHealth.dismiss')],
      // Reloading drops what the page held: Enter keeps waiting, a click reloads.
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal: controller.signal,
    }).then(({ response }) => {
      if (response === RELOAD) { deps.log(`[page-health] reload chosen after ${kind}`); deps.reload(); }
    }, (error: unknown) => {
      if (!controller.signal.aborted) deps.log(`[page-health] the ${kind} box failed: ${(error as Error).message}`);
    }).finally(() => { if (open === box) open = null; });
  };

  const clearTimer = (): void => {
    if (hangTimer) clearTimeout(hangTimer);
    hangTimer = null;
  };

  return {
    unresponsive: () => {
      if (deps.ignoring()) return;
      deps.log('[page-health] the page stopped responding');
      if (hangTimer || open) return;
      // A hang of a second or two is not worth a box: it is offered if it lasts.
      hangTimer = setTimeout(() => { hangTimer = null; if (!deps.ignoring()) show('hang', ''); }, deps.hangDelayMs ?? PAGE_HANG_DIALOG_DELAY_MS);
    },
    responsive: () => {
      deps.log('[page-health] the page responds again');
      clearTimer();
      // The box about a hang no longer applies; one about a dead renderer stays until answered.
      if (open?.kind === 'hang') closeBox();
    },
    renderProcessGone: (details) => {
      // A clean exit is a page closed on purpose.
      if (details.reason === 'clean-exit' || deps.ignoring()) return;
      deps.log(`[page-health] the page process ended: ${details.reason}, exit code ${details.exitCode ?? '?'}`);
      clearTimer();
      // A hang box still open gives way to the more accurate one.
      if (open?.kind === 'hang') closeBox();
      show('gone', details.reason);
    },
    dispose: () => { clearTimer(); closeBox(); },
  };
}
