'use client';

import { useEffect, type ReactElement } from 'react';
import { trackViewportHeight } from '@/lib/viewport-height';

/** Mounts once in the root layout: feeds `--timon-vvh` (see `lib/viewport-height.ts`). */
export function ViewportHeightSync(): ReactElement | null {
  useEffect(() => trackViewportHeight(document.documentElement, window.visualViewport, window), []);
  return null;
}
