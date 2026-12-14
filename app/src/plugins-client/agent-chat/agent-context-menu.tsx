'use client';

import { CircleUserRound, Copy, Crown, OctagonX, Settings2, Trash2, UserPen } from 'lucide-react';

import { openAgentEditor } from '@/components/agent-editor/agent-editor-modal';
import { useCan } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { AgentMenuActions, AgentPointerMenu } from '@/components/agent-editor/agent-menu';

export type AgentMenuTarget = { agent: string; x: number; y: number };

/**
 * The "Change avatar" gesture of the card's menu: the agent's face is its
 * config, so only an account that may edit agents (`agents:manage`) gets it;
 * `undefined` hides the entry. It opens the editor on its Avatar tab.
 */
export function useChangeAvatar(): ((agent: string) => void) | undefined {
  const allowed = useCan('agents:manage') === true;
  return allowed ? (agent: string) => openAgentEditor({ agent, tab: 'avatar' }) : undefined;
}

/** The chat card's avatar menu. Customization applies to the card, while agent actions are shared. */
export function AgentContextMenu({
  target,
  onCustomize,
  onChangeAvatar,
  onEdit,
  onDuplicate,
  onRemove,
  onStop,
  onMakeMain,
  onRename,
  role = null,
  onClose,
}: {
  target: AgentMenuTarget;
  onCustomize: () => void;
  /** Absent for whoever may not edit the agent: the entry is then not shown. */
  onChangeAvatar?: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onStop: () => void;
  onMakeMain: () => void;
  onRename?: (agent: string) => void;
  role?: string | null;
  onClose: () => void;
}) {
  return (
    <AgentPointerMenu x={target.x} y={target.y} label={target.agent} onClose={onClose}>
      <DropdownMenuItem onSelect={onCustomize}>
        <UserPen aria-hidden />
        {t('agentChat.menu.customize')}
      </DropdownMenuItem>
      {onChangeAvatar && (
        <DropdownMenuItem data-menu-change-avatar onSelect={onChangeAvatar}>
          <CircleUserRound aria-hidden />
          {t('agentChat.menu.changeAvatar')}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={onEdit}>
        <Settings2 aria-hidden />
        {t('agentChat.menu.edit')}
      </DropdownMenuItem>
      <AgentMenuActions agent={{ name: target.agent, role }} onRename={onRename} />
      <DropdownMenuItem onSelect={onDuplicate}>
        <Copy aria-hidden />
        {t('agentChat.menu.duplicate')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onMakeMain}>
        <Crown aria-hidden />
        {t('agentChat.menu.makeMain')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" className="mt-2" onSelect={onStop}>
        <OctagonX aria-hidden />
        {t('agentChat.menu.stop')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onSelect={onRemove}>
        <Trash2 aria-hidden />
        {t('agentChat.menu.remove')}
      </DropdownMenuItem>
    </AgentPointerMenu>
  );
}
