'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Shield, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiErrorMessage } from '@/lib/api-error';
import { t as i18n } from '@/lib/i18n';
import { permissionModeHint, permissionModeLabel } from '@/lib/permission-modes';
import { cn } from '@/lib/utils';
import { MENU_DIMMED, MENU_FOLLOWS } from '@/lib/menu-colours';

/** What the daemon says about the mission's level (`GET …/permission-mode`). */
export type PermissionModeState = {
  mode: string;
  switchable: boolean;
  /** What this account may pick, lowest first. */
  choices: string[];
  /** An agent that takes the level through its own session modes (ACP): the
   *  mode it runs, and whether it took the one the level selects. */
  agentMode?: { mode: string | null; status: 'applied' | 'pending' | 'refused' };
};

const AGENT_MODE_STATUS = new Set(['applied', 'pending', 'refused']);

function parseAgentMode(raw: unknown): PermissionModeState['agentMode'] {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.status !== 'string' || !AGENT_MODE_STATUS.has(o.status)) return undefined;
  return {
    mode: typeof o.mode === 'string' && o.mode ? o.mode : null,
    status: o.status as NonNullable<PermissionModeState['agentMode']>['status'],
  };
}

export function parsePermissionModeState(raw: unknown): PermissionModeState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.mode !== 'string' || typeof o.switchable !== 'boolean' || !Array.isArray(o.choices)) return null;
  const agentMode = parseAgentMode(o.agentMode);
  return {
    mode: o.mode,
    switchable: o.switchable,
    choices: o.choices.filter((c): c is string => typeof c === 'string'),
    ...(agentMode ? { agentMode } : {}),
  };
}

/** What the menu says when the agent kept its own mode instead of the level's, or null. */
export function agentKeptNotice(state: PermissionModeState): string | null {
  const agent = state.agentMode;
  if (agent?.status !== 'refused') return null;
  return agent.mode
    ? i18n('chatPage.permMode.agentKept', { agentMode: agent.mode })
    : i18n('chatPage.permMode.agentKeptUnknown');
}

/**
 * Whether there is anything to choose: a backend that cannot change its level
 * mid-mission, or an account allowed a single level, gets no menu rather than
 * one whose entries do nothing.
 */
export function selectorVisible(state: PermissionModeState | null): state is PermissionModeState {
  return !!state && state.switchable && state.choices.length > 1;
}

/**
 * The mission's permission mode, next to the reasoning level in the composer
 * bar (TODO #430). A change applies from the next message: the daemon stores
 * it, and a claude session is relaunched on its own conversation before that
 * message, an ACP agent switched to the session mode the level maps to
 * (TODO #1291) — and when that agent keeps its own, the menu says so. Leaving the guarded modes for `bypassPermissions` asks first — it
 * takes away the Allow/Deny cards and the classifier for the rest of the
 * mission — in the product's own dialog: the browser's `confirm()` freezes
 * the page, names the site rather than Timon, and a browser that was told to
 * stop showing dialogs answers it "no" without asking anyone.
 */
