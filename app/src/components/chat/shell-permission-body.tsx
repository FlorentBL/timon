'use client';

/**
 * The inside of a permission card when the agent asks to run ONE shell line
 * (`shell_command` on the request): it reads like the card of a command the
 * agent proposes (`command-request-card.tsx`), not like a tool call. The
 * title says an agent wants to run a command, the command stands alone on its
 * line with a copy button, the agent's own description of it comes under the
 * title, and the raw input (`timeout`, `description`…) is not shown.
 *
 * The card around it (`PermissionCard` in the chat) keeps the frame, the
 * countdown and the call to the daemon: this only renders what the person
 * reads and the buttons they press.
 */

import type { ReactElement, ReactNode } from 'react';
import { Check, CheckCheck, ClipboardPaste, Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CommandLine } from '@/components/chat/command-request-card';
import type { ApprovalScope } from '@/lib/approval-scopes';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export type ShellPermissionState = 'pending' | 'allowed' | 'denied' | 'expired' | 'pasted';

export function ShellPermissionBody({
  agentName,
  command,
  intent,
  state,
  busy,
  offersAllow,
  scopes,
  motif,
  offersPaste,
  onAllow,
  onPaste,
  onDeny,
  children,
}: {
  agentName: string;
  /** The single-line command, exactly as the agent would run it. */
  command: string;
  /** What the agent says the command does (Bash's `description`). */
  intent: string | null;
  state: ShellPermissionState;
  busy: boolean;
  offersAllow: boolean;
  /** Wider answers than "this once" the card offers. */
  scopes: readonly ApprovalScope[];
  /** What "Always allow" covers, said before the click (`npm test`). */
  motif?: string;
  offersPaste: boolean;
  onAllow: (scope?: ApprovalScope) => void;
  onPaste: () => void;
  onDeny: () => void;
  /** Notices the daemon attached (scripts the command runs, changed files). */
  children?: ReactNode;
}): ReactElement {
  const pending = state === 'pending';
  const done = state === 'allowed' || state === 'pasted';
  return (
    <div className="flex flex-col gap-2" data-shell-permission={state}>
      <div className="font-medium">{t('terminal.request.permissionTitle', { agent: agentName })}</div>
      {intent && <p className="text-[12.5px] text-muted-foreground">{intent}</p>}
      <CommandLine command={command} />
      {children}
      {pending ? (
        <div className="flex flex-wrap items-center gap-2">
          {offersAllow && (
            <Button size="sm" disabled={busy} onClick={() => onAllow()} data-decision="allow" className="h-7 gap-1.5">
              <Play className="size-3" />
              {t('terminal.request.allow')}
            </Button>
          )}
          {offersAllow && scopes.map((scope) => (
            <Button
              key={scope}
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onAllow(scope)}
              data-decision={scope}
              title={motif ? t('chatPage.allowCovers', { motif }) : undefined}
              className="h-7 min-w-0 gap-1.5"
            >
              <CheckCheck className="size-3 shrink-0" />
              {scope === 'session' ? t('chatPage.allowSession') : t('chatPage.allowAlways')}
              {scope === 'always' && motif && (
                <span data-approval-motif className="min-w-0 max-w-[16rem] truncate opacity-70">{motif}</span>
              )}
            </Button>
          ))}
          {offersPaste && (
            <Button size="sm" variant="outline" disabled={busy} onClick={onPaste} data-decision="paste" className="h-7 gap-1.5">
              <ClipboardPaste className="size-3" />
              {t('terminal.request.paste')}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onDeny}
            data-decision="deny"
            className="h-7 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <X className="size-3" />
            {t('chatPage.permDeny')}
          </Button>
          {offersPaste && (
            <span className="text-[11px] text-muted-foreground">{t('terminal.request.hint')}</span>
          )}
        </div>
      ) : (
        <span
          data-shell-permission-state
          className={cn(
            'flex w-fit items-center gap-1 rounded px-2 py-0.5 text-[11px]',
            done
              ? 'bg-[hsl(var(--success)/0.08)] text-[hsl(var(--success))]'
              : state === 'denied'
                ? 'bg-destructive/10 text-destructive'
                : 'bg-muted text-muted-foreground',
          )}
        >
          {done ? <Check className="size-3" /> : <X className="size-3" />}
          {state === 'allowed'
            ? t('terminal.request.state.allow')
            : state === 'pasted'
              ? t('terminal.request.state.paste')
              : t(`chatSurface.permissionState.${state}`)}
        </span>
      )}
    </div>
  );
}
