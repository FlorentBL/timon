'use client';

import { useMemo } from 'react';
import { Focus, ImagePlus, Layers, Palette, Pencil } from 'lucide-react';
import { DropdownMenuGroup, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { MenuActionItemInRadixMenu } from '@/components/ui/menu-action-item';
import { AGENTS_WORKSPACE_MENU_SLOT, AgentsWorkspaceMenuContext, type AgentsWorkspaceMenu } from '@/lib/agents-workspace-menu';
import { renderSlotEntries, useSlotEntries } from '@/lib/plugin-host/render';
import { t } from '@/lib/i18n';
import type { PoleRecord } from './agents-client';

/** What the canvas hands a workspace's menu: its focus, and who may change the workspace. */
export type WorkspaceMenuHost = {
  /** The canvas shows this workspace alone. */
  focused: boolean;
  /** The account may rename and recolour a workspace, and change its logo. */
  canManage: boolean;
  onRename: () => void;
  onColor: () => void;
  onLogo: () => void;
  /** Shows this workspace alone, or every workspace again when it already is. */
  onFocus: () => void;
};

/** The entries of a workspace's own menu on the canvas, the plugins' after the product's. */
export function WorkspaceMenuItems({ pole, focused, canManage, onRename, onColor, onLogo, onFocus }: WorkspaceMenuHost & { pole: PoleRecord }) {
  return (
    <>
      {canManage && (
        <>
          <DropdownMenuItem onSelect={onColor}>
            <Palette aria-hidden />{t('agentsViews.changeColor')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onLogo}>
            <ImagePlus aria-hidden />{t('agentsViews.changeLogo')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onRename}>
            <Pencil aria-hidden />{t('agentsViews.rename')}
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuItem onSelect={onFocus}>
        {focused ? <Layers aria-hidden /> : <Focus aria-hidden />}
        {t(focused ? 'agentsPage.menuWorkspaceUnfocus' : 'agentsPage.menuWorkspaceFocus')}
      </DropdownMenuItem>
      <WorkspaceMenuSlot pole={pole} focused={focused} canManage={canManage} />
    </>
  );
}

/**
 * `agents.workspace.menu`: paints nothing while no plugin adds an entry. The
 * canvas's menu and the header of a workspace's section in the Projects view
 * both hold it, so a plugin's entry follows the workspace wherever it shows.
 */
export function WorkspaceMenuSlot({ pole, focused, canManage }: { pole: PoleRecord; focused: boolean; canManage: boolean }) {
  const entries = useSlotEntries(AGENTS_WORKSPACE_MENU_SLOT);
  const { slug, name, color, lead_agent, projects } = pole;
  const value = useMemo<AgentsWorkspaceMenu>(() => ({
    workspace: { slug, name, color, lead: lead_agent, projects },
    focused,
    canManage,
  }), [slug, name, color, lead_agent, projects, focused, canManage]);
  if (entries.length === 0) return null;
  return (
    <DropdownMenuGroup data-slot-region={AGENTS_WORKSPACE_MENU_SLOT}>
      <AgentsWorkspaceMenuContext.Provider value={value}>
        <MenuActionItemInRadixMenu.Provider value>
          {renderSlotEntries(entries)}
        </MenuActionItemInRadixMenu.Provider>
      </AgentsWorkspaceMenuContext.Provider>
    </DropdownMenuGroup>
  );
}
