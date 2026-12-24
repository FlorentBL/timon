'use client';

/** The navigation of the area, for the column as for the narrow head. */
import type { ReactElement } from 'react';
import { useInstallFile } from './install-entry';
import { usePluginsNav } from './plugins-nav';
import type { SpaceModel } from './space-nav';

/** `dialog` is what a gesture run here opens: whoever draws the model paints it. */
export function useSpaceModel(): SpaceModel & { dialog: ReactElement | null } {
  const install = useInstallFile();
  return { ...usePluginsNav(install.gesture), dialog: install.dialog };
}
