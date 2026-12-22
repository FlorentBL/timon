import { Suspense, type ReactNode } from 'react';
import { PluginsAreaData } from '@/components/plugins-area/area-data';
import { PluginsShell } from '@/components/plugins-area/shell';

export default function PluginsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <PluginsAreaData>
        <PluginsShell>{children}</PluginsShell>
      </PluginsAreaData>
    </Suspense>
  );
}
