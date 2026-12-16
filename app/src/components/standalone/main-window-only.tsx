'use client';

/**
 * What the root layout mounts for Timon's own windows only. A standalone app's
 * window (`/standalone/<id>`) shows its app alone: no computer-use banner,
 * no update preview, and no opener that would float Timon's browser or
 * terminal over the app's page. The main windows render exactly as before.
 */
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isStandalonePath } from '@/lib/standalone-app';

export function MainWindowOnly({ children }: { children: ReactNode }): ReactNode {
  return isStandalonePath(usePathname()) ? null : children;
}
