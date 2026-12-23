import { Suspense, type ReactNode } from 'react';
import { PluginsAreaData } from '@/components/plugins-area/area-data';
import { PluginsShell } from '@/components/plugins-area/shell';
import { AreaSourcesData } from '@/components/plugins-area/sources';

export default function PluginsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <PluginsAreaData>
        <AreaSourcesData>
          <PluginsShell>{children}</PluginsShell>
        </AreaSourcesData>
      </PluginsAreaData>
    </Suspense>
  );
}
