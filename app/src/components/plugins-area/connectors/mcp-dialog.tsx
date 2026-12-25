'use client';

/**
 * What the three windows of an MCP server share: the frame, the heads, the
 * fields, the screen that ends a connection and the wait for a publisher's
 * consent page.
 */
import { useEffect, useRef, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Check, ExternalLink, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export const FIELD = 'h-11 w-full min-w-0 rounded-[13px] border-[1.5px] border-border bg-popover px-3.5 text-[14.5px] outline-none focus:border-primary disabled:opacity-60 [@media_(pointer:coarse)]:text-[16px]';

export function McpDialog({ children, banner, tabbed = false, testId, onClose, onCloseAutoFocus, onOpenAutoFocus }: {
  children: ReactNode;
  /** One height whatever the tab: the content scrolls inside, never the window. */
  tabbed?: boolean;
  /** Painted edge to edge above the content. */
  banner?: ReactNode;
  testId: Record<`data-${string}`, string>;
  onClose: () => void;
  /** Where focus goes when the window closes: it has no trigger of its own (`useReturnFocus`). */
  onCloseAutoFocus?: (event: Event) => void;
  onOpenAutoFocus?: (event: Event) => void;
}): ReactElement {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        hideClose
        className={cn(
          'flex max-h-[calc(100dvh-24px)] w-[calc(100vw-24px)] max-w-[560px] flex-col gap-0 overflow-y-auto overflow-x-hidden rounded-[28px] p-0 outline-none [scrollbar-width:thin] focus-visible:outline-none sm:rounded-[28px]',
          tabbed && 'h-[min(820px,calc(100dvh-24px))] overflow-hidden',
        )}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={onOpenAutoFocus}
        {...testId}
      >
        {banner && <div aria-hidden className="h-[128px] shrink-0 overflow-hidden [&_[data-cover-mark]]:!size-[150px] [&_[data-plugin-cover-pending]]:!h-[128px] [&_[data-plugin-cover-pending]]:!rounded-none [&_[data-plugin-cover]]:!h-[128px] [&_[data-plugin-cover]]:!rounded-none">{banner}</div>}
        {children}
        <DialogClose
          className={cn(
            'absolute right-4 top-4 grid size-[34px] place-items-center rounded-[11px] max-[560px]:right-2.5 max-[560px]:top-2.5',
            banner ? 'bg-black/25 text-white hover:bg-black/40' : 'text-muted-foreground hover:bg-muted',
          )}
          aria-label={t('common.close')}
        >
          <X className="size-4" aria-hidden />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

export function McpBody({ children, className }: { children: ReactNode; className?: string }): ReactElement {
  return <div className={cn('flex min-w-0 flex-col gap-[22px] px-[30px] pb-[26px] pt-7 max-[560px]:px-[18px] max-[560px]:py-[22px]', className)}>{children}</div>;
}

export function McpHead({ title, text, spaced }: { title: string; text?: ReactNode; spaced?: boolean }): ReactElement {
  return (
    <div className={cn('min-w-0', spaced && 'pr-9')}>
      <DialogTitle className="m-0 break-words text-[21px] font-semibold leading-tight tracking-[-0.02em]">{title}</DialogTitle>
      {/* Always present: the frame is described by it. */}
      <DialogDescription className={cn('m-0 mt-1.5 text-[14.5px]', !text && 'sr-only')}>{text ?? title}</DialogDescription>
    </div>
  );
}

export function McpFooter({ children }: { children: ReactNode }): ReactElement {
  return <div className="flex flex-wrap items-center justify-end gap-2.5">{children}</div>;
}

export function McpButton({ className, ...props }: ComponentProps<typeof Button>): ReactElement {
  return <Button type="button" {...props} className={cn('h-[46px] gap-2 rounded-[15px] px-[21px] text-[14.5px] font-semibold', className)} />;
}

export function Busy(): ReactElement {
  return <Loader2 aria-hidden className="size-[17px] animate-spin" />;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactElement {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 text-[13.5px] font-medium">
        {label}
        {hint && <small className="text-[13px] font-normal text-muted-foreground">{hint}</small>}
      </span>
      {children}
    </label>
  );
}

/** The sentence under the green mark: who gets the server. */
export function whoSentence(scope: 'all' | 'agents', names: readonly string[] | null): string | null {
  if (scope === 'all') return t('connectorsSpace.done.everyone');
  if (!names || names.length === 0) return null;
  return names.length === 1 ? t('connectorsSpace.done.one', { name: names[0]! }) : t('connectorsSpace.done.many', { count: names.length });
}

export function DoneScreen({ name, who, tools, note, onDone }: {
  name: string;
  who: string | null;
  tools: readonly string[];
  note?: string;
  onDone: () => void;
}): ReactElement {
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => { done.current?.focus(); }, []);
  return (
    <McpBody className="items-center pt-[46px] text-center max-[560px]:pt-[40px]">
      <span aria-hidden className="grid size-[74px] place-items-center rounded-full bg-success/20 text-success">
        <Check className="size-8" />
      </span>
      <div role="status" className="min-w-0">
        <McpHead title={t('connectorsSpace.done.title', { name })} text={who ?? undefined} />
      </div>
      {note && <p className="m-0 text-[13px] text-muted-foreground">{note}</p>}
      {tools.length > 0 && (
        <div className="min-w-0">
          <p className="m-0 mb-2.5 text-[13px] text-muted-foreground">{t('connectorsSpace.done.tools', { count: tools.length })}</p>
          <ul className="m-0 flex max-h-40 list-none flex-wrap justify-center gap-1.5 overflow-y-auto p-0">
            {tools.map((tool) => <li key={tool} className="max-w-full break-all rounded-[9px] bg-muted px-3 py-1 text-[13px]">{tool}</li>)}
          </ul>
        </div>
      )}
      <Button ref={done} type="button" onClick={onDone} className="h-[46px] min-w-[180px] rounded-[15px] text-[14.5px] font-semibold">
        {t('connectorsSpace.done.close')}
      </Button>
    </McpBody>
  );
}

/** While the publisher's page is open elsewhere. Closing does not cancel the sign-in. */
export function ConsentWait({ publisher, onReopen }: { publisher: string; onReopen: (() => void) | null }): ReactElement {
  return (
    <>
      <McpHead title={t('connectorsSpace.wait.title', { publisher })} text={t('connectorsSpace.wait.text')} spaced />
      <div role="status" className="flex flex-wrap items-center gap-3.5 rounded-[20px] bg-muted px-4 py-3.5">
        <Busy />
        <span className="min-w-0 flex-1 text-[14px]">{t('connectorsSpace.wait.pending')}</span>
        {onReopen && (
          <Button type="button" variant="secondary" size="sm" className="h-[31px] gap-1.5 rounded-full px-3 text-[13px]" onClick={onReopen}>
            {t('connectorsSpace.wait.reopen')}
            <ExternalLink aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>
    </>
  );
}

const WATCH_MS = 3000;

/**
 * The answer of the consent page of `id`: broadcast by the page the daemon
 * sends the person back to, or read from the server's record where that page
 * cannot reach this one (the desktop app opens the system browser).
 */
export function useConsentAnswer(id: string | null, onAnswer: (ok: boolean, error: string | null) => void): void {
  const answer = useRef(onAnswer);
  answer.current = onAnswer;
  useEffect(() => {
    if (!id) return;
    let over = false;
    const settle = (ok: boolean, error: string | null): void => {
      if (over) return;
      over = true;
      answer.current(ok, error);
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('timon-mcp-oauth');
      channel.onmessage = (event) => {
        const message = event.data as { ok?: boolean; mcpId?: string; error?: string };
        if (typeof message?.ok === 'boolean' && message.mcpId === id) settle(message.ok, message.error ? String(message.error).slice(0, 200) : null);
      };
    } catch { /* not supported: the read below covers it */ }
    const timer = setInterval(() => {
      void fetch('/api/ui/mcp', { cache: 'no-store' })
        .then(async (response) => (response.ok ? await response.json() as { servers?: { id: string; oauth_status?: string }[] } : null))
        .then((body) => { if (body?.servers?.some((server) => server.id === id && server.oauth_status === 'authorized')) settle(true, null); })
        .catch(() => undefined);
    }, WATCH_MS);
    return () => { over = true; clearInterval(timer); channel?.close(); };
  }, [id]);
}