export function PermissionModeMenu({
  missionId,
  compact = false,
  className,
  labelClassName,
  refreshKey,
  fetchImpl = fetch,
}: {
  missionId: string;
  compact?: boolean;
  /** The trigger's shape, from the host: the composer paints it as a pill. */
  className?: string;
  /** Passed to the mode's name, so a narrow host can show the icon alone. */
  labelClassName?: string;
  /** Changes when the level may have moved under the menu (a turn ended, the
   *  backend changed): the level is read again. */
  refreshKey?: string;
  /** Injected by tests. */
  fetchImpl?: typeof fetch;
}) {
  const [state, setState] = useState<PermissionModeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [readTick, setReadTick] = useState(0);
  // Bumped by every change the menu sends: a read that left before it
  // answers with the old level and must not paint over the new one.
  const writes = useRef(0);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const url = `/api/ui/missions/${encodeURIComponent(missionId)}/permission-mode`;
  const reread = useCallback(() => setReadTick((n) => n + 1), []);

  // Another mission: its level is unknown until read, never the previous one's.
  useEffect(() => { setState(null); }, [url]);

  // The level is read again whenever it may have changed elsewhere: a save on
  // the agent's sheet relaunches the CLI in the new mode, an agent can set
  // its own, a backend switch changes the ladder. Read once, the menu kept
  // naming the level of the moment it mounted.
  useEffect(() => {
    let alive = true;
    const sentWrites = writes.current;
    void (async () => {
      try {
        const r = await fetchImpl(url, { cache: 'no-store' });
        if (!r.ok) return;
        const parsed = parsePermissionModeState(await r.json());
        if (alive && writes.current === sentWrites) setState(parsed);
      } catch {
        // No level to show is better than a wrong one: the menu stays hidden.
      }
    })();
    return () => { alive = false; };
  }, [url, fetchImpl, refreshKey, readTick]);

  // Coming back to the window after editing the agent elsewhere.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') reread(); };
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reread]);

  const apply = useCallback(async (mode: string) => {
    if (!state || busy || mode === state.mode) return;
    setBusy(true);
    writes.current += 1;
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const body = (await r.json().catch(() => ({}))) as { mode?: unknown; reason?: unknown; error?: unknown };
      if (!r.ok) {
        // A known code reads translated; otherwise the daemon's `reason` is the more precise sentence.
        const error = typeof body.reason === 'string' && body.reason ? body.reason : body.error;
        throw new Error(apiErrorMessage({ ...body, error }, i18n('chatPage.permMode.changeFailed')));
      }
      setState({
        ...state,
        mode: typeof body.mode === 'string' ? body.mode : mode,
        // The agent's switch happens before its next turn: an old refusal no longer holds.
        ...(state.agentMode ? { agentMode: { ...state.agentMode, status: 'pending' as const } } : {}),
      });
      toast.success(i18n('chatPage.permMode.changed', { mode: permissionModeLabel(mode) }));
    } catch (e) {
      toast.error((e as Error).message || i18n('chatPage.permMode.changeFailed'));
    } finally {
      setBusy(false);
    }
  }, [state, busy, url, fetchImpl]);

  const pick = useCallback((mode: string) => {
    if (mode === 'bypassPermissions' && state?.mode !== mode) setConfirming(true);
    else void apply(mode);
  }, [state, apply]);

  if (!selectorVisible(state)) return null;
  const bypass = state.mode === 'bypassPermissions';
  const kept = agentKeptNotice(state);
  const Icon = bypass || kept ? ShieldAlert : Shield;

  return (
    <>
    {/* Non-modal, like the gauge's menu: a modal one fights the focus with any
        dialog opened next to it (TIM-0035). */}
    <DropdownMenu modal={false} onOpenChange={(open) => { if (open) reread(); }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          data-testid="permission-mode-trigger"
          title={kept ?? i18n('chatPage.permMode.title')}
          aria-label={i18n('chatPage.permMode.ariaLabel', { mode: permissionModeLabel(state.mode) })}
          aria-description={kept ?? undefined}
          data-agent-kept={kept ? 'true' : undefined}
          className={cn(
            'flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-muted/60 disabled:opacity-50',
            className,
            bypass ? 'text-destructive' : 'text-foreground',
          )}
        >
          <Icon aria-hidden className={cn('shrink-0', compact ? 'size-3' : 'size-3.5')} />
          <span className={cn('truncate', labelClassName)}>{busy ? '…' : permissionModeLabel(state.mode)}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {i18n('chatPage.permMode.nextMessage')}
        </DropdownMenuLabel>
        {kept && (
          <DropdownMenuLabel role="status" data-testid="permission-mode-agent-kept" className="text-xs font-normal text-destructive">
            {kept}
          </DropdownMenuLabel>
        )}
        {state.choices.map((mode) => {
          const hint = permissionModeHint(mode);
          return (
            <DropdownMenuItem
              key={mode}
              data-mode={mode}
              onSelect={() => pick(mode)}
              className="flex items-start gap-2 text-xs"
            >
              <Check aria-hidden className={cn('mt-0.5 size-3 shrink-0', mode === state.mode ? 'opacity-100' : 'opacity-0')} />
              <span className="flex min-w-0 flex-col">
                <span className={cn(mode === 'bypassPermissions' && 'text-destructive', MENU_FOLLOWS)}>{permissionModeLabel(mode)}</span>
                {hint && <span className={cn('text-[10.5px]', MENU_DIMMED)}>{hint}</span>}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={confirming} onOpenChange={setConfirming}>
      <DialogContent
        role="alertdialog"
        hideClose
        data-testid="permission-mode-bypass-confirm"
        className="max-w-md"
        // Enter right after the menu must not take the guards away.
        onOpenAutoFocus={(e) => { e.preventDefault(); cancelButton.current?.focus(); }}
      >
        <DialogHeader>
          <DialogTitle>{i18n('chatPage.permMode.bypassTitle')}</DialogTitle>
          <DialogDescription>{i18n('chatPage.permMode.bypassConfirm')}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button ref={cancelButton} variant="outline" data-choice="cancel" onClick={() => setConfirming(false)}>
            {i18n('chatPage.permMode.bypassCancel')}
          </Button>
          <Button
            variant="destructive"
            data-choice="bypass"
            onClick={() => { setConfirming(false); void apply('bypassPermissions'); }}
          >
            {i18n('chatPage.permMode.bypassAccept')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}
