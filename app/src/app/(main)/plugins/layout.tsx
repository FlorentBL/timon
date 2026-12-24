import { Suspense, type ReactNode } from 'react';
import { PluginsAreaData } from '@/components/plugins-area/area-data';
import { InstallPageData } from '@/components/plugins-area/install-page';
import { PluginsShell } from '@/components/plugins-area/shell';
import { AreaSourcesData } from '@/components/plugins-area/sources';

export default function PluginsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <PluginsAreaData>
        <AreaSourcesData>
          <InstallPageData>
            <PluginsShell>{children}</PluginsShell>
          </InstallPageData>
        </AreaSourcesData>
      </PluginsAreaData>
    </Suspense>
  );
}
