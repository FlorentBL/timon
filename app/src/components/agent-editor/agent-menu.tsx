'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Bot, Pencil } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useCan } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { AgentMenuSlot, type AgentMenuItem } from '@/plugins-client/bots/agent-menu-slot';
import { BOTS_ROUTE } from '@/plugins-client/bots/bots-islands';

/** A right-click or a keyboard menu button supplies the anchor in window coordinates. */
export function AgentPointerMenu({ x, y, label, onClose, children }: {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // d3 stops outside mousedown events before they can bubble up (TIM-0123).
    const onDown = (e: MouseEvent) => { if (content.current && !content.current.contains(e.target as Node)) onClose(); };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  return (
    <DropdownMenu open modal={false} onOpenChange={(open) => { if (!open) onClose(); }}>
      {createPortal(
        <DropdownMenuTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: x, top: y }} />
        </DropdownMenuTrigger>,
        document.body,
      )}
      <DropdownMenuContent
        ref={content}
        align="start"
        side={y > window.innerHeight / 2 ? 'top' : 'bottom'}
        aria-label={label}
        className="z-[80] w-64 max-w-[calc(100vw-1rem)] rounded-lg [&_[role^=menuitem]]:text-[12.5px]"
        onCloseAutoFocus={(e) => e.preventDefault()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AgentMenuActions({ agent, onRename }: {
  agent: AgentMenuItem;
  onRename?: (name: string) => void;
}) {
  const canManage = useCan('agents:manage') === true;
  return (
    <>
      {canManage && onRename && (
        <DropdownMenuItem onSelect={() => onRename(agent.name)}>
          <Pencil aria-hidden />{t('agentsPage.menuRename')}
        </DropdownMenuItem>
      )}
      <AgentMenuSlot agent={agent} />
      <DropdownMenuItem asChild>
        <Link href={`${BOTS_ROUTE}?agent=${encodeURIComponent(agent.name)}`} prefetch={false}>
          <Bot aria-hidden />{t('agentsPage.menuShowInTims')}
        </Link>
      </DropdownMenuItem>
    </>
  );
}
