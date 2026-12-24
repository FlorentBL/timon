'use client';

/** The navigation of the space on screen, for the column as for the narrow head. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { spaceOfPath } from '@/lib/plugins-routes';
import { useInstallFile } from './install-entry';
import { usePluginsNav } from './plugins-nav';
import { useSkillsNav } from './skills/sidebar-nav';
import type { SpaceModel } from './space-nav';

/** `dialog` is what a gesture run here opens: whoever draws the model paints it. */
export function useSpaceModel(): SpaceModel & { dialog: ReactElement | null } {
  const install = useInstallFile();
  // Both are read whatever the space: going from one world to the other must
  // not remount the navigation that leads there.
  const plugins = usePluginsNav(install.gesture);
  const skills = useSkillsNav();
  const model = spaceOfPath(usePathname()) === 'skills' ? skills : plugins;
  return { ...model, dialog: install.dialog };
}
